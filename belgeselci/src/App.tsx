import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ATMOSPHERE_FX_PROFILES,
  AtmosphereFxOverride,
  AtmosphereFxProfile,
  BrandPackagingConfig,
  CameraMotionType,
  ChapterPauseSec,
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  clampChapterSilenceThresholdSec,
  clampSubtitleSyncOffsetSec,
  DEFAULT_CHAPTER_TITLE_STYLE,
  DEFAULT_EDITOR_SETTINGS,
  DEFAULT_PLAN_PREFERENCES,
  DEFAULT_STUDIO_DEFAULTS,
  DEFAULT_STUDIO_FLOW_SETTINGS,
  DEFAULT_SUBTITLE_STYLE,
  DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  DEFAULT_ZOOM_SPEED_PER_SEC,
  CulturalMotifId,
  DEFAULT_CULTURAL_MOTIF_ID,
  DialogueSubtitleEntry,
  DirectorAction,
  EditorSettings,
  GeneratedScenePlanItem,
  isValidMotionThemeId,
  KineticHighlightSelectionMap,
  KineticSubtitleMode,
  MotionThemeId,
  normalizeCulturalMotifOrUndefined,
  resolveCulturalMotif,
  PersistedSession,
  PersistedUserPreferences,
  PlanPreferences,
  SceneMediaType,
  SfxEvent,
  StudioDefaults,
  StudioFlowSettings,
  SubtitleSourceMode,
  SubtitleStyleConfig,
  suggestMotionThemeForProject,
  TimelineScene,
  TimingPlanEntry,
  TranscriptSegment,
  UploadedImage,
  VisualMoodPreset,
  WizardStep,
  YoutubeCtaPlacement,
} from './types/editor';
import {
  canRedo,
  canUndo,
  createTimelineHistoryState,
  pushHistorySnapshot,
  redoHistory,
  resetTimelineHistory,
  shouldIgnoreUndoRedoShortcut,
  TimelineHistoryState,
  undoHistory,
} from './utils/timelineHistory';
import {
  normalizeYoutubeCtaPlacements,
  pickFirstRealCtaChannelName,
} from './utils/youtubeCtaCatalog';
import {
  DEFAULT_VISUAL_MOOD_PRESET,
  normalizeVisualMoodPresetOrUndefined,
  resolveVisualMoodPreset,
} from './utils/visualMood';
import { formatActiveLlmRouteBadge } from './utils/themeLivePreview';
import {
  dialogueEntriesToSegments,
  parseChapterTitlesFile,
  parseSelectiveSrtToEntries,
  parseSrtToSegments,
  parseTimingPlanTxt,
  readAudioDuration,
  segmentsToSrt,
  sortAndParseImages,
} from './utils/mediaUtils';
import { buildTimelineJson } from './utils/exportBundle';
import {
  adjustSceneDurationAdjacentOnly,
  buildTimelineFromTimingPlan,
  cameraMotionToZoomDirection,
  formatMMSS,
  isStaticSceneMediaType,
  matchImagesToTimingPlan,
  recalculateAllScenes,
  resolveEffectiveZoomSpeed,
  shiftTimelineFromSec,
  ShiftTimelineFromSecResult,
  zoomDirectionToCameraMotion,
} from './utils/timelineMath';
import {
  buildHybridTimelineFromScenePlan,
  sanitizeSlugClient,
} from './utils/sceneMediaMeta';
import { applySfxPatchToMatchingScenes, generateAutoSfxTrack } from './utils/sfxPlanner';
import { matchRealSfxForScenes } from './utils/sfxMatcher';
import {
  clearAllSfxAcrossProject,
  clearAllVfxAcrossProject,
  removeSfxFromAllScenes,
  removeVfxFromAllScenes,
} from './utils/bulkEffectsManager';
import { notifyError, notifySuccess } from './utils/soundNotifier';
import {
  isServerReachable,
  logAction,
  logError,
  subscribeServerReachable,
} from './utils/clientLogger';
import {
  alignImagesWithTranscript,
  autoClassifyMediaIntake,
  AutoClassifyMediaIntakeResponse,
  buildProjectAudioUrl,
  clearTranscriptionCache,
  fetchActiveFinalRender,
  fetchAutoSfxPlanPreview,
  fetchBrandStatus,
  fetchPendingMediaIntake,
  fetchServerHealth,
  fetchSfxLibraryStatus,
  fetchStudioDefaults,
  fetchUserSfxDefaults,
  FinalRenderJobStatus,
  initProjectFolder,
  loadProjectTimeline,
  PendingMediaIntakeResponse,
  resetProjectPlanMedia,
  RetryNotice,
  saveBrandConfig,
  saveProjectAudio,
  saveProjectTimeline,
  saveProjectCulturalMotifApi,
  saveProjectVisualMoodApi,
  saveStudioDefaults,
  saveUserSfxDefault,
  SyncedTimelineSceneInfo,
  TranscribeProgress,
  transcribeAudioInChunks,
} from './services/editorApi';
import {
  rescaleTimelineProportionally,
  resyncTimelineToTranscript,
  ResyncTimelineResult,
} from './utils/audioResync';
import { AppView, ArchiveBackgroundStatus, TopBar } from './components/TopBar';
import { SettingsModal } from './components/SettingsModal';
import { Step1Upload } from './components/Step1Upload';
import { Step2Timeline } from './components/Step2Timeline';
import { Step3Export } from './components/Step3Export';
import { StockMediaPickerDrawer } from './components/StockMediaPickerDrawer';
import {
  IncomingTranscribeAudioHandoff,
  PREPROD_STORAGE_KEY,
  StandaloneTranscriber,
} from './components/StandaloneTranscriber';
import {
  shouldAutoOpenWorkflowGuide,
  WorkflowSetupModal,
} from './components/WorkflowSetupModal';
import { AutopilotModal } from './components/AutopilotModal';
import {
  DirectorAssistantModal,
  DirectorUndoHandle,
} from './components/DirectorAssistantModal';
import { ScriptArchitectModal } from './components/ScriptArchitectModal';
import { QualityAuditModal } from './components/QualityAuditModal';
import { YoutubePackagerModal } from './components/YoutubePackagerModal';
import { YoutubeCtaManagerModal } from './components/YoutubeCtaManagerModal';
import { FinalAiBundleModal } from './components/FinalAiBundleModal';
import { ManualModal } from './components/ManualModal';
import { computeWorkflowSteps, QualityIssue, WorkflowStepEvaluation } from './utils/workflowGuide';

const STORAGE_KEY = 'belgesel_kurgu_asistani_v1';
const PREFS_STORAGE_KEY = 'belgesel_kurgu_prefs_v1';
const VIEW_STORAGE_KEY = 'belgesel_kurgu_view_v1';
const PROJECT_SNAPSHOT_PREFIX = 'belgesel_project_v1::';
const PROJECT_PREPROD_PREFIX = 'belgesel_preprod_v1::';

// Module-level session guard so React StrictMode double-mount or '' -> slug hydration
// can NEVER auto-open the workflow wizard more than once per browser session.
const autoOpenedGuideSessionKeys = new Set<string>();

function loadSavedView(): AppView {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (raw === 'transcribe') return 'transcribe';
    if (raw === 'archive') return 'archive';
    return 'editor';
  } catch {
    return 'editor';
  }
}

function loadPersistedSession(): Partial<PersistedSession> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<PersistedSession>;
  } catch {
    return null;
  }
}

function saveProjectLocalSnapshot(
  slug: string,
  sessionPayload: PersistedSession | null,
  preprodPayload?: string | null
): void {
  const cleanSlug = slug.trim();
  if (!cleanSlug) return;
  try {
    if (sessionPayload) {
      window.localStorage.setItem(
        `${PROJECT_SNAPSHOT_PREFIX}${cleanSlug}`,
        JSON.stringify(sessionPayload)
      );
    }
    if (preprodPayload !== undefined) {
      if (preprodPayload === null) {
        window.localStorage.removeItem(`${PROJECT_PREPROD_PREFIX}${cleanSlug}`);
      } else {
        window.localStorage.setItem(`${PROJECT_PREPROD_PREFIX}${cleanSlug}`, preprodPayload);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
}

function loadProjectLocalSnapshot(slug: string): {
  session: Partial<PersistedSession> | null;
  preprodRaw: string | null;
} {
  const cleanSlug = slug.trim();
  if (!cleanSlug) return { session: null, preprodRaw: null };
  let session: Partial<PersistedSession> | null = null;
  let preprodRaw: string | null = null;
  try {
    const rawSess = window.localStorage.getItem(`${PROJECT_SNAPSHOT_PREFIX}${cleanSlug}`);
    if (rawSess) {
      session = JSON.parse(rawSess) as Partial<PersistedSession>;
    }
  } catch {
    session = null;
  }
  try {
    preprodRaw = window.localStorage.getItem(`${PROJECT_PREPROD_PREFIX}${cleanSlug}`);
  } catch {
    preprodRaw = null;
  }
  return { session, preprodRaw };
}

function normalizeSceneMediaTypeFromDisk(raw: unknown): SceneMediaType | undefined {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (
    s === 'motion_graphic' ||
    s === 'ai_video' ||
    s === 'stock_video' ||
    s === 'ai_image' ||
    s === 'stock_image'
  ) {
    return s;
  }
  return undefined;
}

function hydrateTimelineScenesFromDisk(
  timelineObj: Record<string, unknown> | null,
  syncedScenes: SyncedTimelineSceneInfo[],
  fallbackScenes: TimelineScene[],
  zoomSpeedPerSec: number
): TimelineScene[] {
  const byId = new Map<string, SyncedTimelineSceneInfo>();
  const byOrder = new Map<number, SyncedTimelineSceneInfo>();
  for (const item of syncedScenes) {
    if (item.id) byId.set(String(item.id), item);
    byOrder.set(item.orderNumber, item);
  }

  const rawTimelineScenes =
    timelineObj && Array.isArray(timelineObj.scenes) ? timelineObj.scenes : [];

  if (rawTimelineScenes.length > 0) {
    let cursorSec = 0;
    const mapped: TimelineScene[] = [];

    for (let idx = 0; idx < rawTimelineScenes.length; idx++) {
      const entry = rawTimelineScenes[idx];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const raw = entry as Record<string, unknown>;
      const orderNumber = Number(raw.orderNumber) || idx + 1;
      const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
      const match = (rawId ? byId.get(rawId) : undefined) || byOrder.get(orderNumber);
      const id = rawId || match?.id || `scene-${orderNumber}`;

      const startSec = Number.isFinite(Number(raw.startSec))
        ? Math.max(0, Number(raw.startSec))
        : cursorSec;
      const rawDur = Number(raw.durationSec);
      const endSec =
        Number.isFinite(Number(raw.endSec)) && Number(raw.endSec) > startSec
          ? Number(raw.endSec)
          : startSec + (Number.isFinite(rawDur) && rawDur > 0.5 ? rawDur : 8);
      cursorSec = endSec;
      const durationSec = Math.max(0.5, Number((endSec - startSec).toFixed(2)));

      const mediaType =
        normalizeSceneMediaTypeFromDisk(raw.mediaType) ||
        normalizeSceneMediaTypeFromDisk(match?.mediaType) ||
        'ai_image';

      const zoomDirection =
        raw.zoomDirection === 'uzaklas' || raw.zoomDirection === 'yakinlas'
          ? raw.zoomDirection
          : idx % 2 === 0
            ? 'yakinlas'
            : 'uzaklas';

      const baseFilename = String(raw.filename || raw.imagePath || '').trim();
      const resolvedFilename =
        match?.existsOnDisk && match.filename ? match.filename : baseFilename || match?.filename || '';

      const rawClips = Array.isArray(raw.videoClips)
        ? (raw.videoClips as TimelineScene['videoClips'])
        : undefined;
      const resolvedClips =
        match?.existsOnDisk && Array.isArray(match.videoClips) && match.videoClips.length > 0
          ? match.videoClips
          : rawClips && rawClips.length > 0
            ? rawClips
            : undefined;

      const rawMsObj =
        raw.motionSpec && typeof raw.motionSpec === 'object' && !Array.isArray(raw.motionSpec)
          ? (raw.motionSpec as Record<string, unknown>)
          : null;
      const rawMotionSpec: TimelineScene['motionSpec'] = rawMsObj
        ? {
            template:
              typeof rawMsObj.template === 'string' && rawMsObj.template.trim()
                ? rawMsObj.template.trim()
                : 'highlighter_doc',
            ...(typeof rawMsObj.renderedPath === 'string'
              ? { renderedPath: rawMsObj.renderedPath }
              : {}),
            ...(typeof rawMsObj.customHtmlPath === 'string'
              ? { customHtmlPath: rawMsObj.customHtmlPath }
              : {}),
            ...(typeof rawMsObj.inlineHtml === 'string'
              ? { inlineHtml: rawMsObj.inlineHtml }
              : {}),
            ...(rawMsObj.data && typeof rawMsObj.data === 'object' && !Array.isArray(rawMsObj.data)
              ? { data: { ...(rawMsObj.data as Record<string, unknown>) } }
              : {}),
          }
        : undefined;
      let resolvedMotionSpec = rawMotionSpec;
      if (mediaType === 'motion_graphic') {
        const prevSpec = resolvedMotionSpec || { template: 'highlighter_doc' };
        const prevData =
          prevSpec.data && typeof prevSpec.data === 'object' && !Array.isArray(prevSpec.data)
            ? ({ ...(prevSpec.data as Record<string, unknown>) } as Record<string, unknown>)
            : undefined;
        const nextRenderedPath =
          match?.existsOnDisk && match.filename && match.filename.startsWith('media/')
            ? match.filename
            : prevSpec.renderedPath;
        const nextData = match?.motionBackdropImagePath
          ? {
              ...(prevData || {}),
              imagePath: match.motionBackdropImagePath,
              needsAiBackdrop: false,
            }
          : prevData;
        resolvedMotionSpec = {
          ...prevSpec,
          ...(nextRenderedPath ? { renderedPath: nextRenderedPath } : {}),
          ...(nextData ? { data: nextData } : {}),
        };
      }

      const resolvedImagePath =
        mediaType === 'ai_image' || mediaType === 'stock_image'
          ? match?.imagePath ||
            (match?.existsOnDisk && match.filename ? match.filename : undefined) ||
            (typeof raw.imagePath === 'string' && raw.imagePath.trim()
              ? raw.imagePath.trim()
              : resolvedFilename || undefined)
          : undefined;

      const resolvedStatus: TimelineScene['status'] = match
        ? match.status
        : raw.status === 'ready' || raw.status === 'pending' || raw.status === 'error'
          ? raw.status
          : undefined;

      mapped.push({
        id,
        orderNumber,
        filename: resolvedFilename,
        ...(resolvedImagePath ? { imagePath: resolvedImagePath } : {}),
        cleanTitle: String(raw.cleanTitle || raw.title || `Sahne ${orderNumber}`).trim(),
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        durationSec,
        renderDurationSec: Number.isFinite(Number(raw.renderDurationSec))
          ? Number(raw.renderDurationSec)
          : durationSec,
        zoomDirection,
        startScale: Number.isFinite(Number(raw.startScale)) ? Number(raw.startScale) : 1.0,
        endScale: Number.isFinite(Number(raw.endScale)) ? Number(raw.endScale) : 1.0,
        matchedExcerpt: String(raw.matchedExcerpt || raw.transcriptSnippet || '').trim(),
        mediaType,
        ...(typeof raw.cameraMotion === 'string' && raw.cameraMotion
          ? { cameraMotion: raw.cameraMotion as CameraMotionType }
          : {}),
        ...(resolvedClips ? { videoClips: resolvedClips } : {}),
        ...(raw.videoFitMode === 'trim' ||
        raw.videoFitMode === 'slow_mo' ||
        raw.videoFitMode === 'loop' ||
        raw.videoFitMode === 'hold_zoom'
          ? { videoFitMode: raw.videoFitMode }
          : {}),
        ...(resolvedMotionSpec ? { motionSpec: resolvedMotionSpec } : {}),
        ...(Array.isArray(raw.stockQueries)
          ? { stockQueries: raw.stockQueries.map((q) => String(q)) }
          : {}),
        ...(resolvedStatus ? { status: resolvedStatus } : {}),
        ...(typeof raw.era === 'string' && raw.era.trim() ? { era: raw.era.trim() } : {}),
        ...(typeof raw.imagePrompt === 'string' && raw.imagePrompt.trim()
          ? { imagePrompt: raw.imagePrompt.trim() }
          : {}),
        ...(typeof raw.startSegIdx === 'number' ? { startSegIdx: raw.startSegIdx } : {}),
        ...(typeof raw.endSegIdx === 'number' ? { endSegIdx: raw.endSegIdx } : {}),
        ...(typeof raw.transcriptSnippet === 'string' && raw.transcriptSnippet.trim()
          ? { transcriptSnippet: raw.transcriptSnippet.trim() }
          : {}),
        ...(raw.clipBudgetChecked === true ? { clipBudgetChecked: true } : {}),
        ...(raw.kineticSubtitleOverride === 'auto' ||
        raw.kineticSubtitleOverride === 'force_on' ||
        raw.kineticSubtitleOverride === 'force_off'
          ? { kineticSubtitleOverride: raw.kineticSubtitleOverride }
          : {}),
        ...(Array.isArray(raw.candidatesUsed)
          ? { candidatesUsed: raw.candidatesUsed as TimelineScene['candidatesUsed'] }
          : {}),
        ...(typeof raw.atmosphereTag === 'string' && raw.atmosphereTag.trim()
          ? { atmosphereTag: raw.atmosphereTag.trim() }
          : {}),
        ...(typeof raw.atmosphereFxOverride === 'string' && raw.atmosphereFxOverride.trim()
          ? {
              atmosphereFxOverride: raw.atmosphereFxOverride
                .trim()
                .toLowerCase() as AtmosphereFxOverride,
            }
          : {}),
        ...(Array.isArray(raw.atmosphereFxLayers)
          ? {
              atmosphereFxLayers: raw.atmosphereFxLayers
                .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
                .filter((p): p is AtmosphereFxProfile =>
                  (ATMOSPHERE_FX_PROFILES as readonly string[]).includes(p)
                )
                .slice(0, 3),
            }
          : {}),
        ...(Array.isArray(raw.plannedVisualFx)
          ? {
              plannedVisualFx: raw.plannedVisualFx
                .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
                .filter((p): p is AtmosphereFxProfile =>
                  (ATMOSPHERE_FX_PROFILES as readonly string[]).includes(p)
                )
                .slice(0, 3),
            }
          : {}),
        ...(Array.isArray(raw.plannedSfx)
          ? {
              plannedSfx: raw.plannedSfx
                .map((p) => (typeof p === 'string' ? p.trim() : ''))
                .filter(Boolean)
                .slice(0, 4),
            }
          : {}),
        ...(typeof raw.lightingMood === 'string' && raw.lightingMood.trim()
          ? { lightingMood: raw.lightingMood.trim() as TimelineScene['lightingMood'] }
          : {}),
        ...(raw.effectsConfidence === 'high' ||
        raw.effectsConfidence === 'medium' ||
        raw.effectsConfidence === 'low'
          ? { effectsConfidence: raw.effectsConfidence }
          : {}),
        ...(raw.muteAutoSfx === true ? { muteAutoSfx: true } : {}),
        ...(raw.sfxLocked === true ? { sfxLocked: true } : {}),
        ...(typeof raw.sfxVolumeDb === 'number' && Number.isFinite(raw.sfxVolumeDb)
          ? {
              sfxVolumeDb: Math.max(
                -30,
                Math.min(-4, Math.round(Number(raw.sfxVolumeDb) * 10) / 10)
              ),
            }
          : {}),
        ...(raw.customSfx &&
        typeof raw.customSfx === 'object' &&
        typeof (raw.customSfx as { path?: unknown }).path === 'string' &&
        String((raw.customSfx as { path?: unknown }).path).trim()
          ? {
              customSfx: {
                path: String((raw.customSfx as { path?: unknown }).path).trim(),
                ...(typeof (raw.customSfx as { label?: unknown }).label === 'string' &&
                String((raw.customSfx as { label?: unknown }).label).trim()
                  ? { label: String((raw.customSfx as { label?: unknown }).label).trim() }
                  : {}),
                ...(typeof (raw.customSfx as { volumeDb?: unknown }).volumeDb === 'number' &&
                Number.isFinite((raw.customSfx as { volumeDb?: unknown }).volumeDb)
                  ? {
                      volumeDb: Math.max(
                        -30,
                        Math.min(-4, Number((raw.customSfx as { volumeDb?: unknown }).volumeDb))
                      ),
                    }
                  : {}),
              },
            }
          : {}),
        ...(Array.isArray(raw.extraSfx) && raw.extraSfx.length > 0
          ? (() => {
              const seen = new Set<string>();
              const cleaned: NonNullable<TimelineScene['extraSfx']> = [];
              for (const entry of raw.extraSfx as Array<Record<string, unknown>>) {
                if (!entry || typeof entry !== 'object') continue;
                const p = typeof entry.path === 'string' ? entry.path.trim() : '';
                if (!p) continue;
                const k = p.replace(/\\/g, '/').toLowerCase();
                if (seen.has(k)) continue;
                seen.add(k);
                cleaned.push({
                  path: p,
                  ...(typeof entry.label === 'string' && entry.label.trim()
                    ? { label: entry.label.trim() }
                    : {}),
                  ...(typeof entry.volumeDb === 'number' && Number.isFinite(entry.volumeDb)
                    ? {
                        volumeDb: Math.max(
                          -40,
                          Math.min(0, Math.round(Number(entry.volumeDb) * 10) / 10)
                        ),
                      }
                    : {}),
                  ...(typeof entry.fadeInSec === 'number' &&
                  Number.isFinite(entry.fadeInSec) &&
                  entry.fadeInSec >= 0
                    ? { fadeInSec: Number(entry.fadeInSec) }
                    : {}),
                  ...(typeof entry.fadeOutSec === 'number' &&
                  Number.isFinite(entry.fadeOutSec) &&
                  entry.fadeOutSec >= 0
                    ? { fadeOutSec: Number(entry.fadeOutSec) }
                    : {}),
                });
                if (cleaned.length >= 3) break;
              }
              return cleaned.length > 0 ? { extraSfx: cleaned } : {};
            })()
          : {}),
        previewUrl: match?.previewUrl ?? null,
        clipPreviewUrls: Array.isArray(match?.clipPreviewUrls) ? match.clipPreviewUrls : [],
        existsOnDisk: Boolean(match?.existsOnDisk),
        ...(match?.staleMotionBackdrop === true ? { staleMotionBackdrop: true } : {}),
      });
    }

    return recalculateAllScenes(mapped, zoomSpeedPerSec);
  }

  if (fallbackScenes.length > 0) {
    const hydratedFallback = fallbackScenes.map((sc) => {
      const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
      if (!match) return sc;
      return {
        ...sc,
        ...(match.existsOnDisk && match.filename ? { filename: match.filename } : {}),
        ...(match.existsOnDisk && match.imagePath ? { imagePath: match.imagePath } : {}),
        ...(match.existsOnDisk && match.videoClips && match.videoClips.length > 0
          ? { videoClips: match.videoClips }
          : {}),
        status: match.status,
        previewUrl: match.previewUrl,
        clipPreviewUrls: match.clipPreviewUrls,
        existsOnDisk: match.existsOnDisk,
        staleMotionBackdrop: Boolean(match.staleMotionBackdrop),
      };
    });
    return recalculateAllScenes(hydratedFallback, zoomSpeedPerSec);
  }

  return [];
}

function loadPersistedPreferences(): Partial<PersistedUserPreferences> | null {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<PersistedUserPreferences>;
  } catch {
    return null;
  }
}

const DISMISSED_PENDING_INTAKE_SIG_KEY = 'belgesel_dismissed_pending_intake_sig_v2';

function buildPendingIntakeSignature(status: PendingMediaIntakeResponse | null): string {
  if (!status || status.pendingCount <= 0) return '';
  if (typeof status.pendingSignature === 'string' && status.pendingSignature.trim()) {
    return status.pendingSignature.trim();
  }
  const sampleKeys = Array.isArray(status.samples)
    ? status.samples
        .map((s) => `${s.source}:${s.relativePath || s.filename}`)
        .sort()
        .join('|')
    : '';
  return `${status.pendingCount}:${status.aiArchiveCount}:${status.manualCount}:${sampleKeys}`;
}

function loadDismissedPendingIntakeSig(): string {
  try {
    return window.localStorage.getItem(DISMISSED_PENDING_INTAKE_SIG_KEY) || '';
  } catch {
    return '';
  }
}

export default function App() {
  const initial = useRef<Partial<PersistedSession> | null>(null);
  const initialPrefs = useRef<Partial<PersistedUserPreferences> | null>(null);
  if (initial.current === null) {
    initial.current = loadPersistedSession() ?? {};
  }
  if (initialPrefs.current === null) {
    initialPrefs.current = loadPersistedPreferences() ?? {};
  }

  const saved = initial.current;
  const savedPrefs = initialPrefs.current;
  const hasSavedTimeline = Boolean(saved?.scenes && saved.scenes.length > 0);

  const [activeView, setActiveView] = useState<AppView>(() => loadSavedView());
  const [activeStep, setActiveStep] = useState<WizardStep>(
    hasSavedTimeline ? 2 : 1
  );
  const [hasPreprodData, setHasPreprodData] = useState<boolean>(false);
  const [resetNonce, setResetNonce] = useState<number>(0);
  const [planResetNonce, setPlanResetNonce] = useState<number>(0);
  const [projectSwitchNonce, setProjectSwitchNonce] = useState<number>(0);
  const [isSwitchingProject, setIsSwitchingProject] = useState<boolean>(false);
  const [projectsRefreshNonce, setProjectsRefreshNonce] = useState<number>(0);
  const [transcribeAudioHandoff, setTranscribeAudioHandoff] =
    useState<IncomingTranscribeAudioHandoff | null>(null);
  const switchRequestIdRef = useRef<number>(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, activeView);
    } catch {
      // ignore
    }
  }, [activeView]);
  const mergedSettingsSource = savedPrefs?.settings || saved?.settings;
  const [settings, setSettings] = useState<EditorSettings>({
    deepgramApiKey: mergedSettingsSource?.deepgramApiKey || DEFAULT_EDITOR_SETTINGS.deepgramApiKey,
    deepgramModel:
      mergedSettingsSource?.deepgramModel === 'nova-2'
        ? 'nova-2'
        : DEFAULT_EDITOR_SETTINGS.deepgramModel,
    alignmentModel: mergedSettingsSource?.alignmentModel || DEFAULT_EDITOR_SETTINGS.alignmentModel,
    customApiKey: mergedSettingsSource?.customApiKey || DEFAULT_EDITOR_SETTINGS.customApiKey,
    llmProvider:
      mergedSettingsSource?.llmProvider === 'custom_openai' ||
      mergedSettingsSource?.llmProvider === 'custom_with_gemini_fallback' ||
      mergedSettingsSource?.llmProvider === 'gemini_with_custom_fallback'
        ? mergedSettingsSource.llmProvider
        : 'gemini',
    customLlmBaseUrl: mergedSettingsSource?.customLlmBaseUrl || '',
    customLlmModel: mergedSettingsSource?.customLlmModel || '',
    customLlmApiKey: mergedSettingsSource?.customLlmApiKey || '',
    allowFlashFallback:
      typeof mergedSettingsSource?.allowFlashFallback === 'boolean'
        ? mergedSettingsSource.allowFlashFallback
        : DEFAULT_EDITOR_SETTINGS.allowFlashFallback !== false,
  });
  const [planPrefs, setPlanPrefs] = useState<PlanPreferences>({
    maxSceneSec:
      typeof savedPrefs?.planPrefs?.maxSceneSec === 'number' && savedPrefs.planPrefs.maxSceneSec >= 10
        ? savedPrefs.planPrefs.maxSceneSec
        : DEFAULT_PLAN_PREFERENCES.maxSceneSec,
    targetScenesChoice:
      typeof savedPrefs?.planPrefs?.targetScenesChoice === 'number'
        ? savedPrefs.planPrefs.targetScenesChoice
        : DEFAULT_PLAN_PREFERENCES.targetScenesChoice,
    styleDirection:
      typeof savedPrefs?.planPrefs?.styleDirection === 'string'
        ? savedPrefs.planPrefs.styleDirection
        : DEFAULT_PLAN_PREFERENCES.styleDirection,
  });
  const [studioFlow, setStudioFlow] = useState<StudioFlowSettings>(() => {
    const raw = savedPrefs?.studioFlow;
    return {
      automationMode:
        raw?.automationMode === 'manual' ? 'manual' : DEFAULT_STUDIO_FLOW_SETTINGS.automationMode,
      sceneRatios: {
        motion_graphic:
          typeof raw?.sceneRatios?.motion_graphic === 'number'
            ? raw.sceneRatios.motion_graphic
            : DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios.motion_graphic,
        ai_video:
          typeof raw?.sceneRatios?.ai_video === 'number'
            ? raw.sceneRatios.ai_video
            : DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios.ai_video,
        stock_video:
          typeof raw?.sceneRatios?.stock_video === 'number'
            ? raw.sceneRatios.stock_video
            : DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios.stock_video,
        ai_image:
          typeof raw?.sceneRatios?.ai_image === 'number'
            ? raw.sceneRatios.ai_image
            : DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios.ai_image,
        stock_image:
          typeof raw?.sceneRatios?.stock_image === 'number'
            ? raw.sceneRatios.stock_image
            : DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios.stock_image,
      },
      customHtmlRatioPct:
        typeof raw?.customHtmlRatioPct === 'number' && Number.isFinite(raw.customHtmlRatioPct)
          ? Math.max(0, Math.min(100, Math.round(raw.customHtmlRatioPct)))
          : DEFAULT_STUDIO_FLOW_SETTINGS.customHtmlRatioPct ?? 20,
      enforceHookDynamicWindow:
        typeof raw?.enforceHookDynamicWindow === 'boolean'
          ? raw.enforceHookDynamicWindow
          : DEFAULT_STUDIO_FLOW_SETTINGS.enforceHookDynamicWindow,
      hookDynamicWindowSec:
        typeof raw?.hookDynamicWindowSec === 'number' && raw.hookDynamicWindowSec >= 0
          ? raw.hookDynamicWindowSec
          : DEFAULT_STUDIO_FLOW_SETTINGS.hookDynamicWindowSec,
      maxStaticImageSec:
        typeof raw?.maxStaticImageSec === 'number' && raw.maxStaticImageSec >= 3
          ? raw.maxStaticImageSec
          : DEFAULT_STUDIO_FLOW_SETTINGS.maxStaticImageSec,
      maxConsecutiveStatic:
        typeof raw?.maxConsecutiveStatic === 'number' && raw.maxConsecutiveStatic >= 0
          ? raw.maxConsecutiveStatic
          : DEFAULT_STUDIO_FLOW_SETTINGS.maxConsecutiveStatic,
      transitionDurationSec:
        typeof raw?.transitionDurationSec === 'number' && raw.transitionDurationSec >= 0
          ? raw.transitionDurationSec
          : DEFAULT_STUDIO_FLOW_SETTINGS.transitionDurationSec,
      chapterSilenceThresholdSec: clampChapterSilenceThresholdSec(raw?.chapterSilenceThresholdSec),
      enableSfx:
        typeof raw?.enableSfx === 'boolean'
          ? raw.enableSfx
          : DEFAULT_STUDIO_FLOW_SETTINGS.enableSfx,
      sfxVolumeDb:
        typeof raw?.sfxVolumeDb === 'number'
          ? raw.sfxVolumeDb
          : DEFAULT_STUDIO_FLOW_SETTINGS.sfxVolumeDb,
      enableRealSfx:
        typeof raw?.enableRealSfx === 'boolean'
          ? raw.enableRealSfx
          : DEFAULT_STUDIO_FLOW_SETTINGS.enableRealSfx ?? true,
      realSfxMasterDb:
        typeof raw?.realSfxMasterDb === 'number' && Number.isFinite(raw.realSfxMasterDb)
          ? raw.realSfxMasterDb
          : DEFAULT_STUDIO_FLOW_SETTINGS.realSfxMasterDb ?? -14,
      enableAiVideoAudio:
        typeof raw?.enableAiVideoAudio === 'boolean'
          ? raw.enableAiVideoAudio
          : DEFAULT_STUDIO_FLOW_SETTINGS.enableAiVideoAudio,
      aiVideoAudioVolumeDb:
        typeof raw?.aiVideoAudioVolumeDb === 'number'
          ? raw.aiVideoAudioVolumeDb
          : DEFAULT_STUDIO_FLOW_SETTINGS.aiVideoAudioVolumeDb,
      preferLocalLibrary:
        typeof raw?.preferLocalLibrary === 'boolean'
          ? raw.preferLocalLibrary
          : DEFAULT_STUDIO_FLOW_SETTINGS.preferLocalLibrary,
      aiMediaCuratorEnabled:
        typeof raw?.aiMediaCuratorEnabled === 'boolean'
          ? raw.aiMediaCuratorEnabled
          : DEFAULT_STUDIO_FLOW_SETTINGS.aiMediaCuratorEnabled,
      pexelsApiKey:
        typeof raw?.pexelsApiKey === 'string'
          ? raw.pexelsApiKey
          : DEFAULT_STUDIO_FLOW_SETTINGS.pexelsApiKey,
      pixabayApiKey:
        typeof raw?.pixabayApiKey === 'string'
          ? raw.pixabayApiKey
          : DEFAULT_STUDIO_FLOW_SETTINGS.pixabayApiKey,
    };
  });
  const [sfxTrack, setSfxTrack] = useState<SfxEvent[]>(
    Array.isArray(saved?.sfxTrack) ? saved.sfxTrack : []
  );
  const [projectSlug, setProjectSlug] = useState<string>(
    typeof saved?.projectSlug === 'string' ? saved.projectSlug : ''
  );
  const [hasServerGeminiKey, setHasServerGeminiKey] = useState(true);
  const [hasDeepgramKey, setHasDeepgramKey] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean>(() => isServerReachable());
  const [pendingMediaIntake, setPendingMediaIntake] = useState<PendingMediaIntakeResponse | null>(null);
  const [isClassifyingMediaIntake, setIsClassifyingMediaIntake] = useState(false);
  const [lastMediaIntakeResult, setLastMediaIntakeResult] =
    useState<AutoClassifyMediaIntakeResponse | null>(null);
  const [intakeBannerNotice, setIntakeBannerNotice] = useState<{
    kind: 'success' | 'warning';
    message: string;
  } | null>(null);
  const [dismissedPendingIntakeSig, setDismissedPendingIntakeSig] = useState<string>(() =>
    loadDismissedPendingIntakeSig()
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workflowGuideOpen, setWorkflowGuideOpen] = useState(false);
  const [autopilotOpen, setAutopilotOpen] = useState(false);
  const [externalMediaCacheBust, setExternalMediaCacheBust] = useState(0);
  const [openRetouchRequestNonce, setOpenRetouchRequestNonce] = useState(0);
  const [focusSceneRequest, setFocusSceneRequest] = useState<{
    sceneId?: string;
    orderNumber?: number;
    nonce: number;
  } | null>(null);
  const autoOpenedGuideRef = useRef<{ opened: boolean; projectKey: string | null }>({
    opened: false,
    projectKey: null,
  });
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [planMediaResetConfirmOpen, setPlanMediaResetConfirmOpen] = useState(false);
  const [backupAiImagesBeforeReset, setBackupAiImagesBeforeReset] = useState(true);
  const [isResettingPlanMedia, setIsResettingPlanMedia] = useState(false);
  const [planMediaResetError, setPlanMediaResetError] = useState<string | null>(null);
  const [directorAssistantOpen, setDirectorAssistantOpen] = useState(false);
  const [scriptArchitectOpen, setScriptArchitectOpen] = useState(false);
  const [directorQaModalOpen, setDirectorQaModalOpen] = useState(false);
  const [youtubePackagerOpen, setYoutubePackagerOpen] = useState(false);
  const [youtubeCtaModalOpen, setYoutubeCtaModalOpen] = useState(false);
  const [finalAiBundleOpen, setFinalAiBundleOpen] = useState(false);
  const [seekPlayerRequest, setSeekPlayerRequest] = useState<{ sec: number; nonce: number } | null>(
    null
  );
  const [currentPlaybackSec, setCurrentPlaybackSec] = useState(0);
  const [qaAuditRefreshNonce, setQaAuditRefreshNonce] = useState(0);
  const [activeProjectBrandConfig, setActiveProjectBrandConfig] =
    useState<BrandPackagingConfig | null>(null);
  const [activeProjectBrandLogoUrl, setActiveProjectBrandLogoUrl] = useState<string | null>(null);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [hasOpenedArchivePage, setHasOpenedArchivePage] = useState<boolean>(
    () => loadSavedView() === 'archive'
  );
  const [archiveBackgroundStatus, setArchiveBackgroundStatus] =
    useState<ArchiveBackgroundStatus | null>(null);
  const [studioDefaults, setStudioDefaults] = useState<StudioDefaults>(() => ({
    ...DEFAULT_STUDIO_DEFAULTS,
    ...(typeof savedPrefs?.chapterPauseSec === 'number'
      ? { chapterPauseSec: savedPrefs.chapterPauseSec }
      : {}),
    ...(savedPrefs?.atmosphereFxMode === 'off' ||
    savedPrefs?.atmosphereFxMode === 'subtle' ||
    savedPrefs?.atmosphereFxMode === 'vivid'
      ? { atmosphereFxMode: savedPrefs.atmosphereFxMode }
      : {}),
    ...(savedPrefs?.brandIntroPlacement === 'start' ||
    savedPrefs?.brandIntroPlacement === 'after_hook'
      ? { brandIntroPlacement: savedPrefs.brandIntroPlacement }
      : {}),
    ...(typeof savedPrefs?.ambienceAudioEnabled === 'boolean'
      ? { ambienceAudioEnabled: savedPrefs.ambienceAudioEnabled }
      : {}),
    ...(typeof savedPrefs?.enableMicroSfx === 'boolean'
      ? { enableMicroSfx: savedPrefs.enableMicroSfx }
      : {}),
  }));
  const [playerVolume, setPlayerVolume] = useState<number>(() => {
    if (typeof savedPrefs?.playerVolume === 'number' && Number.isFinite(savedPrefs.playerVolume)) {
      return Math.max(0, Math.min(1, savedPrefs.playerVolume));
    }
    try {
      const raw = window.localStorage.getItem('belgeselci_player_audio_prefs_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { volume?: unknown };
        if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
          return Math.max(0, Math.min(1, parsed.volume));
        }
      }
    } catch {
      // ignore
    }
    return DEFAULT_STUDIO_DEFAULTS.playerVolume;
  });
  const [playerMuted, setPlayerMuted] = useState<boolean>(() => {
    if (typeof savedPrefs?.playerMuted === 'boolean') {
      return savedPrefs.playerMuted;
    }
    try {
      const raw = window.localStorage.getItem('belgeselci_player_audio_prefs_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { muted?: unknown };
        if (typeof parsed.muted === 'boolean') return parsed.muted;
      }
    } catch {
      // ignore
    }
    return DEFAULT_STUDIO_DEFAULTS.playerMuted;
  });
  const studioDefaultsHydratedRef = useRef(false);
  const lastSyncedDefaultsSigRef = useRef<string>('');
  const pendingDefaultsPatchRef = useRef<Partial<StudioDefaults>>({});
  const defaultsSaveTimerRef = useRef<number | null>(null);

  // Audio state (original file is NEVER modified or re-encoded)
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioObjectUrl, setAudioObjectUrl] = useState<string | null>(null);
  const [projectAudioStatus, setProjectAudioStatus] = useState<
    'idle' | 'checking' | 'found' | 'missing'
  >('idle');
  const [hasServerAudio, setHasServerAudio] = useState<boolean>(false);
  const [motionThemeId, setMotionThemeId] = useState<MotionThemeId>(() => {
    if (isValidMotionThemeId(saved?.motionThemeId)) {
      return saved.motionThemeId;
    }
    return suggestMotionThemeForProject(saved?.projectSlug || '', saved?.audioFileName || '');
  });
  const [visualMoodPreset, setVisualMoodPreset] = useState<VisualMoodPreset>(() =>
    resolveVisualMoodPreset(saved?.visualMoodPreset)
  );
  const [culturalMotif, setCulturalMotif] = useState<CulturalMotifId>(() =>
    resolveCulturalMotif(saved?.culturalMotif).id
  );
  const [audioFileName, setAudioFileName] = useState<string>(
    hasSavedTimeline ? saved?.audioFileName || '' : ''
  );
  const [totalAudioDuration, setTotalAudioDuration] = useState<number>(
    hasSavedTimeline ? Number(saved?.totalAudioDuration) || 0 : 0
  );

  // Sequentially sorted local images
  const [images, setImages] = useState<UploadedImage[]>([]);

  // Optional user-uploaded SRT
  const [srtFileName, setSrtFileName] = useState<string>('');
  const [srtSegments, setSrtSegments] = useState<TranscriptSegment[]>([]);

  // Optional user-uploaded .txt scene timing plan
  const [timingPlanFileName, setTimingPlanFileName] = useState<string>('');
  const [timingPlanEntries, setTimingPlanEntries] = useState<TimingPlanEntry[]>([]);

  // Core timeline, subtitle & transcript state (preferences always survive refresh & reset)
  const initialZoomSpeed = resolveEffectiveZoomSpeed(
    typeof savedPrefs?.zoomSpeedPerSec === 'number' && savedPrefs.zoomSpeedPerSec >= 0.001
      ? savedPrefs.zoomSpeedPerSec
      : typeof saved?.zoomSpeedPerSec === 'number' && saved.zoomSpeedPerSec >= 0.001
        ? saved.zoomSpeedPerSec
        : DEFAULT_ZOOM_SPEED_PER_SEC
  );

  const [zoomSpeedPerSec, setZoomSpeedPerSec] = useState<number>(initialZoomSpeed);
  const [burnSubtitles, setBurnSubtitles] = useState<boolean>(false);
  const [kineticSubtitleMode, setKineticSubtitleMode] = useState<KineticSubtitleMode>(() => {
    const prefMode = savedPrefs?.kineticSubtitleMode;
    if (prefMode === 'off' || prefMode === 'highlights' || prefMode === 'all') {
      return prefMode;
    }
    return DEFAULT_STUDIO_DEFAULTS.kineticSubtitleMode;
  });
  const [subtitleSyncOffsetSec, setSubtitleSyncOffsetSec] = useState<number>(() => {
    if (typeof saved?.subtitleSyncOffsetSec === 'number' && Number.isFinite(saved.subtitleSyncOffsetSec)) {
      return clampSubtitleSyncOffsetSec(saved.subtitleSyncOffsetSec);
    }
    if (
      typeof savedPrefs?.subtitleSyncOffsetSec === 'number' &&
      Number.isFinite(savedPrefs.subtitleSyncOffsetSec)
    ) {
      return clampSubtitleSyncOffsetSec(savedPrefs.subtitleSyncOffsetSec);
    }
    return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  });
  const [kineticHighlightSelection, setKineticHighlightSelection] =
    useState<KineticHighlightSelectionMap>({});
  const [selectiveSubtitles, setSelectiveSubtitles] = useState<DialogueSubtitleEntry[]>([]);
  const [subtitleSourceMode, setSubtitleSourceMode] = useState<SubtitleSourceMode>('selective');
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyleConfig>({
    ...DEFAULT_SUBTITLE_STYLE,
    ...(saved?.subtitleStyle || {}),
    ...(savedPrefs?.subtitleStyle || {}),
  });
  const [burnChapterTitles, setBurnChapterTitles] = useState<boolean>(
    typeof savedPrefs?.burnChapterTitles === 'boolean'
      ? savedPrefs.burnChapterTitles
      : typeof saved?.burnChapterTitles === 'boolean'
        ? saved.burnChapterTitles
        : DEFAULT_STUDIO_DEFAULTS.chaptersEnabled
  );
  const [chapterTitleStyle, setChapterTitleStyle] = useState<ChapterTitleStyleConfig>(() => {
    const raw = {
      ...(saved?.chapterTitleStyle || {}),
      ...(savedPrefs?.chapterTitleStyle || {}),
    } as Partial<ChapterTitleStyleConfig>;
    const isLegacySchema = !raw.variant;
    const legacyFade = typeof raw.fadeMs === 'number' ? raw.fadeMs : 600;
    return {
      ...DEFAULT_CHAPTER_TITLE_STYLE,
      ...raw,
      fadeInMs: typeof raw.fadeInMs === 'number' ? raw.fadeInMs : isLegacySchema ? legacyFade : DEFAULT_CHAPTER_TITLE_STYLE.fadeInMs,
      fadeOutMs: typeof raw.fadeOutMs === 'number' ? raw.fadeOutMs : isLegacySchema ? legacyFade : DEFAULT_CHAPTER_TITLE_STYLE.fadeOutMs,
      defaultDurationSec:
        isLegacySchema && raw.defaultDurationSec === 5
          ? 7
          : typeof raw.defaultDurationSec === 'number'
            ? raw.defaultDurationSec
            : DEFAULT_CHAPTER_TITLE_STYLE.defaultDurationSec,
    };
  });
  const [chapterTitles, setChapterTitles] = useState<ChapterTitleEntry[]>(
    Array.isArray(saved?.chapterTitles) ? saved.chapterTitles : []
  );
  const [selectiveSrtFileName, setSelectiveSrtFileName] = useState<string>(
    saved?.selectiveSrtFileName || ''
  );
  const [chapterTitlesFileName, setChapterTitlesFileName] = useState<string>(
    saved?.chapterTitlesFileName || ''
  );
  const [alignmentModelUsed, setAlignmentModelUsed] = useState<string>(
    saved?.alignmentModelUsed || ''
  );
  const [transcriptSegments, setTranscriptSegments] = useState<TranscriptSegment[]>(
    Array.isArray(saved?.transcriptSegments) ? saved.transcriptSegments : []
  );
  const [scenes, setScenes] = useState<TimelineScene[]>(() => {
    const rawScenes = Array.isArray(saved?.scenes) ? saved.scenes : [];
    return rawScenes.length > 0 ? recalculateAllScenes(rawScenes, initialZoomSpeed) : [];
  });
  const [youtubeCtaPlacements, setYoutubeCtaPlacements] = useState<YoutubeCtaPlacement[]>(() =>
    normalizeYoutubeCtaPlacements(saved?.youtubeCtaPlacements)
  );
  const [timelineHistory, setTimelineHistory] = useState<TimelineHistoryState>(() =>
    createTimelineHistoryState({
      scenes: Array.isArray(saved?.scenes) ? recalculateAllScenes(saved.scenes, initialZoomSpeed) : [],
      chapterTitles: Array.isArray(saved?.chapterTitles) ? saved.chapterTitles : [],
      selectiveSubtitles: Array.isArray(saved?.selectiveSubtitles) ? saved.selectiveSubtitles : [],
      youtubeCtaPlacements: normalizeYoutubeCtaPlacements(saved?.youtubeCtaPlacements),
    })
  );
  const timelineHistoryRef = useRef<TimelineHistoryState>(timelineHistory);
  timelineHistoryRef.current = timelineHistory;
  const isApplyingHistoryRef = useRef<boolean>(false);
  const [historyToast, setHistoryToast] = useState<string | null>(null);
  const historyToastTimerRef = useRef<number | null>(null);

  // Processing state (Step 1)
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<TranscribeProgress | null>(null);
  const [retryNotice, setRetryNotice] = useState<RetryNotice | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Re-alignment state (Step 2)
  const [isRealigning, setIsRealigning] = useState(false);
  const [realignRetryNotice, setRealignRetryNotice] = useState<RetryNotice | null>(null);
  const [realignError, setRealignError] = useState<string | null>(null);
  const autoInitSlugAttemptedRef = useRef(false);

  // Global active/paused final render status (visible in TopBar across every view & step)
  const [globalRenderJob, setGlobalRenderJob] = useState<FinalRenderJobStatus | null>(null);

  // Single-step Undo snapshot for Ripple Time Shift (±sn)
  const [lastTimeShiftUndo, setLastTimeShiftUndo] = useState<{
    scenes: TimelineScene[];
    transcriptSegments: TranscriptSegment[];
    selectiveSubtitles: DialogueSubtitleEntry[];
    chapterTitles: ChapterTitleEntry[];
    sfxTrack: SfxEvent[];
    totalAudioDuration: number;
    summaryLabel: string;
  } | null>(null);

  // Single-step Undo snapshot for Replace Audio & 0-Quota Audio Resync (v4.7.0)
  const [audioReplaceUndo, setAudioReplaceUndo] = useState<{
    audioFile: File | null;
    audioObjectUrl: string | null;
    audioFileName: string;
    projectAudioStatus: 'idle' | 'checking' | 'found' | 'missing';
    totalAudioDuration: number;
    scenes: TimelineScene[];
    transcriptSegments: TranscriptSegment[];
    selectiveSubtitles: DialogueSubtitleEntry[];
    chapterTitles: ChapterTitleEntry[];
    sfxTrack: SfxEvent[];
    summaryLabel: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const syncActiveRender = () => {
      void fetchActiveFinalRender(projectSlug || undefined)
        .then((res) => {
          if (!active) return;
          const job = res.activeJob;
          if (job && (job.status === 'running' || job.status === 'paused')) {
            setGlobalRenderJob(job);
          } else {
            setGlobalRenderJob(null);
          }
        })
        .catch(() => undefined);
    };

    syncActiveRender();
    const onFocus = () => syncActiveRender();
    window.addEventListener('focus', onFocus);

    let timer: number | null = null;
    if (globalRenderJob?.status === 'running') {
      timer = window.setInterval(syncActiveRender, 3000);
    }
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      if (timer !== null) {
        window.clearInterval(timer);
      }
    };
  }, [projectSlug, globalRenderJob?.status]);

  // Hydrate project-isolated brand config & logo whenever active projectSlug changes or CTA modal opens (v4.9.1 / v5.2.6-hotfix)
  const lastBrandSlugRef = useRef<string>('');
  const channelNameSaveSeqRef = useRef<number>(0);
  useEffect(() => {
    const cleanSlug = projectSlug.trim();
    if (lastBrandSlugRef.current !== cleanSlug) {
      lastBrandSlugRef.current = cleanSlug;
      setActiveProjectBrandConfig(null);
    }
    let brandActive = true;
    const reqSeqAtFetch = channelNameSaveSeqRef.current;
    void fetchBrandStatus(cleanSlug || undefined)
      .then((res) => {
        if (!brandActive || !res) return;
        // Latest-wins: if user saved a newer channelName while fetch was in flight, do not revert it
        if (reqSeqAtFetch !== channelNameSaveSeqRef.current) return;
        const resolvedName = pickFirstRealCtaChannelName(
          res.channelName,
          res.defaults?.channelName
        );
        if (res.defaults) {
          const hydratedConfig: BrandPackagingConfig = {
            ...res.defaults,
            ...(resolvedName ? { channelName: resolvedName } : {}),
          };
          if (!resolvedName) {
            delete hydratedConfig.channelName;
          }
          setActiveProjectBrandConfig(hydratedConfig);
        }
        setActiveProjectBrandLogoUrl(res.hasLogo ? res.logoUrl : null);
        if (resolvedName) {
          setStudioDefaults((prev) =>
            pickFirstRealCtaChannelName(prev.channelName)
              ? prev
              : { ...prev, channelName: resolvedName }
          );
        }
      })
      .catch(() => undefined);
    return () => {
      brandActive = false;
    };
  }, [projectSlug, youtubeCtaModalOpen]);

  const handleSaveProjectChannelName = useCallback(
    async (rawChannelName: string): Promise<void> => {
      const cleanName = rawChannelName.trim().slice(0, 80);
      // v5.2.20: Single-character partial input (e.g. "S") must never be persisted
      if (cleanName.length > 0 && cleanName.length < 2) {
        return;
      }
      const reqSeq = ++channelNameSaveSeqRef.current;
      const trimmedReal = pickFirstRealCtaChannelName(cleanName);

      setActiveProjectBrandConfig((prev) => {
        const base: BrandPackagingConfig = prev ?? {
          introEnabled: true,
          introSec: studioDefaults.brandIntroSec ?? 5,
          introPlacement: studioDefaults.brandIntroPlacement ?? 'after_hook',
          chapterPauseSec: studioDefaults.chapterPauseSec ?? 3,
          outroEnabled: true,
          outroSec: studioDefaults.brandOutroSec ?? 10,
          outroTitle: studioDefaults.brandOutroTitle || 'İzlediğiniz için teşekkürler',
          outroSubtitle:
            studioDefaults.brandOutroSubtitle || 'Yeni bölümler için abone olmayı unutmayın',
          musicEnabled: false,
          musicTracks: [],
          musicDuckDb: studioDefaults.brandMusicDuckDb ?? -24,
        };
        const next: BrandPackagingConfig = { ...base };
        if (trimmedReal) {
          next.channelName = trimmedReal;
        } else if (!cleanName) {
          delete next.channelName;
        }
        return next;
      });

      if (trimmedReal) {
        setStudioDefaults((prev) => ({
          ...prev,
          channelName: trimmedReal,
        }));
      }

      const slugToSave = projectSlug.trim() || undefined;
      try {
        const saved = await saveBrandConfig({ channelName: cleanName }, slugToSave);
        // Latest-wins: ignore stale responses from slower earlier requests
        if (reqSeq !== channelNameSaveSeqRef.current) return;
        const confirmedName = pickFirstRealCtaChannelName(
          saved?.defaults?.channelName
        );
        if (confirmedName) {
          setActiveProjectBrandConfig((prev) =>
            prev ? { ...prev, channelName: confirmedName } : prev
          );
        }
      } catch {
        // Silent fallback — local optimistic state stays intact
      }
    },
    [projectSlug, studioDefaults]
  );

  // Check server health once on mount & hydrate persistent server studio-defaults + brand status
  useEffect(() => {
    let active = true;
    const unsub = subscribeServerReachable(setServerOnline);
    void fetchServerHealth().then((h) => {
      if (!active) return;
      setHasServerGeminiKey(h.hasServerGeminiKey);
      setHasDeepgramKey(h.hasDeepgramKey);
    });

    void Promise.all([
      fetchStudioDefaults().catch(() => null),
      fetchBrandStatus().catch(() => null),
    ]).then(([defaultsRes, brandRes]) => {
      if (!active) return;
      if (brandRes) {
        setActiveProjectBrandLogoUrl((prev) => prev ?? (brandRes.hasLogo ? brandRes.logoUrl : null));
      }
      const hydratedGlobalChannel = pickFirstRealCtaChannelName(
        brandRes?.channelName,
        brandRes?.defaults?.channelName,
        defaultsRes?.defaults?.channelName
      );
      const mergedDefaults: StudioDefaults = {
        ...DEFAULT_STUDIO_DEFAULTS,
        ...(defaultsRes?.defaults || {}),
        ...(brandRes?.defaults
          ? {
              brandIntroSec: brandRes.defaults.introSec ?? DEFAULT_STUDIO_DEFAULTS.brandIntroSec,
              brandOutroSec: brandRes.defaults.outroSec ?? DEFAULT_STUDIO_DEFAULTS.brandOutroSec,
              brandMusicDuckDb:
                brandRes.defaults.musicDuckDb ?? DEFAULT_STUDIO_DEFAULTS.brandMusicDuckDb,
            }
          : {}),
        ...(hydratedGlobalChannel ? { channelName: hydratedGlobalChannel } : {}),
      };
      if (!hydratedGlobalChannel && !pickFirstRealCtaChannelName(mergedDefaults.channelName)) {
        delete mergedDefaults.channelName;
      }
      setStudioDefaults(mergedDefaults);

      // Apply server-persisted studio-defaults.json (or smart defaults when no local prefs exist)
      if (defaultsRes?.hasPersistedFile || !savedPrefs) {
        const nextZoomSpeed = resolveEffectiveZoomSpeed(
          Number(((mergedDefaults.zoomRate || 0.65) / 100).toFixed(6))
        );
        // v5.2.19: Only apply global subtitle defaults when no active project is already mounted;
        // active projects always hydrate their own subtitle/kinetic state from disk files.
        if (!projectSlug.trim()) {
          setKineticSubtitleMode(mergedDefaults.kineticSubtitleMode);
          if (typeof mergedDefaults.burnSubtitles === 'boolean') {
            setBurnSubtitles(mergedDefaults.burnSubtitles);
          }
          if (
            mergedDefaults.subtitleSourceMode === 'selective' ||
            mergedDefaults.subtitleSourceMode === 'full'
          ) {
            setSubtitleSourceMode(mergedDefaults.subtitleSourceMode);
          }
        }
        if (typeof mergedDefaults.subtitleSyncOffsetSec === 'number') {
          setSubtitleSyncOffsetSec(clampSubtitleSyncOffsetSec(mergedDefaults.subtitleSyncOffsetSec));
        }
        setBurnChapterTitles(mergedDefaults.chaptersEnabled);
        setZoomSpeedPerSec(nextZoomSpeed);
        setPlayerVolume(mergedDefaults.playerVolume);
        setPlayerMuted(mergedDefaults.playerMuted);
        setStudioFlow((prev) => ({
          ...prev,
          enableAiVideoAudio: prev.enableAiVideoAudio === true,
          ...(typeof mergedDefaults.aiVideoAudioVolumeDb === 'number'
            ? { aiVideoAudioVolumeDb: mergedDefaults.aiVideoAudioVolumeDb }
            : {}),
          enableSfx: mergedDefaults.syntheticSfxEnabled,
          ...(typeof mergedDefaults.sfxVolumeDb === 'number'
            ? { sfxVolumeDb: mergedDefaults.sfxVolumeDb }
            : {}),
          enableRealSfx: mergedDefaults.realSfxEnabled,
          realSfxMasterDb: mergedDefaults.realSfxMasterDb,
          chapterSilenceThresholdSec: clampChapterSilenceThresholdSec(
            mergedDefaults.chapterSilenceThresholdSec
          ),
        }));
        if (
          mergedDefaults.llmProvider ||
          mergedDefaults.alignmentModel ||
          mergedDefaults.customLlmBaseUrl !== undefined ||
          mergedDefaults.customLlmModel !== undefined ||
          typeof mergedDefaults.allowFlashFallback === 'boolean'
        ) {
          setSettings((prev) => ({
            ...prev,
            ...(mergedDefaults.llmProvider ? { llmProvider: mergedDefaults.llmProvider } : {}),
            ...(mergedDefaults.alignmentModel ? { alignmentModel: mergedDefaults.alignmentModel } : {}),
            ...(typeof mergedDefaults.customLlmBaseUrl === 'string' &&
            mergedDefaults.customLlmBaseUrl.trim()
              ? { customLlmBaseUrl: mergedDefaults.customLlmBaseUrl }
              : {}),
            ...(typeof mergedDefaults.customLlmModel === 'string' &&
            mergedDefaults.customLlmModel.trim()
              ? { customLlmModel: mergedDefaults.customLlmModel }
              : {}),
            ...(typeof mergedDefaults.allowFlashFallback === 'boolean'
              ? { allowFlashFallback: mergedDefaults.allowFlashFallback }
              : {}),
          }));
        }
      }

      // Mark hydration finished after React commits hydrated state so mount never echoes a spurious POST
      window.setTimeout(() => {
        if (!active) return;
        studioDefaultsHydratedRef.current = true;
      }, 100);
    });

    return () => {
      active = false;
      unsub();
      if (defaultsSaveTimerRef.current !== null) {
        window.clearTimeout(defaultsSaveTimerRef.current);
        defaultsSaveTimerRef.current = null;
      }
    };
  }, []);

  const scheduleSaveStudioDefaults = useCallback((patch: Partial<StudioDefaults>) => {
    pendingDefaultsPatchRef.current = {
      ...pendingDefaultsPatchRef.current,
      ...patch,
    };
    setStudioDefaults((prev) => ({ ...prev, ...patch }));
    if (defaultsSaveTimerRef.current !== null) {
      window.clearTimeout(defaultsSaveTimerRef.current);
    }
    defaultsSaveTimerRef.current = window.setTimeout(() => {
      defaultsSaveTimerRef.current = null;
      const toSend = pendingDefaultsPatchRef.current;
      pendingDefaultsPatchRef.current = {};
      if (Object.keys(toSend).length === 0) return;
      void saveStudioDefaults(toSend).catch(() => {
        // Offline/transient error — localStorage still retains user settings
      });
    }, 400);
  }, []);

  const handleChangePlayerAudioPrefs = useCallback(
    (prefs: { playerVolume: number; playerMuted: boolean }) => {
      const clampedVol = Math.max(0, Math.min(1, Number(prefs.playerVolume) || 0));
      setPlayerVolume(clampedVol);
      setPlayerMuted(Boolean(prefs.playerMuted));
    },
    []
  );

  // While the studio server is unreachable, quietly check /api/health every 5s
  // so the offline banner disappears automatically once studyoyu_baslat.bat is running again.
  useEffect(() => {
    if (serverOnline) return;
    const timer = window.setInterval(() => {
      void fetchServerHealth().then((h) => {
        if (h.ok) {
          setHasServerGeminiKey(h.hasServerGeminiKey);
          setHasDeepgramKey(h.hasDeepgramKey);
        }
      });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [serverOnline]);

  // Automatically initialize ../projects/<slug>/ when entering Step 2 with scenes and no projectSlug yet
  useEffect(() => {
    if (projectSlug.trim()) {
      autoInitSlugAttemptedRef.current = false;
      return;
    }
    if (
      activeView !== 'editor' ||
      activeStep !== 2 ||
      scenes.length === 0 ||
      autoInitSlugAttemptedRef.current
    ) {
      return;
    }
    autoInitSlugAttemptedRef.current = true;
    const candidate = sanitizeSlugClient(
      audioFileName || srtFileName || timingPlanFileName || 'belgesel_projesi'
    );
    void initProjectFolder(candidate)
      .then((res) => setProjectSlug(res.projectSlug))
      .catch(() => {
        // Keep manual "Klasör Oluştur" button available if server is momentarily unavailable
      });
  }, [activeView, activeStep, scenes.length, projectSlug, audioFileName, srtFileName, timingPlanFileName]);

  // Auto-save durable user preferences (survives page reloads AND "Yeni Kurgu Başlat" / "Plan & Medyayı Sıfırla")
  useEffect(() => {
    try {
      const prefsPayload: PersistedUserPreferences = {
        zoomSpeedPerSec,
        burnSubtitles,
        kineticSubtitleMode,
        subtitleSyncOffsetSec,
        subtitleSourceMode,
        subtitleStyle,
        burnChapterTitles,
        chapterTitleStyle,
        settings,
        planPrefs,
        studioFlow,
        playerVolume,
        playerMuted,
        chapterPauseSec:
          studioDefaults.chapterPauseSec === 0 ||
          studioDefaults.chapterPauseSec === 2 ||
          studioDefaults.chapterPauseSec === 3 ||
          studioDefaults.chapterPauseSec === 4 ||
          studioDefaults.chapterPauseSec === 5
            ? (studioDefaults.chapterPauseSec as ChapterPauseSec)
            : 3,
        atmosphereFxMode: studioDefaults.atmosphereFxMode ?? 'subtle',
        brandIntroPlacement: studioDefaults.brandIntroPlacement ?? 'after_hook',
        ambienceAudioEnabled: studioDefaults.ambienceAudioEnabled !== false,
        enableMicroSfx: studioDefaults.enableMicroSfx !== false,
      };
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefsPayload));
    } catch {
      // Ignore storage quota errors
    }

    // Debounced (~400ms) sync of channel preferences to server disk (belgeselci/studio-defaults.json)
    const serverPatch: Partial<StudioDefaults> = {
      kineticSubtitleMode,
      subtitleSyncOffsetSec: clampSubtitleSyncOffsetSec(subtitleSyncOffsetSec),
      chaptersEnabled: burnChapterTitles,
      ambientAudioEnabled: studioFlow.enableAiVideoAudio !== false,
      aiVideoAudioVolumeDb: studioFlow.aiVideoAudioVolumeDb,
      syntheticSfxEnabled: studioFlow.enableSfx === true,
      sfxVolumeDb: studioFlow.sfxVolumeDb,
      realSfxEnabled: studioFlow.enableRealSfx !== false,
      realSfxMasterDb:
        typeof studioFlow.realSfxMasterDb === 'number' ? studioFlow.realSfxMasterDb : -14,
      chapterSilenceThresholdSec: clampChapterSilenceThresholdSec(
        studioFlow.chapterSilenceThresholdSec
      ),
      zoomRate: Number((zoomSpeedPerSec * 100).toFixed(4)),
      playerVolume: Number(playerVolume.toFixed(3)),
      playerMuted,
      burnSubtitles,
      subtitleSourceMode,
      llmProvider: settings.llmProvider || 'gemini',
      alignmentModel: settings.alignmentModel || DEFAULT_EDITOR_SETTINGS.alignmentModel,
      customLlmBaseUrl: settings.customLlmBaseUrl || '',
      customLlmModel: settings.customLlmModel || '',
      allowFlashFallback: settings.allowFlashFallback !== false,
    };
    const sig = JSON.stringify(serverPatch);
    if (!studioDefaultsHydratedRef.current) {
      lastSyncedDefaultsSigRef.current = sig;
      return;
    }
    if (sig !== lastSyncedDefaultsSigRef.current) {
      lastSyncedDefaultsSigRef.current = sig;
      scheduleSaveStudioDefaults(serverPatch);
    }
  }, [
    zoomSpeedPerSec,
    burnSubtitles,
    kineticSubtitleMode,
    subtitleSyncOffsetSec,
    subtitleSourceMode,
    subtitleStyle,
    burnChapterTitles,
    chapterTitleStyle,
    settings,
    planPrefs,
    studioFlow,
    playerVolume,
    playerMuted,
    studioDefaults.chapterPauseSec,
    studioDefaults.atmosphereFxMode,
    studioDefaults.brandIntroPlacement,
    studioDefaults.ambienceAudioEnabled,
    studioDefaults.enableMicroSfx,
    scheduleSaveStudioDefaults,
  ]);

  // Auto-save active project session to localStorage
  useEffect(() => {
    try {
      const payload: PersistedSession = {
        projectSlug,
        audioFileName,
        totalAudioDuration,
        zoomSpeedPerSec,
        burnSubtitles,
        kineticSubtitleMode,
        kineticHighlightSelection,
        subtitleSyncOffsetSec,
        subtitleSourceMode,
        subtitleStyle,
        selectiveSubtitles,
        selectiveSrtFileName,
        burnChapterTitles,
        chapterTitleStyle,
        chapterTitles,
        chapterTitlesFileName,
        alignmentModelUsed,
        transcriptSegments,
        scenes,
        sfxTrack,
        youtubeCtaPlacements,
        motionThemeId,
        visualMoodPreset,
        culturalMotif,
        settings,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      if (projectSlug.trim()) {
        saveProjectLocalSnapshot(projectSlug.trim(), payload);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [
    projectSlug,
    audioFileName,
    totalAudioDuration,
    zoomSpeedPerSec,
    burnSubtitles,
    kineticSubtitleMode,
    kineticHighlightSelection,
    subtitleSyncOffsetSec,
    subtitleSourceMode,
    subtitleStyle,
    selectiveSubtitles,
    selectiveSrtFileName,
    burnChapterTitles,
    chapterTitleStyle,
    chapterTitles,
    chapterTitlesFileName,
    alignmentModelUsed,
    transcriptSegments,
    scenes,
    sfxTrack,
    youtubeCtaPlacements,
    motionThemeId,
    visualMoodPreset,
    culturalMotif,
    settings,
  ]);

  // v5.2.3: Record deduplicated immutable snapshots (max 50 steps) on every timeline edit
  useEffect(() => {
    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      return;
    }
    setTimelineHistory((prev) =>
      pushHistorySnapshot(prev, {
        scenes,
        chapterTitles,
        selectiveSubtitles,
        youtubeCtaPlacements,
      })
    );
  }, [scenes, chapterTitles, selectiveSubtitles, youtubeCtaPlacements]);

  const showHistoryToast = useCallback((message: string) => {
    setHistoryToast(message);
    if (historyToastTimerRef.current !== null) {
      window.clearTimeout(historyToastTimerRef.current);
    }
    historyToastTimerRef.current = window.setTimeout(() => {
      setHistoryToast(null);
      historyToastTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (historyToastTimerRef.current !== null) {
        window.clearTimeout(historyToastTimerRef.current);
      }
    };
  }, []);

  const persistSnapshotToDisk = useCallback(
    (
      nextScenes: TimelineScene[],
      nextChapters: ChapterTitleEntry[],
      nextPlacements: YoutubeCtaPlacement[],
      nextKineticHighlightSelection?: KineticHighlightSelectionMap
    ) => {
      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      const effectiveKineticSel = nextKineticHighlightSelection ?? kineticHighlightSelection;
      const payload = buildTimelineJson(
        audioFileName || 'anlatim.mp3',
        totalAudioDuration,
        zoomSpeedPerSec,
        nextScenes,
        burnSubtitles,
        subtitleStyle,
        burnChapterTitles && nextChapters.length > 0,
        nextChapters,
        chapterTitleStyle,
        sfxTrack,
        studioFlow,
        kineticSubtitleMode,
        kineticSubtitleMode !== 'off',
        undefined,
        undefined,
        studioDefaults.youtubeCtaEnabled !== false,
        studioDefaults.atmosphereFxMode ?? 'subtle',
        studioDefaults.ambienceAudioEnabled !== false,
        studioDefaults.enableMicroSfx !== false,
        motionThemeId,
        visualMoodPreset,
        culturalMotif,
        subtitleSyncOffsetSec,
        'auto',
        nextPlacements,
        effectiveKineticSel
      );
      void saveProjectTimeline(activeSlug, { timeline: payload }).catch(() => undefined);
    },
    [
      projectSlug,
      audioFileName,
      totalAudioDuration,
      zoomSpeedPerSec,
      burnSubtitles,
      subtitleStyle,
      burnChapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow,
      kineticSubtitleMode,
      kineticHighlightSelection,
      studioDefaults.youtubeCtaEnabled,
      studioDefaults.atmosphereFxMode,
      studioDefaults.ambienceAudioEnabled,
      studioDefaults.enableMicroSfx,
      motionThemeId,
      visualMoodPreset,
      culturalMotif,
      subtitleSyncOffsetSec,
    ]
  );

  const handleChangeKineticHighlightSelection = useCallback(
    (next: KineticHighlightSelectionMap) => {
      const cleanNext: KineticHighlightSelectionMap = {};
      if (next && typeof next === 'object' && !Array.isArray(next)) {
        for (const [k, v] of Object.entries(next)) {
          if (k && typeof v === 'boolean') cleanNext[k] = v;
        }
      }
      setKineticHighlightSelection(cleanNext);
      const activeSlug = projectSlug.trim();
      if (activeSlug && scenes.length > 0) {
        persistSnapshotToDisk(scenes, chapterTitles, youtubeCtaPlacements, cleanNext);
      }
    },
    [projectSlug, scenes, chapterTitles, youtubeCtaPlacements, persistSnapshotToDisk]
  );

  const handleChangeYoutubeCtaPlacements = useCallback(
    (nextRaw: YoutubeCtaPlacement[]) => {
      const normalized = normalizeYoutubeCtaPlacements(nextRaw);
      setYoutubeCtaPlacements(normalized);
      persistSnapshotToDisk(scenes, chapterTitles, normalized);
    },
    [scenes, chapterTitles, persistSnapshotToDisk]
  );

  const handleGlobalUndo = useCallback(() => {
    const res = undoHistory(timelineHistoryRef.current);
    if (!res.changed || !res.snapshot) return;
    isApplyingHistoryRef.current = true;
    timelineHistoryRef.current = res.state;
    setTimelineHistory(res.state);
    setScenes(res.snapshot.scenes);
    setChapterTitles(res.snapshot.chapterTitles);
    setSelectiveSubtitles(res.snapshot.selectiveSubtitles);
    setYoutubeCtaPlacements(res.snapshot.youtubeCtaPlacements);
    persistSnapshotToDisk(
      res.snapshot.scenes,
      res.snapshot.chapterTitles,
      res.snapshot.youtubeCtaPlacements
    );
    showHistoryToast(
      `↩️ Geri alındı (${res.state.past.length} geri · ${res.state.future.length} ileri)`
    );
  }, [persistSnapshotToDisk, showHistoryToast]);

  const handleGlobalRedo = useCallback(() => {
    const res = redoHistory(timelineHistoryRef.current);
    if (!res.changed || !res.snapshot) return;
    isApplyingHistoryRef.current = true;
    timelineHistoryRef.current = res.state;
    setTimelineHistory(res.state);
    setScenes(res.snapshot.scenes);
    setChapterTitles(res.snapshot.chapterTitles);
    setSelectiveSubtitles(res.snapshot.selectiveSubtitles);
    setYoutubeCtaPlacements(res.snapshot.youtubeCtaPlacements);
    persistSnapshotToDisk(
      res.snapshot.scenes,
      res.snapshot.chapterTitles,
      res.snapshot.youtubeCtaPlacements
    );
    showHistoryToast(
      `↪️ İleri alındı (${res.state.past.length} geri · ${res.state.future.length} ileri)`
    );
  }, [persistSnapshotToDisk, showHistoryToast]);

  // v5.2.3: Global Ctrl+Z / Cmd+Z (Undo) and Ctrl+Y / Ctrl+Shift+Z / Cmd+Shift+Z (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (shouldIgnoreUndoRedoShortcut(e.target)) return;
      const key = String(e.key || '').toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (canUndo(timelineHistoryRef.current)) {
          e.preventDefault();
          handleGlobalUndo();
        }
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        if (canRedo(timelineHistoryRef.current)) {
          e.preventDefault();
          handleGlobalRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleGlobalUndo, handleGlobalRedo]);

  const revokeBlobUrlIfNeeded = (url: string | null) => {
    if (url && url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  };

  // Cleanup object URLs on unmount
  const audioUrlRef = useRef<string | null>(null);
  audioUrlRef.current = audioObjectUrl;
  const imagesRef = useRef<UploadedImage[]>([]);
  imagesRef.current = images;

  useEffect(() => {
    return () => {
      revokeBlobUrlIfNeeded(audioUrlRef.current);
      for (const img of imagesRef.current) {
        if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
      }
    };
  }, []);

  const diskSubtitlesHydratedSlugRef = useRef<string>('');

  // v5.2.19: Strictly hydrate active project's own audio, transcript.json, selective subtitles,
  // burnSubtitles, kineticSubtitleMode, and kineticHighlightSelection from disk on project mount/change
  // so zero stale localStorage data ever leaks across projects.
  useEffect(() => {
    const slug = projectSlug.trim();
    if (!slug) {
      setProjectAudioStatus(audioObjectUrl ? 'found' : 'missing');
      return;
    }

    const expectedPrefix = `/api/projects/${encodeURIComponent(slug)}/audio`;
    const audioAlreadyBound = Boolean(
      audioFile ||
        (audioObjectUrl &&
          (audioObjectUrl.startsWith('blob:') || audioObjectUrl.startsWith(expectedPrefix)))
    );
    if (audioAlreadyBound && diskSubtitlesHydratedSlugRef.current === slug) {
      setProjectAudioStatus('found');
      return;
    }

    let cancelled = false;
    if (!audioAlreadyBound) {
      setProjectAudioStatus('checking');
    }
    void loadProjectTimeline(slug)
      .then((res) => {
        if (cancelled) return;
        diskSubtitlesHydratedSlugRef.current = slug;
        const diskHasAudio = Boolean(res.hasServerAudio || res.detectedAudioFile);
        setHasServerAudio(diskHasAudio);
        if (isValidMotionThemeId(res.motionThemeId)) {
          setMotionThemeId(res.motionThemeId);
        }
        const nextMood = normalizeVisualMoodPresetOrUndefined(res.visualMoodPreset);
        if (nextMood) {
          setVisualMoodPreset(nextMood);
        }
        const nextMotif = normalizeCulturalMotifOrUndefined(res.culturalMotif);
        if (nextMotif) {
          setCulturalMotif(nextMotif);
        }

        // Clean project-isolated subtitle & kinetic hydration directly from disk
        const diskSelective = Array.isArray(res.selectiveSubtitles)
          ? res.selectiveSubtitles
          : Array.isArray(res.dialogueSubtitles)
            ? res.dialogueSubtitles
            : [];
        setSelectiveSubtitles(diskSelective);
        setSelectiveSrtFileName(res.hasDiskSubtitlesSrt ? 'subtitles.srt' : '');
        if (diskSelective.length > 0) {
          setSubtitleSourceMode('selective');
          setBurnSubtitles(true);
        } else {
          setSubtitleSourceMode('selective');
          setBurnSubtitles(Boolean(res.burnSubtitles));
        }

        const diskTranscript = Array.isArray(res.transcriptSegments) ? res.transcriptSegments : [];
        if (diskTranscript.length > 0) {
          setTranscriptSegments(diskTranscript);
        }

        if (
          res.kineticSubtitleMode === 'off' ||
          res.kineticSubtitleMode === 'highlights' ||
          res.kineticSubtitleMode === 'all'
        ) {
          setKineticSubtitleMode(res.kineticSubtitleMode);
        }

        const diskKineticSel =
          res.kineticHighlightSelection &&
          typeof res.kineticHighlightSelection === 'object' &&
          !Array.isArray(res.kineticHighlightSelection)
            ? { ...res.kineticHighlightSelection }
            : {};
        setKineticHighlightSelection(diskKineticSel);

        const diskTl =
          res.timeline && typeof res.timeline === 'object' && !Array.isArray(res.timeline)
            ? (res.timeline as Record<string, unknown>)
            : null;
        if (Array.isArray(diskTl?.youtubeCtaPlacements) && diskTl.youtubeCtaPlacements.length > 0) {
          const hydratedCtas = normalizeYoutubeCtaPlacements(diskTl.youtubeCtaPlacements);
          if (hydratedCtas.length > 0) {
            setYoutubeCtaPlacements((prev) => (prev.length > 0 ? prev : hydratedCtas));
          }
        }
        if (audioFile) {
          setProjectAudioStatus('found');
        } else if (diskHasAudio) {
          const streamUrl = res.audioStreamUrl || buildProjectAudioUrl(slug);
          setAudioObjectUrl((prev) => {
            if (prev && prev.startsWith('blob:')) return prev;
            return streamUrl;
          });
          setAudioFileName((prev) => prev || res.detectedAudioFile || 'input.mp3');
          setProjectAudioStatus('found');
        } else {
          setProjectAudioStatus('missing');
        }
      })
      .catch(() => {
        if (!cancelled && !audioAlreadyBound) {
          setHasServerAudio(false);
          setProjectAudioStatus('missing');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectSlug, audioFile, audioObjectUrl]);

  const handleProjectAudioDetected = (
    detectedAudioFile: string | null,
    audioStreamUrl?: string | null
  ) => {
    if (detectedAudioFile && projectSlug.trim()) {
      setHasServerAudio(true);
    }
    if (audioFile) {
      setProjectAudioStatus('found');
      return;
    }
    if (detectedAudioFile && projectSlug.trim()) {
      const nextUrl = audioStreamUrl || buildProjectAudioUrl(projectSlug.trim());
      setAudioObjectUrl((prev) => (prev && prev.startsWith('blob:') ? prev : nextUrl));
      setAudioFileName((prev) => prev || detectedAudioFile);
      setProjectAudioStatus('found');
    } else if (!audioObjectUrl) {
      setProjectAudioStatus('missing');
    }
  };

  const handleSelectAudio = async (file: File) => {
    setErrorMessage(null);
    try {
      const { durationSec, objectUrl } = await readAudioDuration(file);
      revokeBlobUrlIfNeeded(audioObjectUrl);
      setAudioFile(file);
      setAudioObjectUrl(objectUrl);
      setAudioFileName(file.name);
      setTotalAudioDuration(durationSec);
      setProjectAudioStatus('found');
      logAction('Proje', `Ses dosyası seçildi: ${file.name} (${Math.round(durationSec)}sn)`, {
        projectSlug: projectSlug || undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ses dosyası okunamadı.';
      setErrorMessage(msg);
      logError('Proje', msg, err);
    }
  };

  const handleClearAudio = () => {
    revokeBlobUrlIfNeeded(audioObjectUrl);
    setAudioFile(null);
    setAudioObjectUrl(null);
    setAudioFileName('');
    setHasServerAudio(false);
    setProjectAudioStatus('missing');
    const srtEnd = srtSegments.reduce((max, s) => Math.max(max, s.endSec), 0);
    const planEnd = timingPlanEntries.reduce((max, e) => Math.max(max, e.endSec), 0);
    const fallbackEnd = Math.max(srtEnd, planEnd);
    setTotalAudioDuration(fallbackEnd > 0 ? Number(fallbackEnd.toFixed(2)) : 0);
  };

  const handleAddImages = (newFiles: File[]) => {
    setErrorMessage(null);
    const existingFiles = images.map((i) => i.file).filter((f): f is File => Boolean(f));
    const byName = new Map<string, File>();
    for (const f of existingFiles) byName.set(f.name, f);
    for (const f of newFiles) byName.set(f.name, f);

    for (const img of images) {
      if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
    }
    const sorted = sortAndParseImages(Array.from(byName.values()));
    setImages(sorted);
  };

  const handleRemoveImage = (id: string) => {
    setImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.objectUrl) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((i) => i.id !== id);
    });
  };

  const handleClearImages = () => {
    for (const img of images) {
      if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
    }
    setImages([]);
  };

  const handleUploadSrt = async (file: File) => {
    setErrorMessage(null);
    try {
      const text = await file.text();
      const parsed = parseSrtToSegments(text);
      if (parsed.length === 0) {
        setErrorMessage('SRT dosyasında geçerli zaman damgalı satır bulunamadı.');
        return;
      }
      setSrtFileName(file.name);
      setSrtSegments(parsed);
      // If no audio file is uploaded, automatically derive total duration from the last SRT timestamp
      if (!audioFile) {
        const lastEnd = parsed.reduce((max, s) => Math.max(max, s.endSec), 0);
        if (lastEnd > 0) {
          setTotalAudioDuration(Number(lastEnd.toFixed(2)));
        }
      }
    } catch {
      setErrorMessage('SRT dosyası okunamadı.');
    }
  };

  const handleClearSrt = () => {
    setSrtFileName('');
    setSrtSegments([]);
    if (!audioFile && scenes.length === 0) {
      const planEnd = timingPlanEntries.reduce((max, e) => Math.max(max, e.endSec), 0);
      setTotalAudioDuration(planEnd > 0 ? Number(planEnd.toFixed(2)) : 0);
    }
  };

  const handleUploadTimingPlan = async (file: File) => {
    setErrorMessage(null);
    try {
      const text = await file.text();
      const parsed = parseTimingPlanTxt(text);
      if (parsed.length === 0) {
        setErrorMessage(
          'TXT dosyasında geçerli sahne süresi bulunamadı. Örnek format: "1. Başlık" ve alt satırda "Zaman: 00:00:00 - 00:00:17 (17 saniye)".'
        );
        return;
      }
      setTimingPlanFileName(file.name);
      setTimingPlanEntries(parsed);
      if (!audioFile && srtSegments.length === 0) {
        const lastEnd = parsed.reduce((max, e) => Math.max(max, e.endSec), 0);
        if (lastEnd > 0) {
          setTotalAudioDuration(Number(lastEnd.toFixed(2)));
        }
      }
    } catch {
      setErrorMessage('TXT süre planı dosyası okunamadı.');
    }
  };

  const handleClearTimingPlan = () => {
    setTimingPlanFileName('');
    setTimingPlanEntries([]);
    if (!audioFile && srtSegments.length === 0 && scenes.length === 0) {
      setTotalAudioDuration(0);
    }
  };

  const handleStartProcess = async () => {
    const canUseServerAudio = Boolean(!audioFile && hasServerAudio && projectSlug.trim());
    if (!audioFile && !canUseServerAudio && srtSegments.length === 0 && timingPlanEntries.length === 0) {
      setErrorMessage(
        audioFileName
          ? `"${audioFileName}" ses dosyası sunucuda bulunamadı. Lütfen ses dosyasını, bir .SRT veya .TXT süre planı seçin.`
          : 'Lütfen bir ses dosyası (.mp3, .wav, .m4a), hazır .SRT transkripti veya .TXT süre planı yükleyin.'
      );
      return;
    }

    const srtMaxEnd = srtSegments.reduce((max, s) => Math.max(max, s.endSec), 0);
    const planMaxEnd = timingPlanEntries.reduce((max, e) => Math.max(max, e.endSec), 0);
    const effectiveDuration =
      totalAudioDuration > 0
        ? totalAudioDuration
        : Math.max(srtMaxEnd, planMaxEnd);

    if (effectiveDuration <= 0 && !canUseServerAudio) {
      setErrorMessage('Toplam süre okunamadı. Geçerli bir ses, .SRT veya .TXT dosyası seçin.');
      return;
    }

    // v4.9.2: Modern 0-image autonomous start flow (supports both browser File AND server-stored project audio).
    if (
      (audioFile || canUseServerAudio) &&
      images.length === 0 &&
      srtSegments.length === 0 &&
      timingPlanEntries.length === 0
    ) {
      setErrorMessage(null);
      if (effectiveDuration > 0 && effectiveDuration !== totalAudioDuration) {
        setTotalAudioDuration(Number(effectiveDuration.toFixed(2)));
      }
      if (audioFile) {
        try {
          const ensuredSlug = await handleEnsureProjectSlug();
          if (ensuredSlug) {
            void saveProjectAudio(ensuredSlug, audioFile)
              .then(() => setHasServerAudio(true))
              .catch(() => undefined);
          }
        } catch {
          // Non-fatal: still transition to Transkript & Plan Stüdyosu with pre-attached audio
        }
      }
      setTranscribeAudioHandoff({
        file: audioFile,
        serverAudioProjectSlug: canUseServerAudio ? projectSlug.trim() : undefined,
        fileName: audioFile?.name || audioFileName || 'input.mp3',
        durationSec: effectiveDuration > 0 ? Number(effectiveDuration.toFixed(2)) : 0,
        autoStartTranscribe: true,
        nonce: Date.now(),
      });
      setActiveView('transcribe');
      logAction(
        'Proje',
        `Adım 1 otonom akış: Transkript & Plan Stüdyosuna geçildi (${audioFile?.name || audioFileName || 'input.mp3'})`,
        { projectSlug: projectSlug || undefined, fromServerAudio: canUseServerAudio }
      );
      return;
    }

    if (images.length === 0) {
      // Manual .SRT / .TXT without legacy images: route cleanly to Transkript & Plan Stüdyosu
      if (audioFile || canUseServerAudio) {
        setTranscribeAudioHandoff({
          file: audioFile,
          serverAudioProjectSlug: canUseServerAudio ? projectSlug.trim() : undefined,
          fileName: audioFile?.name || audioFileName || 'input.mp3',
          durationSec: effectiveDuration > 0 ? Number(effectiveDuration.toFixed(2)) : 0,
          autoStartTranscribe: false,
          nonce: Date.now(),
        });
      }
      setActiveView('transcribe');
      return;
    }

    if (effectiveDuration !== totalAudioDuration) {
      setTotalAudioDuration(Number(effectiveDuration.toFixed(2)));
    }

    // Direct exact timing path: if the uploaded .txt plan specifies timings for every uploaded image,
    // construct the exact zero-gap constant-zoom timeline immediately with 100% fidelity to the .txt durations.
    if (timingPlanEntries.length > 0) {
      const matched = matchImagesToTimingPlan(images, timingPlanEntries);
      const matchedCount = matched.filter(Boolean).length;

      if (matchedCount === images.length) {
        setErrorMessage(null);
        const plannedScenes = buildTimelineFromTimingPlan(
          images,
          timingPlanEntries,
          effectiveDuration,
          zoomSpeedPerSec,
          srtSegments
        );
        setTranscriptSegments(srtSegments);
        setScenes(plannedScenes);
        setAlignmentModelUsed('Süre Planı (.txt)');
        setActiveStep(2);
        return;
      }
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsProcessing(true);
    setErrorMessage(null);
    setRetryNotice(null);
    logAction(
      'Transkript',
      srtSegments.length > 0
        ? `Hazır SRT + ${images.length} görsel eşleştirme başlatıldı`
        : `Transkript ve ${images.length} görsel eşleştirme başlatıldı`,
      { projectSlug: projectSlug || undefined }
    );

    try {
      let finalTranscript: TranscriptSegment[] = [];

      if (srtSegments.length > 0) {
        finalTranscript = srtSegments;
      } else if (audioFile) {
        finalTranscript = await transcribeAudioInChunks(audioFile, settings, {
          signal: controller.signal,
          onProgress: (p) => setProgress(p),
          onRetryWait: (notice) => setRetryNotice(notice),
        });
      }

      if (controller.signal.aborted) return;

      const preferredAlignModel = settings.alignmentModel || 'gemini-4-hydrogen';
      setProgress({
        phase: 'aligning',
        currentChunk: 1,
        totalChunks: 1,
        message:
          timingPlanEntries.length > 0
            ? `${images.length} görsel .TXT süre planı + ${preferredAlignModel} ile yerleştiriliyor...`
            : `${images.length} sıralı görsel ${preferredAlignModel} ile transkripte eşleştiriliyor...`,
      });

      const { scenes: alignedScenes, modelUsed } = await alignImagesWithTranscript(
        finalTranscript,
        images,
        effectiveDuration,
        zoomSpeedPerSec,
        settings,
        {
          signal: controller.signal,
          onRetryWait: (notice) => setRetryNotice(notice),
          timingPlan: timingPlanEntries,
        }
      );

      if (controller.signal.aborted) return;

      setTranscriptSegments(finalTranscript);
      setScenes(alignedScenes);
      setAlignmentModelUsed(
        timingPlanEntries.length > 0 ? `${modelUsed} + .txt` : modelUsed
      );
      setActiveStep(2);

      // v4.6.3: Persist transcript.json (+ subtitles.srt) automatically when a project slug is ready
      if (finalTranscript.length > 0 && alignedScenes.length > 0) {
        const activeSlug = projectSlug.trim();
        const saveInitialTranscript = async (slugToUse: string) => {
          const timelinePayload = buildTimelineJson(
            audioFileName || audioFile?.name || 'anlatim.mp3',
            effectiveDuration,
            zoomSpeedPerSec,
            alignedScenes,
            burnSubtitles && finalTranscript.length > 0,
            subtitleStyle,
            burnChapterTitles && chapterTitles.length > 0,
            chapterTitles,
            chapterTitleStyle,
            sfxTrack,
            studioFlow,
            kineticSubtitleMode,
            kineticSubtitleMode !== 'off',
            undefined,
            undefined,
            true,
            'subtle',
            true,
            true,
            motionThemeId,
            visualMoodPreset,
            culturalMotif,
            subtitleSyncOffsetSec,
            'auto',
            youtubeCtaPlacements
          );
          await saveProjectTimeline(slugToUse, {
            timeline: timelinePayload,
            transcriptJson: { segments: finalTranscript },
            subtitlesSrt: segmentsToSrt(finalTranscript),
          });
        };
        if (activeSlug) {
          void saveInitialTranscript(activeSlug).catch(() => {
            // non-fatal background persistence
          });
        } else {
          const defaultSlug = sanitizeSlugClient(
            audioFile?.name || audioFileName || srtFileName || 'belgesel_projesi'
          );
          void initProjectFolder(defaultSlug)
            .then((res) => {
              setProjectSlug(res.projectSlug);
              return saveInitialTranscript(res.projectSlug);
            })
            .catch(() => {
              // non-fatal background persistence
            });
        }
      }

      notifySuccess(
        'Transkript ve zaman çizelgesi hazır',
        `${alignedScenes.length} sahne eşleştirildi (${modelUsed}).`
      );
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setErrorMessage('İşlem iptal edildi.');
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Transkript veya görsel eşleştirme sırasında bir hata oluştu.';
        setErrorMessage(msg);
        notifyError('Transkript / Eşleştirme hatası', msg);
      }
    } finally {
      setIsProcessing(false);
      setProgress(null);
      setRetryNotice(null);
      abortControllerRef.current = null;
    }
  };

  const handleRealignWithHydrogen = async () => {
    if ((transcriptSegments.length === 0 && timingPlanEntries.length === 0) || scenes.length === 0 || isRealigning) {
      return;
    }

    setIsRealigning(true);
    setRealignError(null);
    setRealignRetryNotice(null);

    try {
      const imageListForAlignment = scenes.map((sc) => ({
        id: sc.id,
        orderNumber: sc.orderNumber,
        filename: sc.filename,
        cleanTitle: sc.cleanTitle,
        objectUrl: images.find((im) => im.filename === sc.filename)?.objectUrl || '',
      }));

      const hydrogenSettings: EditorSettings = {
        ...settings,
        alignmentModel: settings.alignmentModel || 'gemini-4-hydrogen',
      };

      const { scenes: alignedScenes, modelUsed } = await alignImagesWithTranscript(
        transcriptSegments,
        imageListForAlignment,
        totalAudioDuration,
        zoomSpeedPerSec,
        hydrogenSettings,
        {
          onRetryWait: (notice) => setRealignRetryNotice(notice),
          timingPlan: timingPlanEntries,
        }
      );

      setScenes(alignedScenes);
      setAlignmentModelUsed(
        timingPlanEntries.length > 0 ? `${modelUsed} + .txt` : modelUsed
      );
    } catch (err) {
      setRealignError(
        err instanceof Error ? err.message : 'Yeniden eşleştirme sırasında hata oluştu.'
      );
    } finally {
      setIsRealigning(false);
      setRealignRetryNotice(null);
    }
  };

  const handleCancelProcess = () => {
    abortControllerRef.current?.abort();
  };

  const handleChangeZoomSpeed = (nextSpeed: number) => {
    const clamped = resolveEffectiveZoomSpeed(Number(nextSpeed));
    setZoomSpeedPerSec(clamped);
    setScenes((prev) => recalculateAllScenes(prev, clamped, studioFlow.transitionDurationSec));
  };

  const handleAdjustSceneDuration = (sceneIndex: number, newDurationSec: number) => {
    setScenes((prev) =>
      adjustSceneDurationAdjacentOnly(
        prev,
        sceneIndex,
        newDurationSec,
        zoomSpeedPerSec,
        transcriptSegments
      )
    );
  };

  const handleToggleZoomDirection = (sceneIndex: number) => {
    setScenes((prev) => {
      const toggled = prev.map((sc, idx) => {
        if (idx !== sceneIndex) return sc;
        const nextDir = sc.zoomDirection === 'uzaklas' ? ('yakinlas' as const) : ('uzaklas' as const);
        return {
          ...sc,
          zoomDirection: nextDir,
          cameraMotion: zoomDirectionToCameraMotion(nextDir),
        };
      });
      return recalculateAllScenes(toggled, zoomSpeedPerSec, studioFlow.transitionDurationSec);
    });
  };

  const handleChangeSceneMediaType = (sceneIndex: number, nextType: SceneMediaType) => {
    setScenes((prev) =>
      prev.map((sc, idx) => {
        if (idx !== sceneIndex) return sc;
        const nextCameraMotion: CameraMotionType | undefined = isStaticSceneMediaType(nextType)
          ? sc.cameraMotion || zoomDirectionToCameraMotion(sc.zoomDirection)
          : undefined;
        const nextStockQueries =
          (nextType === 'stock_video' || nextType === 'stock_image') &&
          (!sc.stockQueries || sc.stockQueries.length === 0)
            ? [sc.era ? `ancient historical ${sc.era}` : sc.cleanTitle]
            : sc.stockQueries;
        const nextMotionSpec =
          nextType === 'motion_graphic' && !sc.motionSpec
            ? {
                template: 'highlighter_doc',
                data: {
                  sourceLabel: sc.era || sc.cleanTitle,
                  excerpt: sc.matchedExcerpt || sc.cleanTitle,
                  highlights: [sc.cleanTitle],
                  paperStyle: 'parchment_dark',
                },
              }
            : sc.motionSpec;
        return {
          ...sc,
          mediaType: nextType,
          cameraMotion: nextCameraMotion,
          stockQueries: nextStockQueries,
          motionSpec: nextMotionSpec,
        };
      })
    );
  };

  const handleChangeSceneCameraMotion = (sceneIndex: number, nextMotion: CameraMotionType) => {
    setScenes((prev) => {
      const updated = prev.map((sc, idx) => {
        if (idx !== sceneIndex) return sc;
        const syncedDir = cameraMotionToZoomDirection(nextMotion, sc.zoomDirection);
        return {
          ...sc,
          cameraMotion: nextMotion,
          zoomDirection: syncedDir,
        };
      });
      return recalculateAllScenes(updated, zoomSpeedPerSec, studioFlow.transitionDurationSec);
    });
  };

  const handleUpdateScene = (sceneIndex: number, patch: Partial<TimelineScene>) => {
    setScenes((prev) =>
      prev.map((sc, idx) => (idx === sceneIndex ? { ...sc, ...patch } : sc))
    );
  };

  const handleBatchUpdateScenes = (updater: (prev: TimelineScene[]) => TimelineScene[]) => {
    setScenes((prev) => updater(prev));
  };

  const handleAutoGenerateSfx = (): SfxEvent[] => {
    const generated = generateAutoSfxTrack(scenes, chapterTitles, studioFlow);
    setSfxTrack(generated);
    if (!studioFlow.enableSfx && generated.length > 0) {
      setStudioFlow((prev) => ({ ...prev, enableSfx: true }));
    }
    return generated;
  };

  const handleToggleEnableSfx = (enabled: boolean) => {
    setStudioFlow((prev) => ({ ...prev, enableSfx: enabled }));
  };

  const handleChangeSfxVolumeDb = (volumeDb: number) => {
    const clamped = Math.max(-40, Math.min(0, Math.round(volumeDb)));
    setStudioFlow((prev) => ({ ...prev, sfxVolumeDb: clamped }));
  };

  const handleToggleEnableAiVideoAudio = (enabled: boolean) => {
    setStudioFlow((prev) => ({ ...prev, enableAiVideoAudio: enabled }));
  };

  const handleChangeAiVideoAudioVolumeDb = (volumeDb: number) => {
    const clamped = Math.max(-30, Math.min(-12, Math.round(volumeDb)));
    setStudioFlow((prev) => ({ ...prev, aiVideoAudioVolumeDb: clamped }));
  };

  const handleToggleEnableRealSfx = (enabled: boolean) => {
    setStudioFlow((prev) => ({ ...prev, enableRealSfx: enabled }));
  };

  const handleChangeRealSfxMasterDb = (volumeDb: number) => {
    const clamped = Math.max(-24, Math.min(-6, Math.round(volumeDb)));
    setStudioFlow((prev) => ({ ...prev, realSfxMasterDb: clamped }));
  };

  const handleEnsureProjectSlug = async (preferredName?: string): Promise<string> => {
    const candidate =
      (preferredName || '').trim() ||
      projectSlug.trim() ||
      sanitizeSlugClient(audioFileName || srtFileName || 'belgesel_projesi');
    const res = await initProjectFolder(candidate);
    setProjectSlug(res.projectSlug);
    if (res.created) {
      setProjectsRefreshNonce((n) => n + 1);
    }
    logAction('Proje', res.created ? `Yeni proje klasörü oluşturuldu` : `Proje açıldı`, {
      projectSlug: res.projectSlug,
      sceneCount: scenes.length,
    });
    return res.projectSlug;
  };

  const handleReattachAudio = async (file: File) => {
    try {
      const { objectUrl } = await readAudioDuration(file);
      revokeBlobUrlIfNeeded(audioObjectUrl);
      setAudioFile(file);
      setAudioObjectUrl(objectUrl);
      setAudioFileName(file.name);
      setProjectAudioStatus('found');
    } catch {
      // ignore invalid file
    }
  };

  /**
   * v4.7.0: Replaces the audio file directly from Step 2 WITHOUT altering existing scenes,
   * persists the new audio file to the project folder, and stores a full 1-click Undo snapshot
   * so the user can run 0-quota Smart Resync (Deepgram) or Instant Proportional Rescale safely.
   */
  const handleReplaceAudioPreservingTimeline = async (
    file: File
  ): Promise<{
    fileName: string;
    durationSec: number;
    prevDurationSec: number;
    savedToDisk: boolean;
  }> => {
    const prevDurationSec = totalAudioDuration;
    const { durationSec, objectUrl } = await readAudioDuration(file);
    const cleanDuration = Number(durationSec.toFixed(2));

    // Preserve previous state (including previous audioObjectUrl) for 1-click Undo
    if (audioReplaceUndo?.audioObjectUrl && audioReplaceUndo.audioObjectUrl !== audioObjectUrl) {
      revokeBlobUrlIfNeeded(audioReplaceUndo.audioObjectUrl);
    }
    setAudioReplaceUndo({
      audioFile,
      audioObjectUrl,
      audioFileName,
      projectAudioStatus,
      totalAudioDuration: prevDurationSec,
      scenes: scenes.map((sc) => ({ ...sc })),
      transcriptSegments: transcriptSegments.map((t) => ({ ...t })),
      selectiveSubtitles: selectiveSubtitles.map((d) => ({ ...d })),
      chapterTitles: chapterTitles.map((c) => ({ ...c })),
      sfxTrack: sfxTrack.map((s) => ({ ...s })),
      summaryLabel: audioFileName
        ? `${audioFileName} (${formatMMSS(prevDurationSec)})`
        : formatMMSS(prevDurationSec),
    });

    setAudioFile(file);
    setAudioObjectUrl(objectUrl);
    setAudioFileName(file.name);
    setProjectAudioStatus('found');
    if (cleanDuration > 0) {
      setTotalAudioDuration(cleanDuration);
    }

    let savedToDisk = false;
    const activeSlug = projectSlug.trim();
    if (activeSlug) {
      try {
        await saveProjectAudio(activeSlug, file);
        savedToDisk = true;
      } catch {
        // Non-fatal: browser preview & resync still work even if server disk save fails
      }
    }

    logAction('Ses Değiştir', `Yeni ses bağlandı: ${file.name} (${formatMMSS(cleanDuration)})`, {
      projectSlug: activeSlug || undefined,
      sceneCount: scenes.length,
    });

    return {
      fileName: file.name,
      durationSec: cleanDuration,
      prevDurationSec,
      savedToDisk,
    };
  };

  /**
   * v4.7.0 Mode A (0 Deepgram, 0 LLM — Instant):
   * Proportionally rescales timeline scenes, chapters, subtitles, and SFX to the new audio duration
   * and saves updated timeline.json to disk.
   */
  const handleProportionalResyncAudio = async (
    prevDurationSec: number,
    newDurationSec: number
  ): Promise<ResyncTimelineResult> => {
    const baseScenes = audioReplaceUndo?.scenes?.length ? audioReplaceUndo.scenes : scenes;
    const baseChapters = audioReplaceUndo ? audioReplaceUndo.chapterTitles : chapterTitles;
    const baseSubtitles = audioReplaceUndo
      ? audioReplaceUndo.selectiveSubtitles
      : selectiveSubtitles;
    const baseSfx = audioReplaceUndo ? audioReplaceUndo.sfxTrack : sfxTrack;
    const basePrevDur =
      audioReplaceUndo && audioReplaceUndo.totalAudioDuration > 0
        ? audioReplaceUndo.totalAudioDuration
        : prevDurationSec;

    const result = rescaleTimelineProportionally({
      scenes: baseScenes,
      prevDurationSec: basePrevDur,
      newDurationSec,
      zoomSpeedPerSec,
      transitionDurationSec: studioFlow.transitionDurationSec,
      chapterTitles: baseChapters,
      selectiveSubtitles: baseSubtitles,
      sfxTrack: baseSfx,
    });

    setScenes(result.scenes);
    setChapterTitles(result.chapterTitles);
    setSelectiveSubtitles(result.selectiveSubtitles);
    setSfxTrack(result.sfxTrack);
    if (result.newTotalDurationSec > 0) {
      setTotalAudioDuration(result.newTotalDurationSec);
    }

    const activeSlug = projectSlug.trim();
    if (activeSlug && result.scenes.length > 0) {
      try {
        const timelinePayload = buildTimelineJson(
          audioFileName || audioFile?.name || 'anlatim.mp3',
          result.newTotalDurationSec,
          zoomSpeedPerSec,
          result.scenes,
          burnSubtitles && transcriptSegments.length > 0,
          subtitleStyle,
          burnChapterTitles && result.chapterTitles.length > 0,
          result.chapterTitles,
          chapterTitleStyle,
          result.sfxTrack,
          studioFlow,
          kineticSubtitleMode,
          kineticSubtitleMode !== 'off',
          undefined,
          undefined,
          true,
          'subtle',
          true,
          true,
          motionThemeId,
          visualMoodPreset,
          culturalMotif,
          subtitleSyncOffsetSec
        );
        await saveProjectTimeline(activeSlug, {
          timeline: timelinePayload,
          ...(transcriptSegments.length > 0
            ? {
                transcriptJson: { segments: transcriptSegments },
                subtitlesSrt: segmentsToSrt(transcriptSegments),
              }
            : {}),
        });
      } catch {
        // Non-fatal disk sync warning; UI state is already updated
      }
    }

    logAction('Ses Senkron', result.summaryTr, {
      projectSlug: activeSlug || undefined,
      sceneCount: result.scenes.length,
    });

    return result;
  };

  /**
   * v4.7.0 Mode B (0 LLM Quota — Deepgram Nova-3 + Monotonic Fuzzy Anchor Alignment):
   * Transcribes the newly selected audio with Deepgram, locks matching scenes as anchors,
   * interpolates changed scenes smoothly, preserves 100% of media, and writes
   * transcript.json + subtitles.srt + timeline.json to disk.
   */
  const handleSmartResyncAudioWithDeepgram = async (
    prevDurationSec: number,
    newDurationSec: number,
    callbacks?: {
      signal?: AbortSignal;
      onProgress?: (p: TranscribeProgress) => void;
      onRetryWait?: (notice: RetryNotice | null) => void;
    }
  ): Promise<ResyncTimelineResult> => {
    if (!audioFile) {
      throw new Error(
        'Akıllı Deepgram senkronizasyonu için yeni ses dosyası bellekte hazır değil. Lütfen "🎵 Sesi Değiştir" ile dosyayı tekrar seçin.'
      );
    }

    const freshTranscript = await transcribeAudioInChunks(audioFile, settings, {
      signal: callbacks?.signal,
      onProgress: callbacks?.onProgress,
      onRetryWait: callbacks?.onRetryWait,
    });

    const baseScenes = audioReplaceUndo?.scenes?.length ? audioReplaceUndo.scenes : scenes;
    const baseChapters = audioReplaceUndo ? audioReplaceUndo.chapterTitles : chapterTitles;
    const baseSubtitles = audioReplaceUndo
      ? audioReplaceUndo.selectiveSubtitles
      : selectiveSubtitles;
    const baseSfx = audioReplaceUndo ? audioReplaceUndo.sfxTrack : sfxTrack;
    const basePrevDur =
      audioReplaceUndo && audioReplaceUndo.totalAudioDuration > 0
        ? audioReplaceUndo.totalAudioDuration
        : prevDurationSec;

    const result = resyncTimelineToTranscript({
      scenes: baseScenes,
      newTranscriptSegments: freshTranscript,
      newDurationSec,
      prevDurationSec: basePrevDur,
      zoomSpeedPerSec,
      transitionDurationSec: studioFlow.transitionDurationSec,
      chapterTitles: baseChapters,
      selectiveSubtitles: baseSubtitles,
      sfxTrack: baseSfx,
    });

    setTranscriptSegments(freshTranscript);
    setScenes(result.scenes);
    setChapterTitles(result.chapterTitles);
    setSelectiveSubtitles(result.selectiveSubtitles);
    setSfxTrack(result.sfxTrack);
    if (result.newTotalDurationSec > 0) {
      setTotalAudioDuration(result.newTotalDurationSec);
    }

    const activeSlug = projectSlug.trim();
    if (activeSlug && result.scenes.length > 0) {
      const timelinePayload = buildTimelineJson(
        audioFileName || audioFile.name || 'anlatim.mp3',
        result.newTotalDurationSec,
        zoomSpeedPerSec,
        result.scenes,
        burnSubtitles && freshTranscript.length > 0,
        subtitleStyle,
        burnChapterTitles && result.chapterTitles.length > 0,
        result.chapterTitles,
        chapterTitleStyle,
        result.sfxTrack,
        studioFlow,
        kineticSubtitleMode,
        kineticSubtitleMode !== 'off',
        undefined,
        undefined,
        true,
        'subtle',
        true,
        true,
        motionThemeId,
        visualMoodPreset,
        culturalMotif,
        subtitleSyncOffsetSec
      );
      await saveProjectTimeline(activeSlug, {
        timeline: timelinePayload,
        transcriptJson: { segments: freshTranscript },
        subtitlesSrt: segmentsToSrt(freshTranscript),
      });
    }

    logAction('Akıllı Ses Senkron', result.summaryTr, {
      projectSlug: activeSlug || undefined,
      sceneCount: result.scenes.length,
    });

    return result;
  };

  const handleUndoAudioReplace = async (): Promise<void> => {
    if (!audioReplaceUndo) return;
    const snap = audioReplaceUndo;
    if (audioObjectUrl && audioObjectUrl !== snap.audioObjectUrl) {
      revokeBlobUrlIfNeeded(audioObjectUrl);
    }
    setAudioFile(snap.audioFile);
    setAudioObjectUrl(snap.audioObjectUrl);
    setAudioFileName(snap.audioFileName);
    setProjectAudioStatus(snap.projectAudioStatus);
    setTotalAudioDuration(snap.totalAudioDuration);
    setScenes(snap.scenes);
    setTranscriptSegments(snap.transcriptSegments);
    setSelectiveSubtitles(snap.selectiveSubtitles);
    setChapterTitles(snap.chapterTitles);
    setSfxTrack(snap.sfxTrack);
    setAudioReplaceUndo(null);

    const activeSlug = projectSlug.trim();
    if (activeSlug && snap.scenes.length > 0) {
      try {
        if (snap.audioFile) {
          await saveProjectAudio(activeSlug, snap.audioFile);
        }
        const timelinePayload = buildTimelineJson(
          snap.audioFileName || 'anlatim.mp3',
          snap.totalAudioDuration,
          zoomSpeedPerSec,
          snap.scenes,
          burnSubtitles && snap.transcriptSegments.length > 0,
          subtitleStyle,
          burnChapterTitles && snap.chapterTitles.length > 0,
          snap.chapterTitles,
          chapterTitleStyle,
          snap.sfxTrack,
          studioFlow,
          kineticSubtitleMode,
          kineticSubtitleMode !== 'off',
          undefined,
          undefined,
          true,
          'subtle',
          true,
          true,
          motionThemeId,
          visualMoodPreset,
          culturalMotif,
          subtitleSyncOffsetSec
        );
        await saveProjectTimeline(activeSlug, {
          timeline: timelinePayload,
          ...(snap.transcriptSegments.length > 0
            ? {
                transcriptJson: { segments: snap.transcriptSegments },
                subtitlesSrt: segmentsToSrt(snap.transcriptSegments),
              }
            : {}),
        });
      } catch {
        // Non-fatal disk sync error on undo
      }
    }
  };

  const handleShiftTimelineFrom = (
    fromSec: number,
    deltaSec: number
  ): ShiftTimelineFromSecResult => {
    const sign = deltaSec >= 0 ? '+' : '';
    const summaryLabel = `${formatMMSS(fromSec)} sonrası ${sign}${deltaSec.toFixed(2)} sn`;
    setLastTimeShiftUndo({
      scenes: scenes.map((sc) => ({ ...sc })),
      transcriptSegments: transcriptSegments.map((t) => ({ ...t })),
      selectiveSubtitles: selectiveSubtitles.map((d) => ({ ...d })),
      chapterTitles: chapterTitles.map((c) => ({ ...c })),
      sfxTrack: sfxTrack.map((s) => ({ ...s })),
      totalAudioDuration,
      summaryLabel,
    });

    const result = shiftTimelineFromSec({
      scenes,
      transcript: transcriptSegments,
      dialogueSubtitles: selectiveSubtitles,
      chapterTitles,
      sfxTrack,
      fromSec,
      deltaSec,
      zoomSpeedPerSec,
      transitionDurationSec: studioFlow.transitionDurationSec,
    });

    setScenes(result.scenes);
    setTranscriptSegments(result.transcript);
    setSelectiveSubtitles(result.dialogueSubtitles);
    setChapterTitles(result.chapterTitles);
    setSfxTrack(result.sfxTrack);
    if (result.newTotalDurationSec > 0) {
      setTotalAudioDuration(result.newTotalDurationSec);
    }
    return result;
  };

  const handleUndoLastTimelineShift = () => {
    if (!lastTimeShiftUndo) return;
    setScenes(lastTimeShiftUndo.scenes);
    setTranscriptSegments(lastTimeShiftUndo.transcriptSegments);
    setSelectiveSubtitles(lastTimeShiftUndo.selectiveSubtitles);
    setChapterTitles(lastTimeShiftUndo.chapterTitles);
    setSfxTrack(lastTimeShiftUndo.sfxTrack);
    setTotalAudioDuration(lastTimeShiftUndo.totalAudioDuration);
    setLastTimeShiftUndo(null);
  };

  const handlePerformReset = () => {
    logAction('Sıfırlama', 'Tüm oturum verileri temizlendi (Her Şeyi Temizle)', {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });
    abortControllerRef.current?.abort();
    clearTranscriptionCache();
    handleClearAudio();
    handleClearImages();
    handleClearSrt();
    handleClearTimingPlan();
    setTotalAudioDuration(0);
    setTranscriptSegments([]);
    setKineticHighlightSelection({});
    setSelectiveSubtitles([]);
    setSelectiveSrtFileName('');
    setChapterTitles([]);
    setChapterTitlesFileName('');
    setScenes([]);
    setSfxTrack([]);
    setLastTimeShiftUndo(null);
    setAudioReplaceUndo(null);
    setTranscribeAudioHandoff(null);
    setProjectSlug('');
    autoInitSlugAttemptedRef.current = false;
    setAlignmentModelUsed('');
    setErrorMessage(null);
    setRealignError(null);
    setActiveStep(1);
    setResetConfirmOpen(false);
    setResetNonce((n) => n + 1);
    // Clear active project sessions (Editor + Pre-Production Studio);
    // ALWAYS keep PREFS_STORAGE_KEY (zoom speed, subtitle & chapter title styles/colors/fades, plan & API settings) intact!
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(PREPROD_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const buildCurrentSessionSnapshot = (): PersistedSession => ({
    projectSlug,
    audioFileName,
    totalAudioDuration,
    zoomSpeedPerSec,
    burnSubtitles,
    kineticSubtitleMode,
    kineticHighlightSelection,
    subtitleSyncOffsetSec,
    subtitleSourceMode,
    subtitleStyle,
    selectiveSubtitles,
    selectiveSrtFileName,
    burnChapterTitles,
    chapterTitleStyle,
    chapterTitles,
    chapterTitlesFileName,
    alignmentModelUsed,
    transcriptSegments,
    scenes,
    sfxTrack,
    youtubeCtaPlacements,
    settings,
  });

  const persistCurrentProjectBeforeSwitch = () => {
    const activeSlug = projectSlug.trim();
    if (!activeSlug) return;
    let preprodRaw: string | null = null;
    try {
      preprodRaw = window.localStorage.getItem(PREPROD_STORAGE_KEY);
    } catch {
      preprodRaw = null;
    }
    saveProjectLocalSnapshot(activeSlug, buildCurrentSessionSnapshot(), preprodRaw);
  };

  const handleSwitchProject = async (rawTargetSlug: string) => {
    const targetSlug = rawTargetSlug.trim();
    if (!targetSlug || targetSlug === projectSlug.trim()) return;

    const reqId = ++switchRequestIdRef.current;
    setIsSwitchingProject(true);

    // 1) Snapshot current project locally BEFORE switching so zero work is ever lost
    persistCurrentProjectBeforeSwitch();

    // 2) Cancel only active editor preview/processing requests (NEVER cancel background globalRenderJob!)
    abortControllerRef.current?.abort();

    try {
      const snap = loadProjectLocalSnapshot(targetSlug);
      const diskRes = await loadProjectTimeline(targetSlug);
      if (switchRequestIdRef.current !== reqId) return;

      // 3) Revoke temporary blob URLs from previous project
      clearTranscriptionCache();
      revokeBlobUrlIfNeeded(audioObjectUrl);
      for (const img of images) {
        if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
      }

      const tl =
        diskRes.timeline && typeof diskRes.timeline === 'object' && !Array.isArray(diskRes.timeline)
          ? (diskRes.timeline as Record<string, unknown>)
          : null;

      // 4) Hydrate scenes from authoritative disk timeline + syncedScenes preview metadata
      const fallbackScenes = Array.isArray(snap.session?.scenes) ? snap.session.scenes : [];
      const hydratedScenes = hydrateTimelineScenesFromDisk(
        tl,
        Array.isArray(diskRes.syncedScenes) ? diskRes.syncedScenes : [],
        fallbackScenes,
        zoomSpeedPerSec
      );

      // 5) Hydrate SFX, chapter titles, selective subtitles, transcript & kinetic highlights
      const rawTlSfx = Array.isArray(tl?.sfxTrack) ? tl.sfxTrack : [];
      const hydratedSfx: SfxEvent[] =
        rawTlSfx.length > 0
          ? rawTlSfx
              .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
              .map((e, idx) => ({
                id: String(e.id || `sfx-${idx + 1}`),
                atSec: Number.isFinite(Number(e.atSec)) ? Math.max(0, Number(e.atSec)) : 0,
                file: String(e.file || ''),
                volumeDb: Number.isFinite(Number(e.volumeDb)) ? Number(e.volumeDb) : -20,
                ...(typeof e.label === 'string' && e.label.trim() ? { label: e.label.trim() } : {}),
              }))
              .filter((e) => Boolean(e.file))
          : Array.isArray(snap.session?.sfxTrack)
            ? snap.session.sfxTrack
            : [];

      const rawTlChapters = Array.isArray(tl?.chapterTitles) ? tl.chapterTitles : [];
      const hydratedChapters: ChapterTitleEntry[] =
        rawTlChapters.length > 0
          ? rawTlChapters
              .filter((ch): ch is Record<string, unknown> => Boolean(ch && typeof ch === 'object'))
              .map((ch, idx) => ({
                id: String(ch.id || `ch-${idx + 1}`),
                startSec: Number.isFinite(Number(ch.startSec)) ? Math.max(0, Number(ch.startSec)) : 0,
                durationSec:
                  Number.isFinite(Number(ch.durationSec)) && Number(ch.durationSec) > 0
                    ? Number(ch.durationSec)
                    : chapterTitleStyle.defaultDurationSec || 7,
                title: String(ch.title || '').trim(),
                ...(typeof ch.eyebrow === 'string' && ch.eyebrow.trim()
                  ? { eyebrow: ch.eyebrow.trim() }
                  : {}),
              }))
              .filter((ch) => ch.title.length > 0)
          : Array.isArray(snap.session?.chapterTitles)
            ? snap.session.chapterTitles
            : [];

      // v5.2.19: Strict project isolation — ALWAYS hydrate subtitle, transcript, kinetic mode & highlight
      // selection cleanly from the target project's own disk files (zero localStorage cross-project leakage).
      const hydratedSelective: DialogueSubtitleEntry[] =
        Array.isArray(diskRes.selectiveSubtitles) && diskRes.selectiveSubtitles.length > 0
          ? diskRes.selectiveSubtitles
          : Array.isArray(diskRes.dialogueSubtitles) && diskRes.dialogueSubtitles.length > 0
            ? diskRes.dialogueSubtitles
            : Array.isArray(tl?.selectiveSubtitles) && tl.selectiveSubtitles.length > 0
              ? (tl.selectiveSubtitles as DialogueSubtitleEntry[])
              : [];

      const hydratedTranscript: TranscriptSegment[] =
        Array.isArray(diskRes.transcriptSegments) && diskRes.transcriptSegments.length > 0
          ? diskRes.transcriptSegments
          : Array.isArray(tl?.transcriptSegments) && tl.transcriptSegments.length > 0
            ? (tl.transcriptSegments as TranscriptSegment[])
            : [];

      const hydratedKineticSelection: KineticHighlightSelectionMap =
        diskRes.kineticHighlightSelection &&
        typeof diskRes.kineticHighlightSelection === 'object' &&
        !Array.isArray(diskRes.kineticHighlightSelection)
          ? { ...diskRes.kineticHighlightSelection }
          : tl?.kineticHighlightSelection &&
              typeof tl.kineticHighlightSelection === 'object' &&
              !Array.isArray(tl.kineticHighlightSelection)
            ? { ...(tl.kineticHighlightSelection as KineticHighlightSelectionMap) }
            : {};

      const hydratedKineticMode: KineticSubtitleMode =
        diskRes.kineticSubtitleMode === 'off' ||
        diskRes.kineticSubtitleMode === 'highlights' ||
        diskRes.kineticSubtitleMode === 'all'
          ? diskRes.kineticSubtitleMode
          : tl?.kineticSubtitleMode === 'off' ||
              tl?.kineticSubtitleMode === 'highlights' ||
              tl?.kineticSubtitleMode === 'all'
            ? (tl.kineticSubtitleMode as KineticSubtitleMode)
            : studioDefaults.kineticSubtitleMode;

      const detectedAudio =
        diskRes.detectedAudioFile ||
        (typeof tl?.audioFile === 'string' ? tl.audioFile.trim() : '') ||
        snap.session?.audioFileName ||
        '';
      const nextAudioUrl = diskRes.detectedAudioFile
        ? diskRes.audioStreamUrl || buildProjectAudioUrl(targetSlug, Date.now())
        : null;

      const declaredTotalDur = Number(tl?.totalAudioDuration);
      const maxSceneEnd = hydratedScenes.reduce((m, sc) => Math.max(m, sc.endSec), 0);
      const snapDur = Number(snap.session?.totalAudioDuration);
      const nextTotalDuration =
        Number.isFinite(declaredTotalDur) && declaredTotalDur > 0
          ? Number(declaredTotalDur.toFixed(2))
          : maxSceneEnd > 0
            ? Number(maxSceneEnd.toFixed(2))
            : Number.isFinite(snapDur) && snapDur > 0
              ? Number(snapDur.toFixed(2))
              : 0;

      // 6) Restore target project's pre-production snapshot into PREPROD_STORAGE_KEY before remounting StandaloneTranscriber
      try {
        if (snap.preprodRaw) {
          window.localStorage.setItem(PREPROD_STORAGE_KEY, snap.preprodRaw);
        } else {
          window.localStorage.removeItem(PREPROD_STORAGE_KEY);
        }
      } catch {
        // ignore
      }

      // 7) Commit target project state atomically (PREFS_STORAGE_KEY stays shared across all projects!)
      const diskHasAudio = Boolean(diskRes.hasServerAudio || diskRes.detectedAudioFile);
      const nextThemeId: MotionThemeId = isValidMotionThemeId(diskRes.motionThemeId)
        ? diskRes.motionThemeId
        : isValidMotionThemeId(tl?.motionThemeId)
          ? (tl?.motionThemeId as MotionThemeId)
          : isValidMotionThemeId(snap.session?.motionThemeId)
            ? snap.session.motionThemeId
            : suggestMotionThemeForProject(targetSlug, detectedAudio);
      const nextVisualMoodPreset: VisualMoodPreset =
        normalizeVisualMoodPresetOrUndefined(diskRes.visualMoodPreset) ??
        normalizeVisualMoodPresetOrUndefined(tl?.visualMoodPreset) ??
        normalizeVisualMoodPresetOrUndefined(snap.session?.visualMoodPreset) ??
        DEFAULT_VISUAL_MOOD_PRESET;
      const nextCulturalMotif: CulturalMotifId =
        normalizeCulturalMotifOrUndefined(diskRes.culturalMotif) ??
        normalizeCulturalMotifOrUndefined(tl?.culturalMotif) ??
        normalizeCulturalMotifOrUndefined(snap.session?.culturalMotif) ??
        DEFAULT_CULTURAL_MOTIF_ID;
      setAudioFile(null);
      setAudioObjectUrl(nextAudioUrl);
      setAudioFileName(detectedAudio);
      setHasServerAudio(diskHasAudio);
      setProjectAudioStatus(diskHasAudio ? 'found' : 'missing');
      setMotionThemeId(nextThemeId);
      setVisualMoodPreset(nextVisualMoodPreset);
      setCulturalMotif(nextCulturalMotif);
      setTotalAudioDuration(nextTotalDuration);
      setImages([]);
      setSrtFileName('');
      setSrtSegments([]);
      setTimingPlanFileName('');
      setTimingPlanEntries([]);
      setTranscriptSegments(hydratedTranscript);
      setKineticSubtitleMode(hydratedKineticMode);
      setKineticHighlightSelection(hydratedKineticSelection);
      setSelectiveSubtitles(hydratedSelective);
      setSelectiveSrtFileName(diskRes.hasDiskSubtitlesSrt ? 'subtitles.srt' : '');
      if (hydratedSelective.length > 0) {
        setSubtitleSourceMode('selective');
        setBurnSubtitles(true);
      } else {
        setSubtitleSourceMode('selective');
        setBurnSubtitles(Boolean(diskRes.burnSubtitles ?? tl?.burnSubtitles ?? false));
      }
      diskSubtitlesHydratedSlugRef.current = targetSlug;
      const nextSubtitleSyncOffsetSec =
        typeof diskRes.subtitleSyncOffsetSec === 'number' &&
        Number.isFinite(diskRes.subtitleSyncOffsetSec)
          ? clampSubtitleSyncOffsetSec(diskRes.subtitleSyncOffsetSec)
          : typeof tl?.subtitleSyncOffsetSec === 'number' &&
              Number.isFinite(tl.subtitleSyncOffsetSec)
            ? clampSubtitleSyncOffsetSec(tl.subtitleSyncOffsetSec)
            : typeof snap.session?.subtitleSyncOffsetSec === 'number' &&
                Number.isFinite(snap.session.subtitleSyncOffsetSec)
              ? clampSubtitleSyncOffsetSec(snap.session.subtitleSyncOffsetSec)
              : clampSubtitleSyncOffsetSec(studioDefaults.subtitleSyncOffsetSec);
      setSubtitleSyncOffsetSec(nextSubtitleSyncOffsetSec);
      const hydratedYoutubeCtas = normalizeYoutubeCtaPlacements(
        Array.isArray(tl?.youtubeCtaPlacements) && tl.youtubeCtaPlacements.length > 0
          ? tl.youtubeCtaPlacements
          : snap.session?.youtubeCtaPlacements
      );
      isApplyingHistoryRef.current = true;
      setTimelineHistory(
        resetTimelineHistory({
          scenes: hydratedScenes,
          chapterTitles: hydratedChapters,
          selectiveSubtitles: hydratedSelective,
          youtubeCtaPlacements: hydratedYoutubeCtas,
        })
      );
      setChapterTitles(hydratedChapters);
      setChapterTitlesFileName(snap.session?.chapterTitlesFileName || '');
      setAlignmentModelUsed(snap.session?.alignmentModelUsed || '');
      setScenes(hydratedScenes);
      setSfxTrack(hydratedSfx);
      setYoutubeCtaPlacements(hydratedYoutubeCtas);
      setLastTimeShiftUndo(null);
      setAudioReplaceUndo(null);
      setTranscribeAudioHandoff(null);
      setIsProcessing(false);
      setProgress(null);
      setRetryNotice(null);
      setErrorMessage(null);
      setRealignError(null);
      setYoutubePackagerOpen(false);
      setFinalAiBundleOpen(false);
      autoInitSlugAttemptedRef.current = false;
      setProjectSlug(targetSlug);
      setExternalMediaCacheBust(Date.now());
      setProjectSwitchNonce((n) => n + 1);
      setProjectsRefreshNonce((n) => n + 1);
      setActiveView('editor');
      setActiveStep(hydratedScenes.length > 0 ? 2 : 1);

      logAction('Proje', `Projeye geçildi: ${targetSlug}`, {
        projectSlug: targetSlug,
        sceneCount: hydratedScenes.length,
      });
    } catch (err) {
      if (switchRequestIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : 'Proje yüklenirken hata oluştu.';
      notifyError('Proje geçişi başarısız', msg);
      logError('Proje', `Proje geçişi başarısız (${targetSlug}): ${msg}`, err);
    } finally {
      if (switchRequestIdRef.current === reqId) {
        setIsSwitchingProject(false);
      }
    }
  };

  const handleStartNewProject = async (projectTitle: string) => {
    const trimmedTitle = (projectTitle || '').trim();
    if (!trimmedTitle) {
      return;
    }

    const reqId = ++switchRequestIdRef.current;
    setIsSwitchingProject(true);

    // 1) Snapshot current project locally BEFORE starting a new one (NEVER delete or modify old project on disk!)
    persistCurrentProjectBeforeSwitch();

    // 2) Cancel only active editor preview/processing requests (NEVER touch background globalRenderJob!)
    abortControllerRef.current?.abort();

    try {
      const initRes = await initProjectFolder(trimmedTitle);
      if (switchRequestIdRef.current !== reqId) return;
      const initializedSlug = initRes.projectSlug;

      clearTranscriptionCache();
      revokeBlobUrlIfNeeded(audioObjectUrl);
      for (const img of images) {
        if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
      }

      try {
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.removeItem(PREPROD_STORAGE_KEY);
      } catch {
        // ignore
      }

      setAudioFile(null);
      setAudioObjectUrl(null);
      setAudioFileName('');
      setHasServerAudio(false);
      setProjectAudioStatus('idle');
      setMotionThemeId(suggestMotionThemeForProject(trimmedTitle || initializedSlug));
      setTotalAudioDuration(0);
      setImages([]);
      setSrtFileName('');
      setSrtSegments([]);
      setTimingPlanFileName('');
      setTimingPlanEntries([]);
      setTranscriptSegments([]);
      setKineticSubtitleMode(studioDefaults.kineticSubtitleMode);
      setKineticHighlightSelection({});
      setSelectiveSubtitles([]);
      setSelectiveSrtFileName('');
      setBurnSubtitles(false);
      setSubtitleSourceMode('selective');
      diskSubtitlesHydratedSlugRef.current = initializedSlug;
      setChapterTitles([]);
      setChapterTitlesFileName('');
      setAlignmentModelUsed('');
      isApplyingHistoryRef.current = true;
      setTimelineHistory(
        resetTimelineHistory({
          scenes: [],
          chapterTitles: [],
          selectiveSubtitles: [],
          youtubeCtaPlacements: [],
        })
      );
      setScenes([]);
      setSfxTrack([]);
      setYoutubeCtaPlacements([]);
      setLastTimeShiftUndo(null);
      setAudioReplaceUndo(null);
      setTranscribeAudioHandoff(null);
      setIsProcessing(false);
      setProgress(null);
      setRetryNotice(null);
      setErrorMessage(null);
      setRealignError(null);
      setYoutubePackagerOpen(false);
      setFinalAiBundleOpen(false);
      autoInitSlugAttemptedRef.current = false;
      setProjectSlug(initializedSlug);
      setExternalMediaCacheBust(Date.now());
      setProjectSwitchNonce((n) => n + 1);
      setProjectsRefreshNonce((n) => n + 1);
      setActiveView('editor');
      setActiveStep(1);

      logAction('Proje', `Yeni proje başlatıldı: ${initializedSlug}`, {
        projectSlug: initializedSlug,
        sceneCount: 0,
      });
      notifySuccess(
        'Yeni proje oluşturuldu',
        `projects/${initializedSlug}/ klasörü hazır. Önceki projeleriniz güvenle korundu.`
      );
    } catch (err) {
      if (switchRequestIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : 'Yeni proje başlatılamadı.';
      notifyError('Yeni proje başlatılamadı', msg);
      logError('Proje', `Yeni proje başlatılamadı: ${msg}`, err);
    } finally {
      if (switchRequestIdRef.current === reqId) {
        setIsSwitchingProject(false);
      }
    }
  };

  // v4.3-G: in-flight + 10s throttle for background polls, while `force: true` ALWAYS runs a fresh no-store query
  // (waiting for any previous in-flight poll to settle rather than silently dropping the post-classification rescan).
  const pendingIntakeInFlightPromiseRef = useRef<Promise<PendingMediaIntakeResponse | null> | null>(null);
  const pendingIntakeLastAtRef = useRef(0);
  const intakeNoticeTimerRef = useRef<number | null>(null);

  const scheduleClearIntakeSuccessNotice = useCallback(() => {
    if (intakeNoticeTimerRef.current !== null) {
      window.clearTimeout(intakeNoticeTimerRef.current);
      intakeNoticeTimerRef.current = null;
    }
    intakeNoticeTimerRef.current = window.setTimeout(() => {
      intakeNoticeTimerRef.current = null;
      setIntakeBannerNotice((prev) => (prev?.kind === 'success' ? null : prev));
    }, 6500);
  }, []);

  useEffect(() => {
    return () => {
      if (intakeNoticeTimerRef.current !== null) {
        window.clearTimeout(intakeNoticeTimerRef.current);
        intakeNoticeTimerRef.current = null;
      }
    };
  }, []);

  const refreshPendingMediaIntake = useCallback(
    async (opts?: { force?: boolean }): Promise<PendingMediaIntakeResponse | null> => {
      if (pendingIntakeInFlightPromiseRef.current) {
        if (!opts?.force) {
          return pendingIntakeInFlightPromiseRef.current;
        }
        await pendingIntakeInFlightPromiseRef.current.catch(() => null);
      }

      const now = Date.now();
      if (!opts?.force && now - pendingIntakeLastAtRef.current < 10_000) {
        return null;
      }
      pendingIntakeLastAtRef.current = now;

      const reqPromise = (async (): Promise<PendingMediaIntakeResponse | null> => {
        try {
          const status = await fetchPendingMediaIntake();
          setPendingMediaIntake(status);
          if (status.pendingCount === 0) {
            setDismissedPendingIntakeSig('');
            try {
              window.localStorage.removeItem(DISMISSED_PENDING_INTAKE_SIG_KEY);
            } catch {
              // ignore
            }
          }
          return status;
        } catch {
          // ignore background poll errors when server is offline
          return null;
        } finally {
          pendingIntakeInFlightPromiseRef.current = null;
        }
      })();

      pendingIntakeInFlightPromiseRef.current = reqPromise;
      return reqPromise;
    },
    []
  );

  const currentPendingIntakeSig = buildPendingIntakeSignature(pendingMediaIntake);
  const isIntakeBannerDismissed =
    Boolean(currentPendingIntakeSig) && dismissedPendingIntakeSig === currentPendingIntakeSig;

  const handleDismissPendingIntakeBanner = useCallback(() => {
    setIntakeBannerNotice(null);
    const sig = buildPendingIntakeSignature(pendingMediaIntake);
    if (!sig) return;
    setDismissedPendingIntakeSig(sig);
    try {
      window.localStorage.setItem(DISMISSED_PENDING_INTAKE_SIG_KEY, sig);
    } catch {
      // ignore storage errors
    }
  }, [pendingMediaIntake]);

  useEffect(() => {
    if (!serverOnline) return;
    void refreshPendingMediaIntake();
  }, [serverOnline, refreshPendingMediaIntake]);

  const handleRunAutoClassifyMediaIntake = useCallback(async () => {
    if (isClassifyingMediaIntake) return;
    setIsClassifyingMediaIntake(true);
    setIntakeBannerNotice(null);
    logAction('Medya Tasnifi', 'Otonom medya tasnifi başlatıldı (Hydrogen / Colab qwen4)', {
      pendingCount: pendingMediaIntake?.pendingCount ?? 0,
    });
    try {
      const res = await autoClassifyMediaIntake(settings);
      setLastMediaIntakeResult(res);
      // Always force a fresh uncached backend scan after classification finishes
      const freshStatus = await refreshPendingMediaIntake({ force: true });
      const remainingCount =
        freshStatus !== null ? freshStatus.pendingCount : Math.max(0, res.pendingCount ?? 0);

      if (remainingCount === 0) {
        // Ensure banner vanishes immediately even if freshStatus was momentarily unavailable
        if (!freshStatus) {
          setPendingMediaIntake((prev) =>
            prev
              ? {
                  ...prev,
                  pendingCount: 0,
                  aiArchiveCount: 0,
                  manualCount: 0,
                  pendingSignature: '',
                  samples: [],
                }
              : prev
          );
        }
        const totalHandled = res.moved + res.deduplicated + res.manualReviewNeeded;
        if (res.manualReviewNeeded > 0) {
          const summaryParts: string[] = [
            ...(res.moved > 0 ? [`${res.moved} dosya tasnif edildi`] : []),
            ...(res.deduplicated > 0 ? [`${res.deduplicated} duplikat temizlendi`] : []),
            `${res.manualReviewNeeded} dosya _manuel_inceleme/ klasörüne ayrıldı`,
          ];
          const text = summaryParts.join(' · ');
          setIntakeBannerNotice({ kind: 'success', message: `✓ ${text}` });
          scheduleClearIntakeSuccessNotice();
          notifySuccess('Otonom medya tasnifi tamamlandı', text);
        } else if (res.moved > 0 || res.deduplicated > 0) {
          const parts: string[] = [];
          if (res.moved > 0) parts.push(`${res.moved} dosya tasnif edildi`);
          if (res.deduplicated > 0) parts.push(`${res.deduplicated} duplikat temizlendi`);
          const text = parts.join(' · ');
          setIntakeBannerNotice({ kind: 'success', message: `✓ ${text}` });
          scheduleClearIntakeSuccessNotice();
          notifySuccess('Otonom medya tasnifi tamamlandı', `✓ ${text}.`);
        } else if (totalHandled === 0) {
          setIntakeBannerNotice({
            kind: 'success',
            message: '✓ Bekleyen dosya kalmadı.',
          });
          scheduleClearIntakeSuccessNotice();
          notifySuccess('Bekleyen medya yok', 'yeni_kategoriler/ klasöründe tasnif bekleyen dosya bulunmuyor.');
        }
      } else {
        // Some files remain — always show a crisp 1-line reason instead of silently staying on "X dosya var"
        const firstErrorDetail = res.details.find((d) => d.action === 'error' && d.reason)?.reason;
        const reasonText = res.deferredLlmOffline
          ? res.warningMessage ||
            'Hydrogen/Colab şu an meşgul veya kapalı (izinsiz Flash kullanılmadı).'
          : res.warningMessage ||
            firstErrorDetail ||
            'Desteklenmeyen uzantı, hedef çakışması veya geçici LLM hatası.';
        const oneLineSummary =
          res.moved > 0
            ? `${res.moved} taşındı, ${remainingCount} dosya şu sebeple kaldı: ${reasonText}`
            : `${remainingCount} dosya şu sebeple kaldı: ${reasonText}`;
        setIntakeBannerNotice({ kind: 'warning', message: oneLineSummary });
        notifyError(
          res.deferredLlmOffline
            ? 'Tasnif beklemede (Hydrogen/Colab kapalı)'
            : 'Bazı dosyalar tasnif edilemedi',
          oneLineSummary
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Otonom medya tasnifi sırasında beklenmeyen hata oluştu.';
      await refreshPendingMediaIntake({ force: true });
      setIntakeBannerNotice({
        kind: 'warning',
        message: `Tasnif tamamlanamadı: ${msg}`,
      });
      notifyError('Medya tasnifi başarısız', msg);
    } finally {
      setIsClassifyingMediaIntake(false);
    }
  }, [
    isClassifyingMediaIntake,
    pendingMediaIntake?.pendingCount,
    refreshPendingMediaIntake,
    scheduleClearIntakeSuccessNotice,
    settings,
  ]);

  const handlePerformPlanMediaReset = async () => {
    if (isResettingPlanMedia) return;
    setIsResettingPlanMedia(true);
    setPlanMediaResetError(null);
    logAction('Sıfırlama', 'Plan & Proje Medyası sıfırlama başlatıldı', {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });

    try {
      let deletedFilesCount = 0;
      let backedUpAiImages = 0;
      let skippedDuplicateAiImages = 0;
      let intakeAutoClassify: AutoClassifyMediaIntakeResponse | undefined;
      if (projectSlug.trim()) {
        const res = await resetProjectPlanMedia(projectSlug.trim(), {
          backupAiImagesToLibrary: backupAiImagesBeforeReset,
          autoClassify: backupAiImagesBeforeReset,
          settings,
        });
        deletedFilesCount = res.deletedFilesCount || 0;
        backedUpAiImages = res.backedUpAiImages || 0;
        skippedDuplicateAiImages = res.skippedDuplicateAiImages || 0;
        intakeAutoClassify = res.intakeAutoClassify;
      }

      abortControllerRef.current?.abort();
      handleClearImages();
      handleClearTimingPlan();
      setScenes([]);
      setSfxTrack([]);
      setLastTimeShiftUndo(null);
      setAlignmentModelUsed('');
      setErrorMessage(null);
      setRealignError(null);
      if (activeView === 'editor' && activeStep !== 1) {
        setActiveStep(1);
      }
      setPlanResetNonce((n) => n + 1);
      setPlanMediaResetConfirmOpen(false);

      if (intakeAutoClassify) {
        setLastMediaIntakeResult(intakeAutoClassify);
      }
      if (backedUpAiImages > 0) {
        setDismissedPendingIntakeSig('');
        try {
          window.localStorage.removeItem(DISMISSED_PENDING_INTAKE_SIG_KEY);
        } catch {
          // ignore
        }
        void refreshPendingMediaIntake({ force: true });
      }

      if (backedUpAiImages > 0) {
        if (intakeAutoClassify && intakeAutoClassify.moved > 0 && !intakeAutoClassify.deferredLlmOffline) {
          const extraNote =
            intakeAutoClassify.manualReviewNeeded > 0
              ? ` · ${intakeAutoClassify.manualReviewNeeded} dosya _manuel_inceleme/ klasörüne ayrıldı.`
              : '';
          notifySuccess(
            'Plan sıfırlandı ve YZ görselleri tasnif edildi',
            `✅ ${intakeAutoClassify.moved} dosya otomatik tasnif edildi${extraNote}`
          );
        } else if (intakeAutoClassify?.deferredLlmOffline) {
          notifySuccess(
            'Plan sıfırlandı — tasnif beklemede',
            `📦 ${backedUpAiImages} adet YZ görseli _yz_arsiv içine yedeklendi; Hydrogen/Colab açık olmadığından tasnif beklemede — hazır olduğunuzda tek tıkla tasnif edebilirsiniz.`
          );
        } else {
          notifySuccess(
            'Plan sıfırlandı ve YZ görselleri yedeklendi',
            `📦 ${backedUpAiImages} YZ görseli _yz_arsiv içine yedeklendi ve plan sıfırlandı! Hazır olduğunuzda tek tıkla otomatik tasnif edebilirsiniz.`
          );
        }
      } else if (backupAiImagesBeforeReset && skippedDuplicateAiImages > 0) {
        notifySuccess(
          'Plan ve proje medyaları sıfırlandı',
          `Projedeki ${skippedDuplicateAiImages} YZ görseli zaten arşivinizde kayıtlı olduğu için duplikasyon olmadan korundu (${deletedFilesCount} dosya temizlendi).`
        );
      } else {
        notifySuccess(
          'Plan ve proje medyaları sıfırlandı',
          projectSlug.trim()
            ? `Transkript, bölüm başlıkları, ses ve tüm kanal ayarlarınız korundu (${deletedFilesCount} eski proje medya dosyası temizlendi).`
            : 'Sahne planı ve zaman çizelgesi temizlendi; transkript, bölüm başlıkları, ses ve tüm kanal ayarlarınız korundu.'
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Plan ve proje medyaları sıfırlanırken hata oluştu.';
      setPlanMediaResetError(msg);
      notifyError('Sıfırlama başarısız', msg);
    } finally {
      setIsResettingPlanMedia(false);
    }
  };

  const handleUploadCustomSelectiveSrt = async (file: File) => {
    setErrorMessage(null);
    try {
      const raw = await file.text();
      const converted = parseSelectiveSrtToEntries(raw);
      if (converted.length === 0) {
        setErrorMessage(
          'Seçme altyazı (.srt) dosyasından geçerli bir satır okunamadı. Zaman damgalı UTF-8 .srt dosyası seçin.'
        );
        return;
      }
      setSelectiveSubtitles(converted);
      setSelectiveSrtFileName(file.name);
      setSubtitleSourceMode('selective');
      setBurnSubtitles(true);
    } catch {
      setErrorMessage('Seçme altyazı dosyası okunamadı.');
    }
  };

  const handleToggleClassicSubtitles = (enabled: boolean) => {
    setBurnSubtitles(enabled);
  };

  const handleChangeKineticSubtitleMode = (mode: KineticSubtitleMode) => {
    setKineticSubtitleMode(mode);
  };

  const handleClearSelectiveSrt = () => {
    setSelectiveSubtitles([]);
    setSelectiveSrtFileName('');
  };

  const handleChangeSelectiveSubtitles = (next: DialogueSubtitleEntry[]) => {
    setSelectiveSubtitles(next);
    if (next.length > 0) {
      setSelectiveSrtFileName('subtitles.srt');
      setSubtitleSourceMode('selective');
    } else {
      setSelectiveSrtFileName('');
    }
  };

  const handleUploadChapterTitles = async (file: File) => {
    setErrorMessage(null);
    try {
      const raw = await file.text();
      const parsed = parseChapterTitlesFile(raw, chapterTitleStyle.defaultDurationSec);
      if (parsed.length === 0) {
        setErrorMessage(
          'Bölüm başlıkları dosyasından geçerli satır okunamadı. Ön Hazırlık’tan indirilen .TXT veya .ASS dosyasını seçin.'
        );
        return;
      }
      setChapterTitles(parsed);
      setChapterTitlesFileName(file.name);
      setBurnChapterTitles(true);
    } catch {
      setErrorMessage('Bölüm başlıkları dosyası okunamadı.');
    }
  };

  const handleClearChapterTitles = () => {
    setChapterTitles([]);
    setChapterTitlesFileName('');
  };

  const activeSubtitleSegments = useMemo<TranscriptSegment[]>(() => {
    if (subtitleSourceMode === 'selective' && selectiveSubtitles.length > 0) {
      return dialogueEntriesToSegments(selectiveSubtitles, subtitleStyle.includeSourcePrefix);
    }
    if (transcriptSegments.length > 0) {
      return transcriptSegments;
    }
    if (selectiveSubtitles.length > 0) {
      return dialogueEntriesToSegments(selectiveSubtitles, subtitleStyle.includeSourcePrefix);
    }
    return [];
  }, [
    subtitleSourceMode,
    selectiveSubtitles,
    subtitleStyle.includeSourcePrefix,
    transcriptSegments,
  ]);

  const activeSubtitleSourceLabel =
    subtitleSourceMode === 'selective' && selectiveSubtitles.length > 0
      ? 'Seçme'
      : transcriptSegments.length > 0
        ? 'Tam'
        : undefined;

  const canAccessStep2 = scenes.length > 0;
  const canAccessStep3 = scenes.length > 0;
  const hasAnyData = Boolean(
    hasPreprodData ||
      audioFileName ||
      srtFileName ||
      timingPlanFileName ||
      images.length > 0 ||
      scenes.length > 0 ||
      selectiveSubtitles.length > 0 ||
      chapterTitles.length > 0
  );

  // Read Pre-Production Studio snapshot safely so the workflow guide knows what is already prepared
  const preprodSnapshot = useMemo(() => {
    try {
      const raw = window.localStorage.getItem(PREPROD_STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as {
        sourceLabel?: string;
        audioDuration?: number;
        segments?: TranscriptSegment[];
        scenePlan?: GeneratedScenePlanItem[];
        selectiveEntries?: DialogueSubtitleEntry[];
        chapterEntries?: ChapterTitleEntry[];
      };
    } catch {
      return null;
    }
  }, [hasPreprodData, activeView, workflowGuideOpen, resetNonce, planResetNonce]);

  const workflowEvaluation = useMemo(() => {
    const mergedTranscript =
      transcriptSegments.length > 0
        ? transcriptSegments
        : srtSegments.length > 0
          ? srtSegments
          : Array.isArray(preprodSnapshot?.segments)
            ? preprodSnapshot.segments
            : [];
    const mergedChapters =
      chapterTitles.length > 0
        ? chapterTitles
        : Array.isArray(preprodSnapshot?.chapterEntries)
          ? preprodSnapshot.chapterEntries
          : [];
    const mergedSelective =
      selectiveSubtitles.length > 0
        ? selectiveSubtitles
        : Array.isArray(preprodSnapshot?.selectiveEntries)
          ? preprodSnapshot.selectiveEntries
          : [];
    const effectiveAudioName = audioFileName || preprodSnapshot?.sourceLabel || '';
    const effectiveAudioDur =
      totalAudioDuration > 0 ? totalAudioDuration : Number(preprodSnapshot?.audioDuration) || 0;

    return computeWorkflowSteps({
      projectSlug,
      audioFileName: effectiveAudioName,
      totalAudioDuration: effectiveAudioDur,
      transcriptSegments: mergedTranscript,
      chapterTitles: mergedChapters,
      selectiveSubtitles: mergedSelective,
      scenes,
      preprodScenePlanCount: Array.isArray(preprodSnapshot?.scenePlan)
        ? preprodSnapshot.scenePlan.length
        : 0,
      uploadedImageFilenames: images.map((im) => im.filename),
    });
  }, [
    projectSlug,
    audioFileName,
    totalAudioDuration,
    transcriptSegments,
    srtSegments,
    chapterTitles,
    selectiveSubtitles,
    scenes,
    images,
    preprodSnapshot,
  ]);

  // Keep latest scene count & recommended step in refs so state updates never re-trigger wizard auto-open
  const latestWizardMetaRef = useRef({
    sceneCount: scenes.length,
    recommendedStepId: workflowEvaluation.recommendedStepId,
  });
  latestWizardMetaRef.current = {
    sceneCount: scenes.length,
    recommendedStepId: workflowEvaluation.recommendedStepId,
  };

  // Auto-open the smart setup wizard strictly ONCE per session (safe under StrictMode & project hydration)
  useEffect(() => {
    const normalizedSlug = projectSlug.trim();
    const guideKey = normalizedSlug || '__new_project__';

    if (
      autoOpenedGuideRef.current.opened ||
      autoOpenedGuideSessionKeys.has('__session_auto_opened__') ||
      autoOpenedGuideSessionKeys.has(guideKey)
    ) {
      autoOpenedGuideRef.current.projectKey = guideKey;
      autoOpenedGuideSessionKeys.add(guideKey);
      return;
    }

    autoOpenedGuideRef.current = { opened: true, projectKey: guideKey };
    autoOpenedGuideSessionKeys.add('__session_auto_opened__');
    autoOpenedGuideSessionKeys.add(guideKey);

    if (shouldAutoOpenWorkflowGuide(normalizedSlug)) {
      setWorkflowGuideOpen(true);
      logAction('Sihirbaz', 'Üretim Sihirbazı otomatik açıldı', {
        projectSlug: normalizedSlug || undefined,
        sceneCount: latestWizardMetaRef.current.sceneCount,
        recommendedStep: latestWizardMetaRef.current.recommendedStepId,
      });
    }
  }, [projectSlug]);

  const handleOpenWorkflowGuideManual = () => {
    setWorkflowGuideOpen(true);
    logAction('Sihirbaz', 'Üretim Rehberi manuel açıldı', {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
      criticalCount: workflowEvaluation.audit.counts.critical,
      autopilotTaskCount: workflowEvaluation.autopilotTasks.length,
    });
  };

  const handleOpenAutopilot = () => {
    setWorkflowGuideOpen(false);
    if (scenes.length > 0) {
      setActiveView('editor');
      setActiveStep(2);
    }
    setAutopilotOpen(true);
    logAction('Otopilot', 'Otonom Otopilot penceresi açıldı', {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
      autopilotTaskCount: workflowEvaluation.autopilotTasks.length,
    });
  };

  const handleOpenRetouchFromAutopilot = () => {
    setActiveView('editor');
    if (scenes.length > 0) {
      setActiveStep(2);
    }
    setOpenRetouchRequestNonce((n) => n + 1);
  };

  const handleProceedToFinalRenderFromAutopilot = () => {
    setActiveView('editor');
    if (scenes.length > 0) {
      setActiveStep(3);
    }
  };

  const handleWorkflowNavigateStep = (step: WorkflowStepEvaluation) => {
    setWorkflowGuideOpen(false);
    if (step.targetNav.view === 'transcribe') {
      setActiveView('transcribe');
      return;
    }
    setActiveView('editor');
    const desired = step.targetNav.step || 1;
    if (desired === 2 && scenes.length > 0) {
      setActiveStep(2);
    } else if (desired === 3 && scenes.length > 0) {
      setActiveStep(3);
    } else {
      setActiveStep(1);
    }
  };

  const handleWorkflowJumpToScene = (issue: QualityIssue) => {
    setWorkflowGuideOpen(false);
    if (scenes.length === 0) return;
    setActiveView('editor');
    setActiveStep(2);
    setFocusSceneRequest({
      sceneId: issue.sceneId,
      orderNumber: issue.orderNumber,
      nonce: Date.now(),
    });
  };

  const handleUseStandaloneTranscriptInEditor = (
    extractedSegments: TranscriptSegment[],
    sourceSrtName: string,
    sourceAudioFile: File | null,
    durationSec: number,
    generatedPlan?: GeneratedScenePlanItem[],
    planFileName?: string,
    extractedSelective?: DialogueSubtitleEntry[],
    extractedChapters?: ChapterTitleEntry[]
  ) => {
    if (extractedSegments.length > 0) {
      setSrtFileName(sourceSrtName);
      setSrtSegments(extractedSegments);
    }
    if (extractedSelective && extractedSelective.length > 0) {
      setSelectiveSubtitles(extractedSelective);
      setSelectiveSrtFileName('Ön Hazırlık Seçme Altyazı (.srt)');
      setSubtitleSourceMode('selective');
      setBurnSubtitles(true);
    }
    if (extractedChapters && extractedChapters.length > 0) {
      setChapterTitles(extractedChapters);
      setChapterTitlesFileName('Ön Hazırlık Bölüm Başlıkları (.txt)');
      setBurnChapterTitles(true);
    }
    if (generatedPlan && generatedPlan.length > 0) {
      setTimingPlanEntries(generatedPlan);
      setTimingPlanFileName(planFileName || 'sahne_plani_ve_promptlar.txt');
    }
    if (sourceAudioFile) {
      void handleSelectAudio(sourceAudioFile);
    } else if (durationSec > 0) {
      setTotalAudioDuration(Number(durationSec.toFixed(2)));
    }
    setActiveStep(1);
    setActiveView('editor');
  };

  const handleTransferHybridPlanToTimeline = (
    generatedPlan: GeneratedScenePlanItem[],
    extractedSegments: TranscriptSegment[],
    sourceSrtName: string,
    sourceAudioFile: File | null,
    durationSec: number,
    extractedSelective?: DialogueSubtitleEntry[],
    extractedChapters?: ChapterTitleEntry[]
  ) => {
    if (extractedSegments.length > 0) {
      setSrtFileName(sourceSrtName);
      setSrtSegments(extractedSegments);
      setTranscriptSegments(extractedSegments);
    }
    if (extractedSelective && extractedSelective.length > 0) {
      setSelectiveSubtitles(extractedSelective);
      setSelectiveSrtFileName('Ön Hazırlık Seçme Altyazı (.srt)');
      setSubtitleSourceMode('selective');
      setBurnSubtitles(true);
    }
    if (extractedChapters && extractedChapters.length > 0) {
      setChapterTitles(extractedChapters);
      setChapterTitlesFileName('Ön Hazırlık Bölüm Başlıkları (.txt)');
      setBurnChapterTitles(true);
    }

    const planMaxEnd = generatedPlan.reduce((max, sc) => Math.max(max, sc.endSec), 0);
    const effectiveDur = Number(Math.max(2, durationSec || planMaxEnd).toFixed(2));
    if (sourceAudioFile) {
      void handleSelectAudio(sourceAudioFile);
    } else {
      setTotalAudioDuration(effectiveDur);
      if (!audioFileName) {
        const baseAudio = sourceSrtName.replace(/\.[^.]+$/, '') || 'belgesel';
        setAudioFileName(`${baseAudio}.mp3`);
      }
    }

    setTimingPlanEntries(generatedPlan);
    setTimingPlanFileName('hibrit_sahne_plani_v2.txt');

    const hybridScenes = buildHybridTimelineFromScenePlan(
      generatedPlan,
      effectiveDur,
      zoomSpeedPerSec,
      extractedSegments,
      studioFlow.transitionDurationSec
    );
    setScenes(hybridScenes);
    setAlignmentModelUsed('Hibrit Sahne Planı v2');
    logAction('Plan', `Hibrit sahne planı Zaman Çizelgesine aktarıldı (${hybridScenes.length} sahne)`, {
      sceneCount: hybridScenes.length,
    });

    // Automatically initialize local project folder under BelgeselStudyosu_v2/projects/<slug>/
    const defaultSlugName = sanitizeSlugClient(
      sourceAudioFile?.name || sourceSrtName || 'belgesel_projesi'
    );
    const effectiveChaptersForSave =
      extractedChapters && extractedChapters.length > 0 ? extractedChapters : chapterTitles;
    const effectiveAudioForSave =
      sourceAudioFile?.name ||
      audioFileName ||
      `${sourceSrtName.replace(/\.[^.]+$/, '') || 'belgesel'}.mp3`;
    void initProjectFolder(defaultSlugName)
      .then((res) => {
        setProjectSlug(res.projectSlug);
        if (extractedSegments.length > 0 && hybridScenes.length > 0) {
          const timelinePayload = buildTimelineJson(
            effectiveAudioForSave,
            effectiveDur,
            zoomSpeedPerSec,
            hybridScenes,
            burnSubtitles,
            subtitleStyle,
            effectiveChaptersForSave.length > 0,
            effectiveChaptersForSave,
            chapterTitleStyle,
            sfxTrack,
            studioFlow,
            kineticSubtitleMode,
            kineticSubtitleMode !== 'off',
            undefined,
            undefined,
            true,
            'subtle',
            true,
            true,
            motionThemeId,
            visualMoodPreset,
            culturalMotif,
            subtitleSyncOffsetSec,
            'auto',
            youtubeCtaPlacements
          );
          return saveProjectTimeline(res.projectSlug, {
            timeline: timelinePayload,
            transcriptJson: { segments: extractedSegments },
            subtitlesSrt: segmentsToSrt(extractedSegments),
          }).catch(() => undefined);
        }
        return undefined;
      })
      .catch(() => setProjectSlug((prev) => prev || defaultSlugName));

    setActiveView('editor');
    setActiveStep(2);
  };

  // Global Ctrl+K / Cmd+K shortcut for Yönetmen Komut Asistanı
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setDirectorAssistantOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleQaSceneUpdated = useCallback(
    (sceneIndex: number, updatedScene: Record<string, unknown>) => {
      setScenes((prev) =>
        prev.map((sc, idx) => {
          if (idx !== sceneIndex) return sc;
          const next: TimelineScene = { ...sc };
          if (typeof updatedScene.filename === 'string') next.filename = updatedScene.filename;
          if (typeof updatedScene.mediaType === 'string') {
            next.mediaType = updatedScene.mediaType as TimelineScene['mediaType'];
          }
          if (typeof updatedScene.status === 'string') {
            next.status = updatedScene.status as TimelineScene['status'];
          }
          if (Array.isArray(updatedScene.candidatesUsed)) {
            next.candidatesUsed = updatedScene.candidatesUsed as TimelineScene['candidatesUsed'];
          }
          if (Array.isArray(updatedScene.videoClips)) {
            next.videoClips = updatedScene.videoClips as TimelineScene['videoClips'];
          } else if (
            updatedScene.videoClips === undefined &&
            updatedScene.mediaType !== 'stock_video'
          ) {
            delete next.videoClips;
          }
          if (updatedScene.motionSpec && typeof updatedScene.motionSpec === 'object') {
            next.motionSpec = updatedScene.motionSpec as TimelineScene['motionSpec'];
          }
          if (typeof updatedScene.cleanTitle === 'string') {
            next.cleanTitle = updatedScene.cleanTitle;
          }
          if ('muteAutoSfx' in updatedScene) {
            next.muteAutoSfx = updatedScene.muteAutoSfx === true ? true : undefined;
          }
          if ('sfxLocked' in updatedScene) {
            next.sfxLocked = updatedScene.sfxLocked === true;
          }
          if ('customSfx' in updatedScene) {
            next.customSfx =
              updatedScene.customSfx && typeof updatedScene.customSfx === 'object'
                ? (updatedScene.customSfx as TimelineScene['customSfx'])
                : null;
          }
          if ('extraSfx' in updatedScene) {
            next.extraSfx = Array.isArray(updatedScene.extraSfx)
              ? (updatedScene.extraSfx as TimelineScene['extraSfx'])
              : undefined;
          }
          if ('sfxVolumeDb' in updatedScene) {
            next.sfxVolumeDb =
              typeof updatedScene.sfxVolumeDb === 'number' && Number.isFinite(updatedScene.sfxVolumeDb)
                ? updatedScene.sfxVolumeDb
                : null;
          }
          if (typeof updatedScene.atmosphereFxOverride === 'string' && updatedScene.atmosphereFxOverride.trim()) {
            next.atmosphereFxOverride = updatedScene.atmosphereFxOverride
              .trim()
              .toLowerCase() as AtmosphereFxOverride;
          }
          if (Array.isArray(updatedScene.atmosphereFxLayers)) {
            next.atmosphereFxLayers = updatedScene.atmosphereFxLayers
              .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
              .filter((p): p is AtmosphereFxProfile =>
                (ATMOSPHERE_FX_PROFILES as readonly string[]).includes(p)
              )
              .slice(0, 3);
          }
          if (Array.isArray(updatedScene.plannedVisualFx)) {
            next.plannedVisualFx = updatedScene.plannedVisualFx
              .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
              .filter((p): p is AtmosphereFxProfile =>
                (ATMOSPHERE_FX_PROFILES as readonly string[]).includes(p)
              )
              .slice(0, 3);
          }
          if (Array.isArray(updatedScene.plannedSfx)) {
            next.plannedSfx = updatedScene.plannedSfx
              .map((p) => (typeof p === 'string' ? p.trim() : ''))
              .filter(Boolean)
              .slice(0, 4);
          }
          if (typeof updatedScene.lightingMood === 'string' && updatedScene.lightingMood.trim()) {
            next.lightingMood = updatedScene.lightingMood.trim() as TimelineScene['lightingMood'];
          }
          return next;
        })
      );
      setExternalMediaCacheBust(Date.now());
    },
    []
  );

  const handleExecuteDirectorActions = useCallback(
    async (
      actions: DirectorAction[]
    ): Promise<{
      appliedSummaryTr: string;
      undoHandle: DirectorUndoHandle | null;
      autoCloseModal?: boolean;
    }> => {
      const prevDefaultsSnapshot: Partial<StudioDefaults> = {
        chapterPauseSec: studioDefaults.chapterPauseSec ?? 3,
        atmosphereFxMode: studioDefaults.atmosphereFxMode ?? 'subtle',
        brandIntroPlacement: studioDefaults.brandIntroPlacement ?? 'after_hook',
        ambienceAudioEnabled: studioDefaults.ambienceAudioEnabled !== false,
        enableMicroSfx: studioDefaults.enableMicroSfx !== false,
      };
      const prevView = activeView;
      const prevStep = activeStep;
      const prevScriptOpen = scriptArchitectOpen;
      const prevQaOpen = directorQaModalOpen;
      const prevYoutubePackagerOpen = youtubePackagerOpen;
      const prevScenesSnapshot = scenes.map((sc) => ({
        ...sc,
        customSfx: sc.customSfx ? { ...sc.customSfx } : sc.customSfx,
        extraSfx: Array.isArray(sc.extraSfx) ? sc.extraSfx.map((item) => ({ ...item })) : sc.extraSfx,
      }));

      const defaultsPatch: Partial<StudioDefaults> = {};
      const summaries: string[] = [];
      let shouldAutoClose = false;
      const savedSfxDefaultRollbacks: Array<{ path: string; prevDb: number | null }> = [];
      let workingScenes = scenes;
      let scenesMutated = false;

      const needsSceneBatch = actions.some(
        (a) =>
          a.type === 'batch_scene_sfx_db' ||
          a.type === 'batch_scene_sfx_mute' ||
          a.type === 'batch_scene_sfx_remove' ||
          a.type === 'batch_scene_vfx_remove' ||
          a.type === 'clear_all_project_sfx' ||
          a.type === 'clear_all_project_vfx'
      );
      let cachedAutoMatchByKey: Record<string, import('./types/editor').AutoSfxPlanPreviewItem> | null =
        null;
      let cachedMatchedRealEvents: import('./types/editor').RealSfxEvent[] = [];
      if (needsSceneBatch && workingScenes.length > 0) {
        const [autoPlan, sfxLibStatus] = await Promise.all([
          fetchAutoSfxPlanPreview(workingScenes).catch(() => []),
          fetchSfxLibraryStatus().catch(() => null),
        ]);
        cachedAutoMatchByKey = {};
        for (const item of autoPlan) {
          if (item.sceneId) cachedAutoMatchByKey[item.sceneId] = item;
          if (typeof item.orderNumber === 'number') {
            cachedAutoMatchByKey[`order:${item.orderNumber}`] = item;
          }
        }
        if (sfxLibStatus && Array.isArray(sfxLibStatus.categories)) {
          cachedMatchedRealEvents = matchRealSfxForScenes(workingScenes, sfxLibStatus.categories, {
            userDefaults: sfxLibStatus.userDefaults,
            strictPlannedOnly: true,
          });
          // Enrich autoMatchByKey with matched real SFX so batch commands hit realSfxConfig scenes too
          for (const ev of cachedMatchedRealEvents) {
            const sc = workingScenes[ev.sceneIndex];
            if (!sc) continue;
            const rel = ev.relPath || `${ev.categoryId}/${ev.fileName || ''}`;
            const syntheticItem: import('./types/editor').AutoSfxPlanPreviewItem = {
              sceneIndex: ev.sceneIndex,
              sceneId: sc.id,
              orderNumber: sc.orderNumber,
              kind: 'event_sfx',
              concept: ev.categoryId,
              labelTr: ev.categoryLabelTr || ev.categoryId,
              relPath: rel,
              fileName: ev.fileName,
              defaultVolumeDb: ev.volumeDb,
            };
            if (!cachedAutoMatchByKey[sc.id]) cachedAutoMatchByKey[sc.id] = syntheticItem;
            if (!cachedAutoMatchByKey[`order:${sc.orderNumber}`]) {
              cachedAutoMatchByKey[`order:${sc.orderNumber}`] = syntheticItem;
            }
          }
        }
      }

      const normTarget = (raw: string) =>
        String(raw || '')
          .trim()
          .replace(/\\/g, '/')
          .replace(/^\/+/, '')
          .toLowerCase();

      const resolveSceneMatchesTarget = (
        sc: TimelineScene,
        idx: number,
        targetToken: string
      ): boolean => {
        const nt = normTarget(targetToken);
        const tBase = nt.split('/').pop() || nt;
        const tStem = tBase.replace(/\.[^.]+$/, '');
        const candidates: string[] = [];
        if (sc.customSfx?.path) candidates.push(normTarget(sc.customSfx.path));
        const am =
          cachedAutoMatchByKey?.[sc.id] || cachedAutoMatchByKey?.[`order:${sc.orderNumber}`];
        if (am?.relPath) candidates.push(normTarget(am.relPath));
        if (am?.concept) candidates.push(normTarget(am.concept));
        const rm = cachedMatchedRealEvents.find((ev) => ev.sceneIndex === idx);
        if (rm?.relPath) candidates.push(normTarget(rm.relPath));
        if (rm?.categoryId) candidates.push(normTarget(rm.categoryId));

        return candidates.some((c) => {
          if (!c) return false;
          if (c === nt) return true;
          const cBase = c.split('/').pop() || c;
          const cStem = cBase.replace(/\.[^.]+$/, '');
          if (cBase === tBase) return true;
          if (tStem.length >= 3 && (cStem === tStem || cStem.includes(tStem) || c.includes(tStem))) {
            return true;
          }
          return false;
        });
      };

      for (const action of actions) {
        switch (action.type) {
          case 'set_chapter_pause':
            defaultsPatch.chapterPauseSec = action.value;
            summaries.push(
              action.value === 0
                ? 'Bölüm duraklaması kapatıldı (0 sn)'
                : `Bölüm duraklaması ${action.value} sn yapıldı`
            );
            break;
          case 'set_atmosphere_fx': {
            defaultsPatch.atmosphereFxMode = action.value;
            const fxLabel =
              action.value === 'off' ? 'Kapalı' : action.value === 'subtle' ? 'Sade' : 'Belirgin';
            summaries.push(`Atmosfer efekti "${fxLabel}" yapıldı`);
            break;
          }
          case 'set_intro_placement':
            defaultsPatch.brandIntroPlacement = action.value;
            summaries.push(
              action.value === 'after_hook'
                ? 'Intro konumu "Kanca Sonrası" yapıldı'
                : 'Intro konumu "Videonun Başında" yapıldı'
            );
            break;
          case 'set_ambience_audio':
            defaultsPatch.ambienceAudioEnabled = action.value;
            summaries.push(action.value ? 'Lokal ortam sesi açıldı' : 'Lokal ortam sesi kapatıldı');
            break;
          case 'set_micro_sfx':
            defaultsPatch.enableMicroSfx = action.value;
            summaries.push(
              action.value ? 'Geçiş Micro-SFX sesleri açıldı' : 'Geçiş Micro-SFX sesleri kapatıldı'
            );
            break;
          case 'set_sfx_default_db': {
            const prevDefaults = await fetchUserSfxDefaults().catch(() => ({} as Record<string, number>));
            const prevVal =
              typeof prevDefaults[action.path] === 'number' ? prevDefaults[action.path] : null;
            const saved = await saveUserSfxDefault(action.path, action.volumeDb);
            savedSfxDefaultRollbacks.push({ path: action.path, prevDb: prevVal });
            window.dispatchEvent(
              new CustomEvent('belgesel:sfx-defaults-changed', {
                detail: saved.defaults,
              })
            );
            summaries.push(
              `SFX varsayılanı kaydedildi: ${action.path} → ${action.volumeDb} dB`
            );
            break;
          }
          case 'batch_scene_sfx_db': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için toplu SFX dB uygulanamadı');
              break;
            }
            // First try exact v5.0.1 atomic batch helper
            const direct = applySfxPatchToMatchingScenes({
              scenes: workingScenes,
              autoMatchByKey: cachedAutoMatchByKey || {},
              targetSfxPath: action.target,
              volumeDb: action.volumeDb,
            });
            if (direct.matchedCount > 0) {
              workingScenes = direct.scenes;
              scenesMutated = true;
              summaries.push(
                `${direct.matchedCount} sahnede "${action.target}" SFX sesi ${action.volumeDb} dB yapıldı`
              );
            } else {
              let count = 0;
              const clampedDb = Math.max(-40, Math.min(0, Math.round(action.volumeDb)));
              workingScenes = workingScenes.map((sc, idx) => {
                if (!resolveSceneMatchesTarget(sc, idx, action.target)) return sc;
                count += 1;
                return {
                  ...sc,
                  muteAutoSfx: undefined,
                  sfxVolumeDb: clampedDb,
                  sfxLocked: true,
                  ...(sc.customSfx?.path
                    ? { customSfx: { ...sc.customSfx, volumeDb: clampedDb } }
                    : {}),
                };
              });
              if (count > 0) {
                scenesMutated = true;
                summaries.push(
                  `${count} sahnede "${action.target}" SFX sesi ${clampedDb} dB yapıldı`
                );
              } else {
                summaries.push(
                  `Aktif projede "${action.target}" ile eşleşen sahne SFX'i bulunamadı`
                );
              }
            }
            break;
          }
          case 'batch_scene_sfx_mute': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için toplu SFX susturma uygulanamadı');
              break;
            }
            const direct =
              action.mute
                ? applySfxPatchToMatchingScenes({
                    scenes: workingScenes,
                    autoMatchByKey: cachedAutoMatchByKey || {},
                    targetSfxPath: action.target,
                    muteAutoSfx: true,
                  })
                : { scenes: workingScenes, matchedCount: 0, matchedIndices: [] };
            if (action.mute && direct.matchedCount > 0) {
              workingScenes = direct.scenes;
              scenesMutated = true;
              summaries.push(
                `${direct.matchedCount} sahnede "${action.target}" SFX sesi susturuldu`
              );
            } else {
              let count = 0;
              workingScenes = workingScenes.map((sc, idx) => {
                if (!resolveSceneMatchesTarget(sc, idx, action.target)) return sc;
                count += 1;
                if (action.mute) {
                  return {
                    ...sc,
                    muteAutoSfx: true,
                    customSfx: null,
                    sfxLocked: true,
                  };
                }
                return {
                  ...sc,
                  muteAutoSfx: false,
                  sfxLocked: false,
                };
              });
              if (count > 0) {
                scenesMutated = true;
                summaries.push(
                  action.mute
                    ? `${count} sahnede "${action.target}" SFX sesi susturuldu`
                    : `${count} sahnede "${action.target}" SFX sesi açıldı`
                );
              } else {
                summaries.push(
                  `Aktif projede "${action.target}" ile eşleşen sahne SFX'i bulunamadı`
                );
              }
            }
            break;
          }
          case 'batch_scene_sfx_remove': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için ses kaldırılamadı');
              break;
            }
            const matchedRealByIdx = new Map<number, import('./types/editor').RealSfxEvent>();
            for (const ev of cachedMatchedRealEvents) {
              if (typeof ev.sceneIndex === 'number') matchedRealByIdx.set(ev.sceneIndex, ev);
            }
            const rmRes = removeSfxFromAllScenes(workingScenes, action.target, {
              matchedRealSfxBySceneIndex: matchedRealByIdx,
              autoMatchByKey: cachedAutoMatchByKey || {},
            });
            if (rmRes.removedFromCount > 0) {
              workingScenes = rmRes.scenes;
              scenesMutated = true;
              summaries.push(
                `${rmRes.removedFromCount} sahneden "${action.target}" sesi kaldırıldı`
              );
            } else {
              summaries.push(`Aktif projede "${action.target}" ile eşleşen sahne sesi bulunamadı`);
            }
            break;
          }
          case 'batch_scene_vfx_remove': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için görsel efekt kaldırılamadı');
              break;
            }
            const vfxRes = removeVfxFromAllScenes(workingScenes, action.profile);
            if (vfxRes.removedFromCount > 0) {
              workingScenes = vfxRes.scenes;
              scenesMutated = true;
              summaries.push(
                `${vfxRes.removedFromCount} sahneden "${action.labelTr || action.profile}" görsel efekti kaldırıldı`
              );
            } else {
              summaries.push(
                `Aktif projede "${action.labelTr || action.profile}" görsel efekti bulunamadı`
              );
            }
            break;
          }
          case 'clear_all_project_sfx': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için sesler temizlenemedi');
              break;
            }
            const clearSfxRes = clearAllSfxAcrossProject(workingScenes);
            workingScenes = clearSfxRes.scenes;
            if (clearSfxRes.clearedSceneCount > 0) scenesMutated = true;
            summaries.push(
              `Projedeki ${clearSfxRes.clearedSceneCount} sahnenin tüm ses efektleri temizlendi`
            );
            break;
          }
          case 'clear_all_project_vfx': {
            if (workingScenes.length === 0) {
              summaries.push('Aktif projede sahne bulunmadığı için görsel efektler temizlenemedi');
              break;
            }
            const clearVfxRes = clearAllVfxAcrossProject(workingScenes);
            workingScenes = clearVfxRes.scenes;
            if (clearVfxRes.clearedSceneCount > 0) scenesMutated = true;
            summaries.push(
              `Projedeki ${clearVfxRes.clearedSceneCount} sahnenin tüm görsel efektleri temizlendi`
            );
            break;
          }
          case 'navigate_step': {
            const allowed =
              action.value === 1 ||
              (action.value === 2 && canAccessStep2) ||
              (action.value === 3 && canAccessStep3);
            if (allowed) {
              setActiveView('editor');
              setActiveStep(action.value);
              const label =
                action.value === 1
                  ? '1. Başlat'
                  : action.value === 2
                    ? '2. Stüdyo'
                    : '3. Dışa Aktar';
              summaries.push(`${label} ekranına geçildi`);
            } else {
              summaries.push(
                `Adım ${action.value} için önce sahne planı oluşturulmalıdır (ekran değişmedi)`
              );
            }
            break;
          }
          case 'open_modal':
            if (action.value === 'script_architect') {
              setScriptArchitectOpen(true);
              summaries.push('Senaryo Mimarı açıldı');
              shouldAutoClose = true;
            } else if (action.value === 'quality_audit') {
              setDirectorQaModalOpen(true);
              summaries.push('QA Adli Müfettişi açıldı');
              shouldAutoClose = true;
            } else if (action.value === 'youtube_packager') {
              setYoutubePackagerOpen(true);
              summaries.push('YouTube Yayın Paketi açıldı');
              shouldAutoClose = true;
            }
            break;
        }
      }

      if (scenesMutated) {
        setScenes(workingScenes);
        const activeSlug = projectSlug.trim();
        if (activeSlug) {
          const updatedPayload = buildTimelineJson(
            audioFileName || 'anlatim.mp3',
            totalAudioDuration,
            zoomSpeedPerSec,
            workingScenes,
            burnSubtitles,
            subtitleStyle,
            burnChapterTitles && chapterTitles.length > 0,
            chapterTitles,
            chapterTitleStyle,
            sfxTrack,
            studioFlow,
            kineticSubtitleMode,
            kineticSubtitleMode !== 'off',
            undefined,
            undefined,
            true,
            studioDefaults.atmosphereFxMode ?? 'subtle',
            studioDefaults.ambienceAudioEnabled !== false,
            studioDefaults.enableMicroSfx !== false,
            motionThemeId,
            visualMoodPreset,
            culturalMotif,
            subtitleSyncOffsetSec,
            'auto',
            youtubeCtaPlacements
          );
          void saveProjectTimeline(activeSlug, { timeline: updatedPayload }).catch(() => undefined);
        }
      }

      if (Object.keys(defaultsPatch).length > 0) {
        scheduleSaveStudioDefaults(defaultsPatch);
      }

      const appliedSummaryTr = summaries.join(' • ');
      const undoHandle: DirectorUndoHandle = {
        summaryTr: appliedSummaryTr,
        restore: () => {
          if (Object.keys(defaultsPatch).length > 0) {
            scheduleSaveStudioDefaults(prevDefaultsSnapshot);
          }
          if (scenesMutated) {
            setScenes(prevScenesSnapshot);
            const activeSlug = projectSlug.trim();
            if (activeSlug) {
              const restoredPayload = buildTimelineJson(
                audioFileName || 'anlatim.mp3',
                totalAudioDuration,
                zoomSpeedPerSec,
                prevScenesSnapshot,
                burnSubtitles,
                subtitleStyle,
                burnChapterTitles && chapterTitles.length > 0,
                chapterTitles,
                chapterTitleStyle,
                sfxTrack,
                studioFlow,
                kineticSubtitleMode,
                kineticSubtitleMode !== 'off',
                undefined,
                undefined,
                true,
                studioDefaults.atmosphereFxMode ?? 'subtle',
                studioDefaults.ambienceAudioEnabled !== false,
                studioDefaults.enableMicroSfx !== false,
                motionThemeId,
                visualMoodPreset,
                culturalMotif,
                subtitleSyncOffsetSec,
                'auto',
                youtubeCtaPlacements
              );
              void saveProjectTimeline(activeSlug, { timeline: restoredPayload }).catch(() => undefined);
            }
          }
          for (const rb of savedSfxDefaultRollbacks) {
            void saveUserSfxDefault(rb.path, rb.prevDb)
              .then((saved) => {
                window.dispatchEvent(
                  new CustomEvent('belgesel:sfx-defaults-changed', {
                    detail: saved.defaults,
                  })
                );
              })
              .catch(() => undefined);
          }
          setActiveView(prevView);
          setActiveStep(prevStep);
          setScriptArchitectOpen(prevScriptOpen);
          setDirectorQaModalOpen(prevQaOpen);
          setYoutubePackagerOpen(prevYoutubePackagerOpen);
        },
      };

      return {
        appliedSummaryTr,
        undoHandle,
        autoCloseModal: shouldAutoClose,
      };
    },
    [
      activeStep,
      activeView,
      canAccessStep2,
      canAccessStep3,
      directorQaModalOpen,
      scenes,
      scheduleSaveStudioDefaults,
      scriptArchitectOpen,
      studioDefaults.ambienceAudioEnabled,
      studioDefaults.enableMicroSfx,
      studioDefaults.atmosphereFxMode,
      studioDefaults.brandIntroPlacement,
      studioDefaults.chapterPauseSec,
      youtubePackagerOpen,
    ]
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0F17] text-[#F1F5F9]">
      <TopBar
        activeView={activeView}
        activeStep={activeStep}
        canAccessStep2={canAccessStep2}
        canAccessStep3={canAccessStep3}
        hasAnyData={hasAnyData}
        projectSlug={projectSlug}
        sceneCount={scenes.length}
        isSwitchingProject={isSwitchingProject}
        projectsRefreshNonce={projectsRefreshNonce}
        activeRenderJob={globalRenderJob}
        archiveBackgroundStatus={archiveBackgroundStatus}
        onSwitchProject={(slug) => void handleSwitchProject(slug)}
        onStartNewProject={(title) => void handleStartNewProject(title)}
        onJumpToRender={() => {
          setActiveView('editor');
          setActiveStep(3);
        }}
        onOpenManual={() => setManualModalOpen(true)}
        onOpenArchive={() => {
          setHasOpenedArchivePage(true);
          setActiveView('archive');
        }}
        onOpenAssistant={() => setDirectorAssistantOpen(true)}
        onSelectStep={(step) => {
          setActiveView('editor');
          setActiveStep(step);
        }}
        onSelectTranscribeView={() => setActiveView('transcribe')}
        onOpenSettings={() => setSettingsOpen(true)}
        onResetPlanAndMedia={() => {
          setPlanMediaResetError(null);
          setBackupAiImagesBeforeReset(true);
          setPlanMediaResetConfirmOpen(true);
        }}
        onResetSession={() => setResetConfirmOpen(true)}
        canUndo={canUndo(timelineHistory)}
        canRedo={canRedo(timelineHistory)}
        undoCount={timelineHistory.past.length}
        redoCount={timelineHistory.future.length}
        onUndo={handleGlobalUndo}
        onRedo={handleGlobalRedo}
      />

      {historyToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-[120] rounded-lg border border-[#D99B26]/45 bg-[#0F1522]/95 px-3.5 py-2 text-xs font-medium text-[#FDE68A] shadow-xl shadow-black/60 backdrop-blur-sm"
        >
          {historyToast}
        </div>
      )}

      {!serverOnline && (
        <div
          role="status"
          className="border-b border-amber-400/30 bg-amber-500/12 px-4 py-2 text-center text-xs text-amber-100"
        >
          <span>
            ⚠️ Stüdyo sunucusuna ulaşılamıyor —{' '}
            <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[11px] text-amber-200">
              studyoyu_baslat.bat
            </code>{' '}
            penceresi açık mı?
          </span>
        </div>
      )}

      {/* v4.3-G: Pending media intake strip ONLY on Step 1 (01 Başlat) — NEVER on Step 2 (Stüdyo) or Step 3 (Dışa Aktar) */}
      {serverOnline &&
        activeView === 'editor' &&
        activeStep === 1 &&
        intakeBannerNotice?.kind === 'success' &&
        (!pendingMediaIntake || pendingMediaIntake.pendingCount === 0) && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-emerald-500/30 bg-emerald-500/[0.1] px-4 py-1.5 text-xs text-emerald-100"
          >
            <span className="font-medium">{intakeBannerNotice.message}</span>
            <button
              type="button"
              onClick={() => setIntakeBannerNotice(null)}
              aria-label="Başarı bildirimini kapat"
              className="rounded px-1.5 py-0.5 text-[11px] text-emerald-200/80 transition-colors hover:bg-white/10 hover:text-emerald-100"
            >
              ✕
            </button>
          </div>
        )}

      {serverOnline &&
        activeView === 'editor' &&
        activeStep === 1 &&
        pendingMediaIntake &&
        pendingMediaIntake.pendingCount > 0 &&
        !isIntakeBannerDismissed && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b border-amber-400/25 bg-amber-500/[0.08] px-4 py-1.5 text-xs text-amber-100"
          >
            {isClassifyingMediaIntake ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-100">
                <span aria-hidden="true">⏳</span>
                <span>
                  Tasnif ediliyor... ({pendingMediaIntake.pendingCount} dosya işleniyor)
                </span>
              </span>
            ) : intakeBannerNotice?.kind === 'warning' ? (
              <span className="max-w-3xl truncate text-amber-100" title={intakeBannerNotice.message}>
                ⚠️ {intakeBannerNotice.message}
              </span>
            ) : (
              <span>
                📦{' '}
                <code className="rounded bg-black/30 px-1 py-0.5 font-mono text-[11px] text-amber-200">
                  yeni_kategoriler/
                </code>{' '}
                klasöründe tasnif bekleyen{' '}
                <strong>{pendingMediaIntake.pendingCount}</strong> dosya var
                {pendingMediaIntake.aiArchiveCount > 0
                  ? ` (${pendingMediaIntake.aiArchiveCount} YZ arşivi)`
                  : ''}
              </span>
            )}
            <button
              type="button"
              disabled={isClassifyingMediaIntake}
              onClick={() => void handleRunAutoClassifyMediaIntake()}
              className="inline-flex items-center gap-1 rounded-md border border-amber-400/45 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:opacity-55"
            >
              {isClassifyingMediaIntake
                ? 'Tasnif ediliyor...'
                : intakeBannerNotice?.kind === 'warning'
                  ? '🔄 Tekrar Dene'
                  : '🗂️ Otomatik Tasnif Et (Hydrogen/Qwen)'}
            </button>
            <button
              type="button"
              onClick={handleDismissPendingIntakeBanner}
              aria-label="Tasnif bildirimini kapat"
              title="Yeni dosya eklenmedikçe tekrar gösterme"
              className="rounded px-1.5 py-0.5 text-[11px] text-amber-200/80 transition-colors hover:bg-white/10 hover:text-amber-100"
            >
              {intakeBannerNotice?.kind === 'warning' ? '✕ Kapat' : '✕'}
            </button>
          </div>
        )}

      <main className="flex-1 pb-12">
        <div className={activeView === 'transcribe' ? 'block' : 'hidden'}>
          <StandaloneTranscriber
            key={`preprod-${projectSwitchNonce}`}
            settings={settings}
            studioFlow={studioFlow}
            hasDeepgramKey={hasDeepgramKey}
            subtitleStyle={subtitleStyle}
            chapterTitleStyle={chapterTitleStyle}
            planPrefs={planPrefs}
            resetNonce={resetNonce}
            planResetNonce={planResetNonce}
            incomingAudioHandoff={transcribeAudioHandoff}
            onHasDataChange={setHasPreprodData}
            onRequestResetPlanMedia={() => {
              setPlanMediaResetError(null);
              setBackupAiImagesBeforeReset(true);
              setPlanMediaResetConfirmOpen(true);
            }}
            onRequestClearAll={() => setResetConfirmOpen(true)}
            onChangeSubtitleStyle={setSubtitleStyle}
            onChangeChapterTitleStyle={setChapterTitleStyle}
            onChangePlanPrefs={setPlanPrefs}
            onChangeChapterSilenceThresholdSec={(nextSec) =>
              setStudioFlow((prev) => ({
                ...prev,
                chapterSilenceThresholdSec: clampChapterSilenceThresholdSec(nextSec),
              }))
            }
            onOpenSettings={() => setSettingsOpen(true)}
            onUseTranscriptInEditor={handleUseStandaloneTranscriptInEditor}
            onTransferHybridPlanToTimeline={handleTransferHybridPlanToTimeline}
          />
        </div>

        {/* v5.2.12: Persistent Full-Page Media Archive View (kept mounted via hidden CSS so background tasks never abort) */}
        {hasOpenedArchivePage && (
          <div
            data-testid="archive-view-container"
            className={activeView === 'archive' ? 'block' : 'hidden'}
          >
            <StockMediaPickerDrawer
              pageMode
              isActivePage={activeView === 'archive'}
              initialTab="manage"
              projectSlug={projectSlug}
              editorSettings={settings}
              onBackgroundBusyChange={setArchiveBackgroundStatus}
              onArchiveUpdated={() => {
                void refreshPendingMediaIntake({ force: true });
              }}
            />
          </div>
        )}

        {activeView === 'editor' && activeStep === 1 && (
          <Step1Upload
            settings={settings}
            audioFile={audioFile}
            audioFileName={audioFileName}
            hasServerAudio={hasServerAudio}
            totalAudioDuration={totalAudioDuration}
            images={images}
            srtFileName={srtFileName}
            srtSegments={srtSegments}
            timingPlanFileName={timingPlanFileName}
            timingPlanEntries={timingPlanEntries}
            selectiveSrtFileName={selectiveSrtFileName}
            selectiveSubtitlesCount={selectiveSubtitles.length}
            chapterTitlesFileName={chapterTitlesFileName}
            chapterTitlesCount={chapterTitles.length}
            isProcessing={isProcessing}
            progress={progress}
            retryNotice={retryNotice}
            errorMessage={errorMessage}
            hasExistingTimeline={scenes.length > 0}
            onSelectAudio={handleSelectAudio}
            onClearAudio={handleClearAudio}
            onUploadSrt={handleUploadSrt}
            onClearSrt={handleClearSrt}
            onUploadTimingPlan={handleUploadTimingPlan}
            onClearTimingPlan={handleClearTimingPlan}
            onUploadSelectiveSrt={(file) => void handleUploadCustomSelectiveSrt(file)}
            onClearSelectiveSrt={handleClearSelectiveSrt}
            onUploadChapterTitles={(file) => void handleUploadChapterTitles(file)}
            onClearChapterTitles={handleClearChapterTitles}
            onStartProcess={handleStartProcess}
            onCancelProcess={handleCancelProcess}
            onGoToExistingTimeline={() => setActiveStep(2)}
            onOpenTranscribeView={() => {
              if (audioFile || (hasServerAudio && projectSlug.trim())) {
                setTranscribeAudioHandoff({
                  file: audioFile,
                  serverAudioProjectSlug: !audioFile && hasServerAudio ? projectSlug.trim() : undefined,
                  fileName: audioFile?.name || audioFileName || 'input.mp3',
                  durationSec: totalAudioDuration,
                  autoStartTranscribe: false,
                  nonce: Date.now(),
                });
              }
              setActiveView('transcribe');
            }}
            onOpenScriptArchitect={() => setScriptArchitectOpen(true)}
            visualMoodPreset={visualMoodPreset}
            onChangeVisualMoodPreset={(nextMood) => {
              setVisualMoodPreset(nextMood);
              const slug = projectSlug.trim();
              if (slug) {
                void saveProjectVisualMoodApi(slug, nextMood).catch(() => undefined);
              }
            }}
            culturalMotif={culturalMotif}
            onChangeCulturalMotif={(nextMotif) => {
              setCulturalMotif(nextMotif);
              const slug = projectSlug.trim();
              if (slug) {
                void saveProjectCulturalMotifApi(slug, nextMotif).catch(() => undefined);
              }
            }}
          />
        )}

        {activeView === 'editor' && activeStep === 2 && (
          <Step2Timeline
            key={`step2-${projectSwitchNonce}`}
            projectSlug={projectSlug}
            motionThemeId={motionThemeId}
            onChangeMotionThemeId={setMotionThemeId}
            visualMoodPreset={visualMoodPreset}
            onChangeVisualMoodPreset={(nextMood) => {
              setVisualMoodPreset(nextMood);
              const slug = projectSlug.trim();
              if (slug) {
                void saveProjectVisualMoodApi(slug, nextMood).catch(() => undefined);
              }
            }}
            culturalMotif={culturalMotif}
            onChangeCulturalMotif={setCulturalMotif}
            onChangeChapterTitles={setChapterTitles}
            audioFileName={audioFileName}
            audioObjectUrl={audioObjectUrl}
            projectAudioStatus={projectAudioStatus}
            totalAudioDuration={totalAudioDuration}
            zoomSpeedPerSec={zoomSpeedPerSec}
            atmosphereFxMode={studioDefaults.atmosphereFxMode ?? 'subtle'}
            burnSubtitles={burnSubtitles}
            kineticSubtitleMode={kineticSubtitleMode}
            kineticHighlightSelection={kineticHighlightSelection}
            subtitleSyncOffsetSec={subtitleSyncOffsetSec}
            subtitleStyle={subtitleStyle}
            subtitleSourceLabel={activeSubtitleSourceLabel}
            burnChapterTitles={burnChapterTitles}
            chapterTitles={chapterTitles}
            chapterTitleStyle={chapterTitleStyle}
            alignmentModelUsed={alignmentModelUsed}
            activeLlmLabel={formatActiveLlmRouteBadge(settings)}
            editorSettings={settings}
            isRealigning={isRealigning}
            realignRetryNotice={realignRetryNotice}
            realignError={realignError}
            transcriptSegments={transcriptSegments}
            selectiveSubtitles={selectiveSubtitles}
            activeSubtitleSegments={activeSubtitleSegments}
            scenes={scenes}
            sfxTrack={sfxTrack}
            studioFlow={studioFlow}
            images={images}
            canUndoTimeShift={Boolean(lastTimeShiftUndo)}
            lastTimeShiftLabel={lastTimeShiftUndo?.summaryLabel || ''}
            focusSceneRequest={focusSceneRequest}
            autopilotPlan={workflowEvaluation.autopilotPlan}
            externalMediaCacheBust={externalMediaCacheBust}
            openRetouchRequestNonce={openRetouchRequestNonce}
            initialPlayerVolume={playerVolume}
            initialPlayerMuted={playerMuted}
            pendingMediaIntake={pendingMediaIntake}
            isClassifyingMediaIntake={isClassifyingMediaIntake}
            lastMediaIntakeResult={lastMediaIntakeResult}
            onAutoClassifyMediaIntake={() => void handleRunAutoClassifyMediaIntake()}
            onRefreshPendingMediaIntake={() => void refreshPendingMediaIntake()}
            onChangePlayerAudioPrefs={handleChangePlayerAudioPrefs}
            onOpenWorkflowGuide={handleOpenWorkflowGuideManual}
            onOpenAutopilot={handleOpenAutopilot}
            onChangeZoomSpeed={handleChangeZoomSpeed}
            onToggleSubtitles={handleToggleClassicSubtitles}
            onChangeKineticSubtitleMode={handleChangeKineticSubtitleMode}
            onToggleChapterTitles={setBurnChapterTitles}
            onRealignWithHydrogen={handleRealignWithHydrogen}
            onAdjustSceneDuration={handleAdjustSceneDuration}
            onToggleZoomDirection={handleToggleZoomDirection}
            onChangeSceneMediaType={handleChangeSceneMediaType}
            onChangeSceneCameraMotion={handleChangeSceneCameraMotion}
            onUpdateScene={handleUpdateScene}
            onBatchUpdateScenes={handleBatchUpdateScenes}
            onAutoGenerateSfx={handleAutoGenerateSfx}
            onEnsureProjectSlug={handleEnsureProjectSlug}
            onReattachAudio={handleReattachAudio}
            onProjectAudioDetected={handleProjectAudioDetected}
            onReplaceAudio={handleReplaceAudioPreservingTimeline}
            canUndoAudioReplace={Boolean(audioReplaceUndo)}
            onProportionalResyncAudio={handleProportionalResyncAudio}
            onSmartResyncAudioWithDeepgram={handleSmartResyncAudioWithDeepgram}
            onUndoAudioReplace={handleUndoAudioReplace}
            onShiftTimelineFrom={handleShiftTimelineFrom}
            onUndoLastTimelineShift={handleUndoLastTimelineShift}
            onReattachImages={handleAddImages}
            onProceedToExport={() => setActiveStep(3)}
            youtubeCtaPlacements={youtubeCtaPlacements}
            onOpenYoutubeCtaModal={() => setYoutubeCtaModalOpen(true)}
            seekPlayerRequest={seekPlayerRequest}
            onCurrentPlaybackSecChange={setCurrentPlaybackSec}
            channelName={
              pickFirstRealCtaChannelName(
                activeProjectBrandConfig?.channelName,
                studioDefaults.channelName
              ) || undefined
            }
            brandLogoUrl={activeProjectBrandLogoUrl}
          />
        )}

        {activeView === 'editor' && activeStep === 3 && (
          <Step3Export
            key={`step3-${projectSwitchNonce}`}
            projectSlug={projectSlug}
            audioFile={audioFile}
            audioFileName={audioFileName}
            totalAudioDuration={totalAudioDuration}
            zoomSpeedPerSec={zoomSpeedPerSec}
            burnSubtitles={burnSubtitles}
            kineticSubtitleMode={kineticSubtitleMode}
            kineticHighlightSelection={kineticHighlightSelection}
            subtitleSyncOffsetSec={subtitleSyncOffsetSec}
            transcriptSegments={transcriptSegments}
            selectiveSubtitles={selectiveSubtitles}
            subtitleSourceMode={subtitleSourceMode}
            subtitleStyle={subtitleStyle}
            activeSubtitleSegments={activeSubtitleSegments}
            burnChapterTitles={burnChapterTitles}
            chapterTitles={chapterTitles}
            chapterTitleStyle={chapterTitleStyle}
            scenes={scenes}
            sfxTrack={sfxTrack}
            studioFlow={studioFlow}
            studioDefaults={studioDefaults}
            projectChannelName={activeProjectBrandConfig?.channelName ?? null}
            motionThemeId={motionThemeId}
            visualMoodPreset={visualMoodPreset}
            culturalMotif={culturalMotif}
            onPatchStudioDefaults={scheduleSaveStudioDefaults}
            onEnsureProjectSlug={handleEnsureProjectSlug}
            onReattachAudio={handleReattachAudio}
            onChangeAudioFileName={setAudioFileName}
            onToggleSubtitles={handleToggleClassicSubtitles}
            onChangeKineticSubtitleMode={handleChangeKineticSubtitleMode}
            onChangeKineticHighlightSelection={handleChangeKineticHighlightSelection}
            onChangeSubtitleSyncOffsetSec={(next) =>
              setSubtitleSyncOffsetSec(clampSubtitleSyncOffsetSec(next))
            }
            onChangeSubtitleSourceMode={setSubtitleSourceMode}
            onChangeSubtitleStyle={setSubtitleStyle}
            onToggleChapterTitles={setBurnChapterTitles}
            onChangeChapterTitleStyle={setChapterTitleStyle}
            onChangeChapterTitles={setChapterTitles}
            onChangeSfxTrack={setSfxTrack}
            onAutoGenerateSfx={handleAutoGenerateSfx}
            onToggleEnableSfx={handleToggleEnableSfx}
            onChangeSfxVolumeDb={handleChangeSfxVolumeDb}
            onToggleEnableAiVideoAudio={handleToggleEnableAiVideoAudio}
            onChangeAiVideoAudioVolumeDb={handleChangeAiVideoAudioVolumeDb}
            onToggleEnableRealSfx={handleToggleEnableRealSfx}
            onChangeRealSfxMasterDb={handleChangeRealSfxMasterDb}
            onUploadCustomSelectiveSrt={(file) => void handleUploadCustomSelectiveSrt(file)}
            onChangeSelectiveSubtitles={handleChangeSelectiveSubtitles}
            onBackToTimeline={() => setActiveStep(2)}
            editorSettings={settings}
            onJumpToScene={(sceneIndex, orderNumber) => {
              const target = scenes[sceneIndex];
              setActiveStep(2);
              setFocusSceneRequest({
                sceneId: target?.id,
                orderNumber: orderNumber ?? target?.orderNumber ?? sceneIndex + 1,
                nonce: Date.now(),
              });
            }}
            onSceneUpdated={handleQaSceneUpdated}
            onOpenYoutubePackager={() => setYoutubePackagerOpen(true)}
            youtubeCtaPlacements={youtubeCtaPlacements}
            onOpenYoutubeCtaModal={() => setYoutubeCtaModalOpen(true)}
            qaAuditRefreshNonce={qaAuditRefreshNonce}
            onProjectBrandConfigChange={(nextBrand) => {
              setActiveProjectBrandConfig(nextBrand);
              const realBrandName = pickFirstRealCtaChannelName(nextBrand?.channelName);
              if (realBrandName) {
                setStudioDefaults((prev) =>
                  pickFirstRealCtaChannelName(prev.channelName)
                    ? prev
                    : { ...prev, channelName: realBrandName }
                );
              }
            }}
            onProjectBrandLogoUrlChange={setActiveProjectBrandLogoUrl}
            onRenderJobStateChange={(job) => {
              if (job && (job.status === 'running' || job.status === 'paused')) {
                setGlobalRenderJob(job);
              } else {
                setGlobalRenderJob(null);
              }
            }}
          />
        )}
      </main>

      {/* Smart Flexible Workflow Setup Wizard */}
      <WorkflowSetupModal
        open={workflowGuideOpen}
        projectSlug={projectSlug}
        evaluation={workflowEvaluation}
        pendingMediaIntake={pendingMediaIntake}
        isClassifyingMediaIntake={isClassifyingMediaIntake}
        lastMediaIntakeResult={lastMediaIntakeResult}
        onAutoClassifyMediaIntake={() => void handleRunAutoClassifyMediaIntake()}
        onClose={() => setWorkflowGuideOpen(false)}
        onStartAutopilot={handleOpenAutopilot}
        onNavigateStep={handleWorkflowNavigateStep}
        onJumpToScene={handleWorkflowJumpToScene}
      />

      {/* Real 1-Click Autonomous Studio Autopilot Modal */}
      <AutopilotModal
        open={autopilotOpen}
        projectSlug={projectSlug}
        scenes={scenes}
        transcriptSegments={transcriptSegments}
        chapterTitles={chapterTitles}
        selectiveSubtitles={selectiveSubtitles}
        activeSubtitleSegments={activeSubtitleSegments}
        audioFileName={audioFileName}
        totalAudioDuration={totalAudioDuration}
        zoomSpeedPerSec={zoomSpeedPerSec}
        burnSubtitles={burnSubtitles}
        subtitleSyncOffsetSec={subtitleSyncOffsetSec}
        subtitleStyle={subtitleStyle}
        burnChapterTitles={burnChapterTitles}
        chapterTitleStyle={chapterTitleStyle}
        sfxTrack={sfxTrack}
        studioFlow={studioFlow}
        editorSettings={settings}
        uploadedImageFilenames={images.map((im) => im.filename)}
        onBatchUpdateScenes={handleBatchUpdateScenes}
        onUpdateSettings={setSettings}
        onEnsureProjectSlug={handleEnsureProjectSlug}
        onMediaUpdated={() => setExternalMediaCacheBust(Date.now())}
        onOpenRetouchModal={handleOpenRetouchFromAutopilot}
        onProceedToFinalRender={handleProceedToFinalRenderFromAutopilot}
        onClose={() => setAutopilotOpen(false)}
      />

      {/* Minimal Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        studioFlow={studioFlow}
        hasServerGeminiKey={hasServerGeminiKey}
        hasDeepgramKey={hasDeepgramKey}
        onSave={(nextSettings, nextStudioFlow) => {
          setSettings(nextSettings);
          setStudioFlow(nextStudioFlow);
        }}
        onClose={() => setSettingsOpen(false)}
      />

      {/* v4.3-B: Yönetmen Komut Asistanı (Ctrl+K) */}
      <DirectorAssistantModal
        open={directorAssistantOpen}
        editorSettings={settings}
        onClose={() => setDirectorAssistantOpen(false)}
        onExecuteActions={handleExecuteDirectorActions}
      />

      {/* v4.3-A/B: Lifted Senaryo Mimarı Modal (accessible from Step 1 & Ctrl+K) */}
      <ScriptArchitectModal
        open={scriptArchitectOpen}
        settings={settings}
        onClose={() => setScriptArchitectOpen(false)}
      />

      {/* v4.3-B: Global QA Adli Müfettişi Modal (accessible from Ctrl+K on any step) */}
      <QualityAuditModal
        open={directorQaModalOpen}
        projectSlug={projectSlug}
        scenes={scenes}
        editorSettings={settings}
        onClose={() => setDirectorQaModalOpen(false)}
        onJumpToScene={(sceneIndex, orderNumber) => {
          const target = scenes[sceneIndex];
          setActiveView('editor');
          if (canAccessStep2) setActiveStep(2);
          setFocusSceneRequest({
            sceneId: target?.id,
            orderNumber: orderNumber ?? target?.orderNumber ?? sceneIndex + 1,
            nonce: Date.now(),
          });
        }}
        onSceneUpdated={handleQaSceneUpdated}
      />

      {/* v5.2.3: Diversified & Positionable YouTube Engagement Animations Modal */}
      <YoutubeCtaManagerModal
        isOpen={youtubeCtaModalOpen}
        placements={youtubeCtaPlacements}
        youtubeCtaEnabled={studioDefaults.youtubeCtaEnabled !== false}
        currentPlaybackSec={currentPlaybackSec}
        totalDurationSec={totalAudioDuration}
        channelName={
          pickFirstRealCtaChannelName(
            activeProjectBrandConfig?.channelName,
            studioDefaults.channelName
          ) || undefined
        }
        logoUrl={activeProjectBrandLogoUrl}
        onSaveProjectChannelName={handleSaveProjectChannelName}
        onChangePlacements={handleChangeYoutubeCtaPlacements}
        onChangeYoutubeCtaEnabled={(enabled) =>
          scheduleSaveStudioDefaults({ youtubeCtaEnabled: enabled })
        }
        onPreviewAtTime={(sec) => {
          setActiveView('editor');
          if (canAccessStep2) setActiveStep(2);
          setSeekPlayerRequest({ sec, nonce: Date.now() });
        }}
        onClose={() => setYoutubeCtaModalOpen(false)}
      />

      {/* v4.3-E / v4.9.1: Unified YouTube Yayın & CTR Paketi Modal (accessible from Step 3 & Ctrl+K) */}
      <YoutubePackagerModal
        open={youtubePackagerOpen}
        projectSlug={projectSlug}
        scenes={scenes}
        transcriptSegments={transcriptSegments}
        chapterTitles={chapterTitles}
        introEnabled={
          activeProjectBrandConfig
            ? activeProjectBrandConfig.introEnabled
            : studioDefaults.brandIntroEnabled !== false
        }
        introPlacement={
          activeProjectBrandConfig?.introPlacement ??
          studioDefaults.brandIntroPlacement ??
          'after_hook'
        }
        introDurationSec={
          activeProjectBrandConfig?.introSec ??
          studioDefaults.brandIntroSec ??
          DEFAULT_STUDIO_DEFAULTS.brandIntroSec
        }
        chapterPauseSec={
          activeProjectBrandConfig?.chapterPauseSec ??
          studioDefaults.chapterPauseSec ??
          DEFAULT_STUDIO_DEFAULTS.chapterPauseSec ??
          3
        }
        settings={settings}
        onStartFinalAiBundle={
          projectSlug.trim()
            ? () => {
                setYoutubePackagerOpen(false);
                setFinalAiBundleOpen(true);
              }
            : undefined
        }
        onClose={() => setYoutubePackagerOpen(false)}
      />

      {/* v4.9.0 / v4.9.1: Single-Session Colab Final AI Bundle (triggered inside Yayın Paketi) */}
      <FinalAiBundleModal
        open={finalAiBundleOpen}
        projectSlug={projectSlug}
        scenes={scenes}
        transcriptSegments={transcriptSegments}
        chapterTitles={chapterTitles}
        introEnabled={
          activeProjectBrandConfig
            ? activeProjectBrandConfig.introEnabled
            : studioDefaults.brandIntroEnabled !== false
        }
        introPlacement={
          activeProjectBrandConfig?.introPlacement ??
          studioDefaults.brandIntroPlacement ??
          'after_hook'
        }
        introDurationSec={
          activeProjectBrandConfig?.introSec ??
          studioDefaults.brandIntroSec ??
          DEFAULT_STUDIO_DEFAULTS.brandIntroSec
        }
        chapterPauseSec={
          activeProjectBrandConfig?.chapterPauseSec ??
          studioDefaults.chapterPauseSec ??
          DEFAULT_STUDIO_DEFAULTS.chapterPauseSec ??
          3
        }
        editorSettings={settings}
        onQaReportChange={() => setQaAuditRefreshNonce((n) => n + 1)}
        onOpenQaModal={() => setDirectorQaModalOpen(true)}
        onOpenYoutubePackager={() => setYoutubePackagerOpen(true)}
        onClose={() => setFinalAiBundleOpen(false)}
      />

      {/* v4.7.4: In-App Offline User Manual Modal (accessible from TopBar on every step) */}
      <ManualModal
        open={manualModalOpen}
        onClose={() => setManualModalOpen(false)}
      />

      {/* Safe "Plan & Medyayı Sıfırla" Confirmation Dialog */}
      {planMediaResetConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => !isResettingPlanMedia && setPlanMediaResetConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-amber-400/25 bg-[#131924] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-lg font-medium text-[#F1F5F9]">
              ♻️ Plan &amp; Medyayı Sıfırla
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
              Mevcut sahne planını baştan üretmek için yalnızca eski plan ve proje medyaları temizlenir.
            </p>

            <div className="mt-4 space-y-3">
              {/* Auto-backup generated AI images before reset (checked by default) */}
              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-sky-400/35 bg-sky-500/[0.08] p-3 transition-colors hover:bg-sky-500/[0.12]">
                <input
                  type="checkbox"
                  checked={backupAiImagesBeforeReset}
                  disabled={isResettingPlanMedia}
                  onChange={(e) => setBackupAiImagesBeforeReset(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-sky-400"
                />
                <span className="text-xs leading-relaxed text-sky-100">
                  <strong className="font-semibold text-sky-200">
                    Silmeden önce bu projede üretilmiş YZ görsellerini kişisel arşivime (<code className="font-mono text-[11px]">_yz_arsiv</code>) yedekle
                  </strong>
                  <span className="mt-0.5 block text-[11px] text-sky-200/80">
                    Yalnızca üretilmiş YZ görselleri SHA-256 ile duplikasyonsuz kurtarılır (motion MP4 ve stok kopyaları hariç).
                  </span>
                </span>
              </label>

              <div className="rounded-md border border-emerald-500/25 bg-emerald-500/[0.07] p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                  ✅ Korunacaklar (Dokunulmaz)
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-emerald-100/95">
                  Transkript, bölüm başlıkları, ses, tüm kanal ayarlarınız, logonuz, müzikleriniz ve yedeklenen YZ görselleri korunur.
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-emerald-100/85">
                  <li>Kinetik altyazı, Intro/Outro, fon müziği, gerçek SFX &amp; LLM/Colab tercihleri</li>
                  <li>⭐ Kendi Arşivim (media-library &amp; <code className="font-mono">_yz_arsiv</code>)</li>
                </ul>
              </div>

              <div className="rounded-md border border-amber-500/25 bg-amber-500/[0.07] p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">
                  🗑️ Silinecekler
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-amber-100/90">
                  <li>Mevcut Sahne Planı ve Zaman Çizelgesi (<code className="font-mono">timeline.json</code>)</li>
                  <li>
                    Aktif proje klasöründeki eski medyalar:{' '}
                    <code className="font-mono text-amber-200">
                      {projectSlug ? `projects/${projectSlug}/media/` : 'projects/<proje>/media/'}
                    </code>
                  </li>
                </ul>
              </div>

              {planMediaResetError && (
                <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {planMediaResetError}
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isResettingPlanMedia}
                onClick={() => setPlanMediaResetConfirmOpen(false)}
                className="rounded-md border border-white/[0.08] px-3.5 py-2 text-xs font-medium text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9] disabled:opacity-50"
              >
                Vazgeç
              </button>
              <button
                type="button"
                disabled={isResettingPlanMedia}
                onClick={() => void handlePerformPlanMediaReset()}
                className="rounded-md bg-amber-500 px-3.5 py-2 text-xs font-semibold text-[#0B0F17] hover:bg-amber-400 disabled:opacity-60"
              >
                {isResettingPlanMedia ? 'Sıfırlanıyor...' : '♻️ Plan & Medyayı Sıfırla'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean In-App Reset Confirmation Dialog (no window.confirm) */}
      {resetConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setResetConfirmOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-lg border border-white/[0.1] bg-[#131924] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-lg font-medium text-[#F1F5F9]">
              Her Şeyi Temizle
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              Transkript, sahne planı, seçme altyazılar, bölüm başlıkları ve zaman çizelgesi temizlenecek.
              Zoom hızı, altyazı/bölüm başlığı stilleri, akış &amp; medya tercihleri ve API ayarlarınız korunur.
              Devam etmek istiyor musunuz?
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetConfirmOpen(false)}
                className="rounded-md border border-white/[0.08] px-3.5 py-2 text-xs font-medium text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9]"
              >
                Vazgeç
              </button>
              <button
                type="button"
                onClick={handlePerformReset}
                className="rounded-md bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Temizle ve Sıfırla
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
