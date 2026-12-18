import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Link2,
  Loader2,
  Palette,
  Play,
  Rocket,
  Server,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  DialogueSubtitleEntry,
  EditorSettings,
  RealSfxConfig,
  SfxEvent,
  SfxLibraryStatusResponse,
  StudioFlowSettings,
  SubtitleStyleConfig,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  AiStudioBotImagePlatform,
  autoFillProjectStock,
  AutoFillStockResultItem,
  cancelProjectAutopilot,
  checkColabHealth,
  fetchAiStudioBotStatus,
  fetchProjectVideoJobs,
  fetchSfxLibraryStatus,
  FillMultiClipsResultItem,
  fillShortVideoMultiClips,
  generateVideoJobsApi,
  getAutopilotProgress,
  isFlashApprovalRequiredClientError,
  loadProjectTimeline,
  OmniVideoJobSpec,
  ProjectVideoJobsStatusResponse,
  renderProjectMotionGraphics,
  runProjectAiStudioBot,
  saveProjectTimeline,
  selectVideoDirectorScenesApi,
  stopProjectAiStudioBot,
  SyncedTimelineSceneInfo,
} from '../services/editorApi';
import {
  cleanAutopilotStatusLine,
  computeStepPercent,
  computeWeightedOverallProgress,
  estimateRemainingSecondsFromEma,
  evaluateAiStudioBotStepOutcome,
  evaluateOmniVideoStepOutcome,
  formatBackendProgressCounter,
  formatElapsedClock,
  formatEtaLabel,
  formatPerSceneProgressCounter,
  formatTurkishDuration,
  resolveMonotonicBackendStepProgress,
  updateEmaMs,
} from '../utils/autopilotProgress';
import {
  DEFAULT_MOTION_RENDER_CONCURRENCY,
  formatParallelRenderCounter,
  runParallelWorkerPool,
} from '../utils/parallelPool';
import {
  AutopilotPlan,
  AutopilotTask,
  AutopilotTaskId,
  buildAutopilotPlanWithOmni,
  resolveAutopilotOmniPolicy,
  computeAutopilotPlan,
  computeWorkflowSteps,
  createOmniVideoAutopilotTask,
} from '../utils/workflowGuide';
import {
  autoFixCriticalTiming,
  resolveSceneMediaType,
} from '../utils/timelineMath';
import {
  buildTimelineJson,
  generateChaptersAss,
} from '../utils/exportBundle';
import { matchRealSfxForScenes } from '../utils/sfxMatcher';
import {
  extractStockMetaTextFromScene,
  reconcilePlannedEffectsWithStockMeta,
} from '../utils/plannedEffects';
import { segmentsToSrt } from '../utils/mediaUtils';
import { motionSceneNeedsAiBackdrop } from '../utils/sceneMediaMeta';
import { logAction, logError, logWarn } from '../utils/clientLogger';
import { notifyError, notifySuccess, notifyWarning } from '../utils/soundNotifier';

export interface AutopilotModalProps {
  open: boolean;
  projectSlug: string;
  scenes: TimelineScene[];
  transcriptSegments: TranscriptSegment[];
  chapterTitles: ChapterTitleEntry[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  activeSubtitleSegments: TranscriptSegment[];
  audioFileName: string;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  subtitleSyncOffsetSec?: number;
  subtitleStyle: SubtitleStyleConfig;
  burnChapterTitles: boolean;
  chapterTitleStyle: ChapterTitleStyleConfig;
  sfxTrack: SfxEvent[];
  studioFlow: StudioFlowSettings;
  editorSettings: EditorSettings;
  uploadedImageFilenames: string[];
  onBatchUpdateScenes: (updater: (prev: TimelineScene[]) => TimelineScene[]) => void;
  onUpdateSettings: (next: EditorSettings) => void;
  onEnsureProjectSlug: (preferredName?: string) => Promise<string>;
  onMediaUpdated: () => void;
  onOpenRetouchModal: () => void;
  onProceedToFinalRender: () => void;
  onClose: () => void;
}

type AutopilotPhase =
  | 'checking_colab'
  | 'needs_colab'
  | 'flash_approval'
  | 'running'
  | 'stopped'
  | 'finished';
type StepRunStatus = 'pending' | 'running' | 'done' | 'skipped' | 'partial';
type BackendPolledTaskId = 'fetch_missing_stock' | 'fill_short_video_clips';

interface FlashApprovalPauseState {
  task: AutopilotTask;
  remainingTasks: AutopilotTask[];
  effectiveSettings: EditorSettings;
  errorMessage: string;
  details?: string;
  showColabUrlEditor: boolean;
}

interface StepLiveProgress {
  completed: number;
  total: number;
  percent: number;
  progressFraction: number;
  counterLabel: string;
  phaseLabel?: string;
  currentItem?: string;
  etaSeconds: number | null;
  startedAt: number;
}

interface LiveAutopilotStep {
  task: AutopilotTask;
  status: StepRunStatus;
  detail: string;
  progress?: StepLiveProgress;
}

function usesColabProvider(settings: EditorSettings): boolean {
  const provider = settings.llmProvider || 'gemini';
  return (
    provider === 'custom_openai' ||
    provider === 'custom_with_gemini_fallback' ||
    provider === 'gemini_with_custom_fallback'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function formatCompactActiveLine(raw: string | null | undefined): string {
  const base = cleanAutopilotStatusLine(raw);
  if (!base) return '';
  return base
    .replace(/^\[AIStudioBot\]\s*/i, '')
    .replace(/^(?:🎬|🎞️|⏳|💾|🔄|🛡️|⚠️)\s*/gu, '')
    .replace(/^\[Omni\s+Video(?:\s+\d+\/\d+)?\]\s*/i, '')
    .replace(/\s*\((?:image_to_video|text_to_video)\s*·[^)]*\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function mergeSyncedScenesFromDisk(
  currentScenes: TimelineScene[],
  syncedScenes: SyncedTimelineSceneInfo[]
): { nextScenes: TimelineScene[]; importedCount: number } {
  const byId = new Map(syncedScenes.filter((s) => s.id).map((s) => [String(s.id), s]));
  const byOrder = new Map(syncedScenes.map((s) => [s.orderNumber, s]));
  let importedCount = 0;

  const nextScenes = currentScenes.map((sc) => {
    const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
    if (!match) return sc;
    const mt = resolveSceneMediaType(sc);

    if (mt === 'motion_graphic') {
      let updated = sc;
      let changed = false;
      if (match.motionBackdropImagePath) {
        const prevSpec = updated.motionSpec || { template: 'parallax_stage', data: {} };
        const prevData = (prevSpec.data || {}) as Record<string, unknown>;
        if (
          prevData.imagePath !== match.motionBackdropImagePath ||
          prevData.needsAiBackdrop === true
        ) {
          updated = {
            ...updated,
            motionSpec: {
              ...prevSpec,
              data: {
                ...prevData,
                imagePath: match.motionBackdropImagePath,
                needsAiBackdrop: false,
              },
            },
          };
          changed = true;
        }
      }
      if (match.existsOnDisk && match.filename && match.filename.startsWith('media/')) {
        if (updated.status !== 'ready' || updated.motionSpec?.renderedPath !== match.filename) {
          const prevSpec = updated.motionSpec || { template: 'highlighter_doc' };
          updated = {
            ...updated,
            filename: match.filename,
            videoClips:
              Array.isArray(match.videoClips) && match.videoClips.length > 0
                ? match.videoClips
                : [{ path: match.filename }],
            motionSpec: {
              ...prevSpec,
              renderedPath: match.filename,
            },
            status: 'ready',
          };
          changed = true;
        }
      }
      const nextStale = Boolean(match.staleMotionBackdrop);
      if (Boolean(updated.staleMotionBackdrop) !== nextStale) {
        updated = {
          ...updated,
          staleMotionBackdrop: nextStale,
        };
        changed = true;
      }
      if (changed) importedCount += 1;
      return updated;
    }

    if (!match.existsOnDisk) return sc;

    const isDiskAiVideo =
      match.mediaType === 'ai_video' ||
      Boolean(match.filename && match.filename.startsWith('media/ai_video/'));

    if (isDiskAiVideo && match.filename && match.filename.startsWith('media/')) {
      if (mt !== 'ai_video' || sc.status !== 'ready' || sc.filename !== match.filename) {
        importedCount += 1;
        return {
          ...sc,
          mediaType: 'ai_video' as const,
          filename: match.filename,
          videoClips:
            Array.isArray(match.videoClips) && match.videoClips.length > 0
              ? match.videoClips
              : [{ path: match.filename }],
          status: 'ready' as const,
        };
      }
    } else if (mt === 'ai_image' && match.filename && match.filename.startsWith('media/')) {
      if (sc.status !== 'ready' || sc.filename !== match.filename) {
        importedCount += 1;
        return {
          ...sc,
          filename: match.filename,
          status: 'ready' as const,
        };
      }
    } else if (mt === 'ai_video' && match.filename && match.filename.startsWith('media/')) {
      if (sc.status !== 'ready' || sc.filename !== match.filename) {
        importedCount += 1;
        return {
          ...sc,
          filename: match.filename,
          videoClips:
            Array.isArray(match.videoClips) && match.videoClips.length > 0
              ? match.videoClips
              : [{ path: match.filename }],
          status: 'ready' as const,
        };
      }
    }

    return sc;
  });

  return { nextScenes, importedCount };
}

export const AutopilotModal: React.FC<AutopilotModalProps> = ({
  open,
  projectSlug,
  scenes,
  transcriptSegments,
  chapterTitles,
  selectiveSubtitles,
  activeSubtitleSegments,
  audioFileName,
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  subtitleSyncOffsetSec,
  subtitleStyle,
  burnChapterTitles,
  chapterTitleStyle,
  sfxTrack,
  studioFlow,
  editorSettings,
  uploadedImageFilenames,
  onBatchUpdateScenes,
  onUpdateSettings,
  onEnsureProjectSlug,
  onMediaUpdated,
  onOpenRetouchModal,
  onProceedToFinalRender,
  onClose,
}) => {
  const [phase, setPhase] = useState<AutopilotPhase>('checking_colab');
  const [liveSteps, setLiveSteps] = useState<LiveAutopilotStep[]>([]);
  const [alreadyDoneSummaries, setAlreadyDoneSummaries] = useState<string[]>([]);
  const [colabUrlInput, setColabUrlInput] = useState<string>(editorSettings.customLlmBaseUrl || '');
  const [colabError, setColabError] = useState<string | null>(null);
  const [isTestingColabInput, setIsTestingColabInput] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);
  const [usedColabInRun, setUsedColabInRun] = useState<boolean>(false);
  const [llmWorkCompletedNotice, setLlmWorkCompletedNotice] = useState<boolean>(false);
  const [omniQuotaBanner, setOmniQuotaBanner] = useState<string | null>(null);
  const [geminiFallbackNotice, setGeminiFallbackNotice] = useState<boolean>(false);
  const [runSummary, setRunSummary] = useState<string>('');
  const [hadErrorsOrPartial, setHadErrorsOrPartial] = useState<boolean>(false);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [runFinishedAt, setRunFinishedAt] = useState<number | null>(null);
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [activeBackendPollTask, setActiveBackendPollTask] = useState<BackendPolledTaskId | null>(null);
  const [flashApprovalState, setFlashApprovalState] = useState<FlashApprovalPauseState | null>(null);
  const [selectedImagePlatform, setSelectedImagePlatform] =
    useState<AiStudioBotImagePlatform>('aistudio');
  const aiVideoRatioPct = Math.max(0, Math.round(Number(studioFlow?.sceneRatios?.ai_video ?? 10) || 0));
  const initialOmniPolicy = resolveAutopilotOmniPolicy(studioFlow?.sceneRatios, scenes.length, false);
  const [includeOmniVideo, setIncludeOmniVideo] = useState<boolean>(false);
  const [showOmniSettings, setShowOmniSettings] = useState<boolean>(false);
  const [omniMaxClips, setOmniMaxClips] = useState<number>(
    initialOmniPolicy.allowed ? Math.max(5, initialOmniPolicy.recommendedMaxClips) : 6
  );
  const [omniDurationSec, setOmniDurationSec] = useState<number>(8);
  const [existingVideoJobs, setExistingVideoJobs] =
    useState<ProjectVideoJobsStatusResponse | null>(null);

  const effectiveOmniPolicy = resolveAutopilotOmniPolicy(
    studioFlow?.sceneRatios,
    scenes.length,
    includeOmniVideo
  );
  const selectedImagePlatformRef = useRef<AiStudioBotImagePlatform>('aistudio');
  selectedImagePlatformRef.current = selectedImagePlatform;
  const aiVideoRatioPctRef = useRef<number>(aiVideoRatioPct);
  aiVideoRatioPctRef.current = aiVideoRatioPct;
  const includeOmniVideoRef = useRef<boolean>(false);
  includeOmniVideoRef.current = effectiveOmniPolicy.effectiveIncludeOmni;
  const omniMaxClipsRef = useRef<number>(omniMaxClips);
  omniMaxClipsRef.current = omniMaxClips;
  const omniDurationSecRef = useRef<number>(8);
  omniDurationSecRef.current = omniDurationSec;

  // Strict v5.2.5 %0 Shield: whenever Settings sets ai_video === 0, immediately lock Omni off!
  useEffect(() => {
    if (aiVideoRatioPct <= 0) {
      setIncludeOmniVideo(false);
      setShowOmniSettings(false);
    } else if (scenes.length > 0) {
      const target = resolveAutopilotOmniPolicy(studioFlow?.sceneRatios, scenes.length).recommendedMaxClips;
      if (target >= 1 && target <= 10) {
        setOmniMaxClips(Math.max(1, target));
      }
    }
  }, [aiVideoRatioPct, scenes.length, studioFlow?.sceneRatios]);
  const existingVideoJobsRef = useRef<ProjectVideoJobsStatusResponse | null>(null);
  existingVideoJobsRef.current = existingVideoJobs;
  const latestScenesRef = useRef<TimelineScene[]>(scenes);
  latestScenesRef.current = scenes;
  const activeSlugRef = useRef<string>(projectSlug);
  activeSlugRef.current = projectSlug;
  const stopRequestedRef = useRef<boolean>(false);
  const isAiBotRunningRef = useRef<boolean>(false);
  const isParallelMotionRunningRef = useRef<boolean>(false);
  const activeStepAbortRef = useRef<AbortController | null>(null);
  const stopAbortTimerRef = useRef<number | null>(null);
  const runIdRef = useRef<number>(0);
  const sessionStartedRef = useRef<boolean>(false);
  const overallHighWaterPctRef = useRef<number>(0);

  const buildSnapshot = useCallback(
    (scenesOverride?: TimelineScene[]) => ({
      projectSlug: activeSlugRef.current,
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      scenes: scenesOverride ?? latestScenesRef.current,
      uploadedImageFilenames,
    }),
    [
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      uploadedImageFilenames,
    ]
  );

  const currentEvaluation = useMemo(
    () => computeWorkflowSteps(buildSnapshot(scenes)),
    [buildSnapshot, scenes]
  );

  const sfxLibraryCacheRef = useRef<SfxLibraryStatusResponse | null>(null);

  const buildCurrentTimelinePayload = useCallback(
    (scenesOverride: TimelineScene[], sfxStatusOverride?: SfxLibraryStatusResponse | null) => {
      const sfxStatus = sfxStatusOverride ?? sfxLibraryCacheRef.current;
      let realSfxConfig: RealSfxConfig | undefined;
      if (studioFlow.enableRealSfx !== false && sfxStatus && sfxStatus.readyCategories > 0) {
        const events = matchRealSfxForScenes(scenesOverride, sfxStatus.categories, {
          userDefaults: sfxStatus.userDefaults,
          strictPlannedOnly: true,
        });
        if (events.length > 0) {
          realSfxConfig = {
            enabled: true,
            masterDb:
              typeof studioFlow.realSfxMasterDb === 'number' &&
              Number.isFinite(studioFlow.realSfxMasterDb)
                ? studioFlow.realSfxMasterDb
                : -14,
            events,
          };
        }
      }
      return buildTimelineJson(
        audioFileName || 'anlatim.mp3',
        totalAudioDuration,
        zoomSpeedPerSec,
        scenesOverride,
        burnSubtitles && activeSubtitleSegments.length > 0,
        subtitleStyle,
        burnChapterTitles && chapterTitles.length > 0,
        chapterTitles,
        chapterTitleStyle,
        sfxTrack,
        studioFlow,
        'off',
        false,
        undefined,
        realSfxConfig,
        true,
        'subtle',
        true,
        true,
        undefined,
        undefined,
        undefined,
        subtitleSyncOffsetSec
      );
    },
    [
      audioFileName,
      totalAudioDuration,
      zoomSpeedPerSec,
      burnSubtitles,
      subtitleSyncOffsetSec,
      activeSubtitleSegments.length,
      subtitleStyle,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow,
    ]
  );

  const persistTimelineSnapshot = useCallback(
    async (slug: string, nextScenes: TimelineScene[], reason: string) => {
      try {
        if (!sfxLibraryCacheRef.current && studioFlow.enableRealSfx !== false) {
          sfxLibraryCacheRef.current = await fetchSfxLibraryStatus().catch(() => null);
        }
        const timelinePayload = buildCurrentTimelinePayload(
          nextScenes,
          sfxLibraryCacheRef.current
        );
        const subtitlesSrt =
          burnSubtitles && activeSubtitleSegments.length > 0
            ? segmentsToSrt(activeSubtitleSegments)
            : null;
        const chaptersAss =
          burnChapterTitles && chapterTitles.length > 0
            ? generateChaptersAss(chapterTitles, chapterTitleStyle)
            : null;
        await saveProjectTimeline(slug, {
          timeline: timelinePayload,
          subtitlesSrt,
          chaptersAss,
        });
        logAction('Otopilot', `timeline.json kaydedildi (${reason})`, {
          projectSlug: slug,
          sceneCount: nextScenes.length,
        });
      } catch (err) {
        logWarn('Otopilot', `Ara timeline.json kaydı atlandı (${reason})`, {
          projectSlug: slug,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [
      buildCurrentTimelinePayload,
      burnSubtitles,
      activeSubtitleSegments,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
    ]
  );

  const commitScenes = useCallback(
    (nextScenes: TimelineScene[]) => {
      latestScenesRef.current = nextScenes;
      onBatchUpdateScenes(() => nextScenes);
      onMediaUpdated();
    },
    [onBatchUpdateScenes, onMediaUpdated]
  );

  const updateStepState = useCallback(
    (
      taskId: AutopilotTaskId,
      status: StepRunStatus,
      detail: string,
      progressOverride?: StepLiveProgress | null
    ) => {
      setLiveSteps((prev) =>
        prev.map((item) => {
          if (item.task.id !== taskId) return item;
          let nextProgress = item.progress;
          if (progressOverride === null) {
            nextProgress = undefined;
          } else if (progressOverride !== undefined) {
            nextProgress = progressOverride;
          } else if (status === 'done') {
            const total = item.progress?.total ?? item.task.count;
            nextProgress = {
              completed: total,
              total,
              percent: 100,
              progressFraction: 1,
              counterLabel: item.progress?.counterLabel || `%100`,
              phaseLabel: item.progress?.phaseLabel,
              currentItem: item.progress?.currentItem,
              etaSeconds: 0,
              startedAt: item.progress?.startedAt ?? Date.now(),
            };
          }
          return {
            ...item,
            status,
            detail,
            ...(nextProgress ? { progress: nextProgress } : {}),
          };
        })
      );
    },
    []
  );

  const updateStepProgress = useCallback(
    (
      taskId: AutopilotTaskId,
      updater: (prev: StepLiveProgress | undefined, task: AutopilotTask) => StepLiveProgress
    ) => {
      setLiveSteps((prev) =>
        prev.map((item) =>
          item.task.id === taskId
            ? { ...item, progress: updater(item.progress, item.task) }
            : item
        )
      );
    },
    []
  );

  const applyAutoFillResults = useCallback(
    (resultItems: AutoFillStockResultItem[]): TimelineScene[] => {
      if (resultItems.length === 0) return latestScenesRef.current;
      const resultById = new Map(resultItems.map((r) => [r.sceneId, r]));
      const nextScenes = latestScenesRef.current.map((sc) => {
        const match = resultById.get(sc.id);
        if (!match) return sc;
        if (match.convertedToAi) {
          if (match.convertedMediaType === 'motion_graphic') {
            const nextSpec = match.convertedMotionSpec || {
              template: 'parallax_stage' as const,
              data: {
                title: sc.cleanTitle,
                subtitle: sc.era || '',
                visualPrompt: match.convertedImagePrompt || sc.imagePrompt || '',
                needsAiBackdrop: true,
              },
            };
            return {
              ...sc,
              mediaType: 'motion_graphic' as const,
              filename: '',
              videoClips: [],
              imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
              motionSpec: nextSpec,
              status: 'pending' as const,
            };
          }
          return {
            ...sc,
            mediaType: 'ai_image' as const,
            filename: '',
            videoClips: [],
            imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
            status: 'pending' as const,
          };
        }
        if (match.mediaType === 'motion_graphic') {
          if (!match.motionBackdropImagePath && !match.motionNeedsAiBackdrop) return sc;
          const prevSpec = sc.motionSpec || { template: 'parallax_stage' as const, data: {} };
          const prevData = (prevSpec.data || {}) as Record<string, unknown>;
          return {
            ...sc,
            motionSpec: {
              ...prevSpec,
              data: {
                ...prevData,
                ...(match.motionBackdropImagePath
                  ? { imagePath: match.motionBackdropImagePath, needsAiBackdrop: false }
                  : { needsAiBackdrop: true }),
              },
            },
          };
        }
        if (!match.ok) return sc;
        const mergeStockReconciled = (baseScene: TimelineScene): TimelineScene => {
          const withServerFields: TimelineScene = {
            ...baseScene,
            ...(Array.isArray(match.atmosphereFxLayers)
              ? { atmosphereFxLayers: match.atmosphereFxLayers as TimelineScene['atmosphereFxLayers'] }
              : {}),
            ...(typeof match.atmosphereFxOverride === 'string'
              ? { atmosphereFxOverride: match.atmosphereFxOverride as TimelineScene['atmosphereFxOverride'] }
              : {}),
            ...(match.customSfx !== undefined ? { customSfx: match.customSfx } : {}),
            ...(Array.isArray(match.extraSfx) ? { extraSfx: match.extraSfx } : {}),
            ...(match.sfxVolumeDb !== undefined ? { sfxVolumeDb: match.sfxVolumeDb } : {}),
            ...(typeof match.muteAutoSfx === 'boolean' ? { muteAutoSfx: match.muteAutoSfx } : {}),
            ...(typeof match.sfxLocked === 'boolean' ? { sfxLocked: match.sfxLocked } : {}),
            ...(Array.isArray(match.plannedVisualFx)
              ? { plannedVisualFx: match.plannedVisualFx as TimelineScene['plannedVisualFx'] }
              : {}),
            ...(Array.isArray(match.plannedSfx) ? { plannedSfx: match.plannedSfx } : {}),
          };
          const metaText = extractStockMetaTextFromScene(
            withServerFields as unknown as Record<string, unknown>
          );
          return metaText
            ? reconcilePlannedEffectsWithStockMeta(
                withServerFields as unknown as Record<string, unknown>,
                metaText
              ) as unknown as TimelineScene
            : withServerFields;
        };
        if (match.mediaType === 'stock_video') {
          return mergeStockReconciled({
            ...sc,
            filename: match.filename || sc.filename,
            videoClips: match.videoClips || sc.videoClips,
            ...(match.candidatesUsed && match.candidatesUsed.length > 0
              ? { candidatesUsed: match.candidatesUsed }
              : {}),
            status: 'ready' as const,
            clipBudgetChecked: undefined,
          });
        }
        return mergeStockReconciled({
          ...sc,
          filename: match.filename || sc.filename,
          ...(match.candidatesUsed && match.candidatesUsed.length > 0
            ? { candidatesUsed: match.candidatesUsed }
            : {}),
          status: 'ready' as const,
        });
      });
      commitScenes(nextScenes);
      return nextScenes;
    },
    [commitScenes]
  );

  const applyMultiClipResults = useCallback(
    (
      resultItems: FillMultiClipsResultItem[],
      targetIds?: Set<string>,
      markUnmatchedChecked = true
    ): TimelineScene[] => {
      if (resultItems.length === 0 && !markUnmatchedChecked) return latestScenesRef.current;
      const resultById = new Map(resultItems.map((r) => [r.sceneId, r]));
      const resultByOrder = new Map(resultItems.map((r) => [r.orderNumber, r]));

      const nextScenes = latestScenesRef.current.map((sc) => {
        const match = resultById.get(sc.id) || resultByOrder.get(sc.orderNumber);
        if (match) {
          if (match.convertedToLivingPhoto && match.convertedMotionSpec) {
            return {
              ...sc,
              mediaType: 'motion_graphic' as const,
              filename: '',
              videoClips: [],
              imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
              motionSpec: match.convertedMotionSpec,
              status: 'pending' as const,
              clipBudgetChecked: undefined,
            };
          }
          const nextClips =
            match.videoClips && match.videoClips.length > 0 ? match.videoClips : sc.videoClips;
          const stillShort =
            match.addedCount === 0 ||
            match.newTotalDurationSec < (sc.durationSec || match.sceneDurationSec) * 0.78;
          return {
            ...sc,
            filename: sc.filename || (nextClips && nextClips[0]?.path) || sc.filename,
            videoClips: nextClips,
            status: 'ready' as const,
            ...(stillShort ? { clipBudgetChecked: true } : { clipBudgetChecked: undefined }),
          };
        }
        if (markUnmatchedChecked && targetIds?.has(sc.id)) {
          return {
            ...sc,
            clipBudgetChecked: true,
          };
        }
        return sc;
      });

      commitScenes(nextScenes);
      return nextScenes;
    },
    [commitScenes]
  );

  const runAutopilotPipeline = useCallback(
    async (
      effectiveSettings: EditorSettings,
      initialPlan: AutopilotPlan,
      resumeOptions?: { allowFlashForFirstTask?: boolean }
    ) => {
      const myRunId = ++runIdRef.current;
      const startedAtNow = Date.now();
      overallHighWaterPctRef.current = 0;
      stopRequestedRef.current = false;
      setIsStopping(false);
      setFlashApprovalState(null);
      setHadErrorsOrPartial(false);
      setLlmWorkCompletedNotice(false);
      setOmniQuotaBanner(null);
      setRunStartedAt(startedAtNow);
      setRunFinishedAt(null);
      setClockNowMs(startedAtNow);
      setActiveBackendPollTask(null);
      setPhase('running');

      const queue: LiveAutopilotStep[] = initialPlan.tasks.map((task) => ({
        task,
        status: 'pending',
        detail: `${task.unitLabel} · ${task.engineLabel}`,
      }));
      setLiveSteps(queue);
      setAlreadyDoneSummaries(initialPlan.alreadyDoneSummaries);

      let slug = activeSlugRef.current;
      try {
        if (!slug) {
          slug = await onEnsureProjectSlug();
          activeSlugRef.current = slug;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Proje klasörü hazırlanamadı.';
        setRunSummary(msg);
        setHadErrorsOrPartial(true);
        setRunFinishedAt(Date.now());
        setPhase('finished');
        return;
      }

      logAction(
        'Otopilot',
        `Otonom Otopilot başlatıldı (${initialPlan.tasks.length} görev: ${initialPlan.tasks
          .map((t) => t.id)
          .join(', ')})`,
        {
          projectSlug: slug,
          sceneCount: latestScenesRef.current.length,
          llmProvider: effectiveSettings.llmProvider || 'gemini',
          ...(resumeOptions?.allowFlashForFirstTask ? { allowFlashForFirstTask: true } : {}),
        }
      );

      let anyPartialOrErr = false;
      let completedStepsCount = 0;
      let colabTouched = false;
      let anyLlmTaskRan = false;
      let allowFlashForNextTask = resumeOptions?.allowFlashForFirstTask === true;
      const executedIds = new Set<AutopilotTaskId>();

      const buildSerializedScenesForVideoDirector = () =>
        latestScenesRef.current.map((sc, idx) => {
          const extra = sc as unknown as {
            title?: string;
            imagePath?: string;
            visualDescription?: string;
            isChapterStart?: boolean;
            chapterTitle?: string;
          };
          return {
            id: sc.id,
            orderNumber: sc.orderNumber ?? idx + 1,
            title: extra.title || sc.cleanTitle,
            cleanTitle: sc.cleanTitle,
            text: sc.matchedExcerpt || sc.transcriptSnippet || '',
            matchedExcerpt: sc.matchedExcerpt || sc.transcriptSnippet || '',
            visualDescription: extra.visualDescription || '',
            startSec: sc.startSec,
            endSec: sc.endSec,
            durationSec: sc.durationSec,
            mediaType: sc.mediaType,
            motionSpec: sc.motionSpec,
            filename: sc.filename,
            imagePath: extra.imagePath,
            imagePrompt: sc.imagePrompt,
            videoClips: sc.videoClips,
            isChapterStart: extra.isChapterStart,
            chapterTitle: extra.chapterTitle,
            era: sc.era,
          };
        });

      // Maintain dynamic list of tasks so newly created living_photo animations can be picked up automatically
      const pendingTasks: AutopilotTask[] = [...initialPlan.tasks];

      const maybeAppendFollowUpTasks = (afterTaskId: AutopilotTaskId) => {
        if (afterTaskId !== 'fetch_missing_stock' && afterTaskId !== 'fill_short_video_clips') {
          return;
        }
        const refreshedPlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
        const followUpIds: AutopilotTaskId[] = [
          'generate_missing_ai_images',
          'render_missing_animations',
        ];
        for (const fid of followUpIds) {
          if (executedIds.has(fid)) continue;
          const existingIdx = pendingTasks.findIndex((t) => t.id === fid);
          const refreshedTask = refreshedPlan.tasks.find((t) => t.id === fid);
          if (refreshedTask && existingIdx === -1) {
            const omniIdx = pendingTasks.findIndex((t) => t.id === 'generate_omni_videos');
            if (omniIdx >= 0) {
              pendingTasks.splice(omniIdx, 0, refreshedTask);
            } else {
              pendingTasks.push(refreshedTask);
            }
            setLiveSteps((prev) => {
              const newEntry: LiveAutopilotStep = {
                task: refreshedTask,
                status: 'pending',
                detail: `Dönüşüm sonrası eklendi · ${refreshedTask.unitLabel}`,
              };
              const prevOmniIdx = prev.findIndex((st) => st.task.id === 'generate_omni_videos');
              if (prevOmniIdx >= 0) {
                return [...prev.slice(0, prevOmniIdx), newEntry, ...prev.slice(prevOmniIdx)];
              }
              return [...prev, newEntry];
            });
          } else if (refreshedTask && existingIdx >= 0) {
            pendingTasks[existingIdx] = refreshedTask;
            setLiveSteps((prev) =>
              prev.map((st) =>
                st.task.id === fid && st.status === 'pending'
                  ? { ...st, task: refreshedTask, detail: `${refreshedTask.unitLabel} · ${refreshedTask.engineLabel}` }
                  : st
              )
            );
          }
        }
      };

      while (pendingTasks.length > 0) {
        if (runIdRef.current !== myRunId) return;
        if (stopRequestedRef.current) break;

        const task = pendingTasks.shift()!;
        const allowFlashForThisTask = allowFlashForNextTask;
        // Strictly one-shot: never leak Flash approval into subsequent tasks!
        allowFlashForNextTask = false;
        executedIds.add(task.id);

        if (task.needsLlm) {
          anyLlmTaskRan = true;
          if (usesColabProvider(effectiveSettings)) {
            colabTouched = true;
            setUsedColabInRun(true);
          }
        }

        const stepStartedAt = Date.now();
        const initialCounterLabel =
          task.id === 'prepare_omni_video_jobs'
            ? `0 / ${Math.max(1, task.count)} sahne · %0`
            : task.id === 'fetch_missing_stock' || task.id === 'fill_short_video_clips'
              ? formatBackendProgressCounter({ completed: 0, total: task.count })
              : task.id === 'generate_missing_ai_images'
                ? formatPerSceneProgressCounter(0, task.count, 'görsel')
                : task.id === 'generate_omni_videos'
                  ? formatPerSceneProgressCounter(0, task.count, 'video')
                  : task.id === 'render_missing_animations'
                    ? formatParallelRenderCounter(0, task.count, DEFAULT_MOTION_RENDER_CONCURRENCY)
                    : `0 / ${Math.max(1, task.count)} · %0`;

        updateStepState(
          task.id,
          'running',
          `Çalışıyor... (${allowFlashForThisTask ? `${task.engineLabel} · Tek Adım Flash İzinli` : task.engineLabel})`,
          {
            completed: 0,
            total: task.count,
            percent: 0,
            progressFraction: 0,
            counterLabel: initialCounterLabel,
            etaSeconds: null,
            startedAt: stepStartedAt,
          }
        );
        logAction('Otopilot', `Adım başladı: ${task.title}`, {
          projectSlug: slug,
          taskId: task.id,
          count: task.count,
          ...(allowFlashForThisTask ? { allowFlashFallback: true } : {}),
        });

        try {
          // STEP 0 (v4.9.0 LLM-First): Prepare Omni video_jobs.json BEFORE image/media downloads so Colab can close in ~20s!
          if (task.id === 'prepare_omni_video_jobs') {
            if (!includeOmniVideoRef.current || aiVideoRatioPctRef.current <= 0) {
              updateStepState(
                task.id,
                'skipped',
                aiVideoRatioPctRef.current <= 0
                  ? "Ayarlar'da YZ Video %0 seçili olduğu için Omni prompt hazırlığı engellendi."
                  : 'Omni AI video seçeneği kapatıldığı için prompt hazırlığı atlandı.'
              );
              continue;
            }

            const targetMaxClips = Math.max(
              5,
              Math.min(10, Math.round(omniMaxClipsRef.current || 8))
            );
            const targetDurationSec = Math.max(
              5,
              Math.min(15, Math.round(omniDurationSecRef.current || 8))
            );
            const existingOnDisk = await fetchProjectVideoJobs(slug);
            if (runIdRef.current !== myRunId) return;

            if (existingOnDisk?.exists && existingOnDisk.jobs.length > 0 && existingOnDisk.pendingCount > 0) {
              setExistingVideoJobs(existingOnDisk);
              existingVideoJobsRef.current = existingOnDisk;
              updateStepState(
                task.id,
                'done',
                `Mevcut video_jobs.json hazır (${existingOnDisk.pendingCount} bekleyen sahne) — tekrar LLM çağrılmadı.`
              );
              completedStepsCount += 1;
              if (!pendingTasks.some((t) => t.needsLlm)) {
                setLlmWorkCompletedNotice(true);
              }
            } else {
              const serializedScenes = buildSerializedScenesForVideoDirector();
              updateStepState(
                task.id,
                'running',
                `En iyi ${targetMaxClips} altın sahne seçiliyor (0 Kota)...`,
                {
                  completed: 0,
                  total: targetMaxClips,
                  percent: 15,
                  progressFraction: 0.15,
                  phaseLabel: '1/2 Altın Sahne Seçimi',
                  counterLabel: `0 / ${targetMaxClips} sahne · %15`,
                  etaSeconds: 20,
                  startedAt: stepStartedAt,
                }
              );

              const selectRes = await selectVideoDirectorScenesApi({
                projectSlug: slug,
                scenes: serializedScenes,
                maxClips: targetMaxClips,
                defaultDurationSec: targetDurationSec,
              });
              if (runIdRef.current !== myRunId) return;

              if (selectRes.selectedScenes.length === 0) {
                updateStepState(
                  task.id,
                  'skipped',
                  'Videoya çevrilebilecek uygun altın sahne bulunamadı.'
                );
                if (!pendingTasks.some((t) => t.needsLlm)) {
                  setLlmWorkCompletedNotice(true);
                }
                continue;
              }

              updateStepState(
                task.id,
                'running',
                `${selectRes.selectedScenes.length} altın sahne için video_jobs.json üretiliyor (~20 sn)...`,
                {
                  completed: 0,
                  total: selectRes.selectedScenes.length,
                  percent: 45,
                  progressFraction: 0.45,
                  phaseLabel: '2/2 video_jobs.json (LLM)',
                  counterLabel: `${selectRes.selectedScenes.length} altın sahne · %45`,
                  etaSeconds: 15,
                  startedAt: stepStartedAt,
                }
              );

              const genRes = await generateVideoJobsApi(
                {
                  projectSlug: slug,
                  projectTitle: slug,
                  scenes: serializedScenes,
                  maxClips: targetMaxClips,
                  defaultDurationSec: targetDurationSec,
                },
                effectiveSettings
              );
              if (runIdRef.current !== myRunId) return;

              const refreshedDisk = await fetchProjectVideoJobs(slug);
              if (runIdRef.current !== myRunId) return;
              if (refreshedDisk) {
                setExistingVideoJobs(refreshedDisk);
                existingVideoJobsRef.current = refreshedDisk;
              }

              updateStepState(
                task.id,
                'done',
                `${genRes.jobs.length} altın sahne için video_jobs.json üretildi (${genRes.modelUsed}) — görseller ve videolar 0-LLM ile devam edecek.`
              );
              completedStepsCount += 1;

              // Immediately notify user that Colab can be safely closed if no more LLM tasks remain!
              if (!pendingTasks.some((t) => t.needsLlm)) {
                setLlmWorkCompletedNotice(true);
              }
            }
          }

          // STEP 1: 0-AI Local Critical Timing Fix
          else if (task.id === 'fix_timing') {
            const fixed = autoFixCriticalTiming(
              latestScenesRef.current,
              transcriptSegments,
              totalAudioDuration,
              zoomSpeedPerSec,
              studioFlow.transitionDurationSec
            );
            commitScenes(fixed.scenes);
            await persistTimelineSnapshot(slug, fixed.scenes, 'Oto-Senkron');
            updateStepState(task.id, 'done', fixed.summary);
            completedStepsCount += 1;
          }

          // STEP 2: Auto-fill missing stock_video / stock_image scenes
          else if (task.id === 'fetch_missing_stock') {
            const stepAbortCtrl = new AbortController();
            activeStepAbortRef.current = stepAbortCtrl;
            setActiveBackendPollTask('fetch_missing_stock');
            let res: Awaited<ReturnType<typeof autoFillProjectStock>>;
            try {
              res = await autoFillProjectStock(
                slug,
                latestScenesRef.current,
                studioFlow,
                effectiveSettings,
                {
                  signal: stepAbortCtrl.signal,
                  ...(allowFlashForThisTask ? { allowFlashFallback: true } : {}),
                }
              );
            } finally {
              if (activeStepAbortRef.current === stepAbortCtrl) {
                activeStepAbortRef.current = null;
              }
              setActiveBackendPollTask(null);
            }
            if (runIdRef.current !== myRunId) return;

            const nextScenes = applyAutoFillResults(res.results);
            await persistTimelineSnapshot(slug, nextScenes, 'Doğal Medya Doldurma');

            if (res.cancelled || stopRequestedRef.current) {
              stopRequestedRef.current = true;
              updateStepState(
                task.id,
                'partial',
                '⏹️ Durduruldu — o ana kadarki ilerleme kaydedildi.'
              );
              break;
            }

            const summaryMsg =
              res.summaryText ||
              `${res.filledCount} doğal medya eşleştirildi${res.failedCount > 0 ? `, ${res.failedCount} eşleşmedi` : ''}.`;
            if (res.failedCount > 0) {
              anyPartialOrErr = true;
              updateStepState(task.id, 'partial', summaryMsg);
            } else {
              updateStepState(task.id, 'done', summaryMsg);
            }
            completedStepsCount += 1;
            maybeAppendFollowUpTasks('fetch_missing_stock');
          }

          // STEP 3: Fill short stock_video scenes with 2nd / 3rd clips (+ clipBudgetChecked infinite-loop protection)
          else if (task.id === 'fill_short_video_clips') {
            const targetIds = new Set(task.sceneIds);
            const stepAbortCtrl = new AbortController();
            activeStepAbortRef.current = stepAbortCtrl;
            setActiveBackendPollTask('fill_short_video_clips');
            let res: Awaited<ReturnType<typeof fillShortVideoMultiClips>>;
            try {
              res = await fillShortVideoMultiClips(
                slug,
                latestScenesRef.current,
                studioFlow,
                effectiveSettings,
                {
                  skipBudgetChecked: true,
                  signal: stepAbortCtrl.signal,
                  ...(allowFlashForThisTask ? { allowFlashFallback: true } : {}),
                }
              );
            } finally {
              if (activeStepAbortRef.current === stepAbortCtrl) {
                activeStepAbortRef.current = null;
              }
              setActiveBackendPollTask(null);
            }
            if (runIdRef.current !== myRunId) return;

            const wasCancelled = Boolean(res.cancelled || stopRequestedRef.current);
            const nextScenes = applyMultiClipResults(
              res.results,
              targetIds,
              !wasCancelled
            );
            await persistTimelineSnapshot(slug, nextScenes, 'Kısa Video 2./3. Klip');

            if (wasCancelled) {
              stopRequestedRef.current = true;
              updateStepState(
                task.id,
                'partial',
                '⏹️ Durduruldu — o ana kadarki ilerleme kaydedildi.'
              );
              break;
            }

            const checkedUnmatched = Math.max(
              0,
              res.shortScenesCount - res.updatedCount
            );
            const detailMsg = res.summaryText
              ? `${res.summaryText}${checkedUnmatched > 0 ? ` · ${checkedUnmatched} sahne 0-loop slow-mo korumalı işaretlendi` : ''}.`
              : res.updatedCount > 0
                ? `${res.updatedCount}/${res.shortScenesCount} sahneye ${res.addedClipsCount} ek klip eklendi${checkedUnmatched > 0 ? `, ${checkedUnmatched} sahne kontrol edildi` : ''}.`
                : `${res.shortScenesCount || task.count} kısa sahne kontrol edildi (arşivde tekrarsız ek klip yok, 0-loop korumalı işaretlendi).`;

            updateStepState(task.id, 'done', detailMsg);
            completedStepsCount += 1;
            maybeAppendFollowUpTasks('fill_short_video_clips');
          }

          // STEP 4: Generate missing ai_image & motion needsAiBackdrop via AIStudioBot
          else if (task.id === 'generate_missing_ai_images') {
            // 4a. First sync already-generated disk files so we don't regenerate existing images
            updateStepState(task.id, 'running', 'Diskteki mevcut YZ görselleri kontrol ediliyor...');
            try {
              const diskRes = await loadProjectTimeline(slug);
              if (diskRes.exists && diskRes.syncedScenes.length > 0) {
                const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                  latestScenesRef.current,
                  diskRes.syncedScenes
                );
                if (importedCount > 0) {
                  commitScenes(nextScenes);
                }
              }
            } catch {
              // non-fatal
            }

            // Re-check if any ai_image or needsAiBackdrop still missing after disk sync
            const postSyncPlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
            const stillNeeded = postSyncPlan.tasks.find((t) => t.id === 'generate_missing_ai_images');

            if (!stillNeeded || stillNeeded.count === 0) {
              await persistTimelineSnapshot(slug, latestScenesRef.current, 'YZ Görsel Disk Senkronu');
              updateStepState(task.id, 'done', 'Eksik YZ görselleri diskten senkronize edildi.');
              completedStepsCount += 1;
            } else {
              const timelinePayload = buildCurrentTimelinePayload(latestScenesRef.current);
              const subtitlesSrt =
                burnSubtitles && activeSubtitleSegments.length > 0
                  ? segmentsToSrt(activeSubtitleSegments)
                  : null;
              const chaptersAss =
                burnChapterTitles && chapterTitles.length > 0
                  ? generateChaptersAss(chapterTitles, chapterTitleStyle)
                  : null;

              const aiImageTotal = Math.max(1, stillNeeded.count);
              const aiBotStartedAt = Date.now();
              let aiImageEmaMs: number | null = null;
              let lastProducedAt = aiBotStartedAt;

              updateStepState(
                task.id,
                'running',
                `AIStudioBot başlatılıyor (${aiImageTotal} görsel)...`,
                {
                  completed: 0,
                  total: aiImageTotal,
                  percent: 0,
                  progressFraction: 0,
                  counterLabel: formatPerSceneProgressCounter(0, aiImageTotal, 'görsel'),
                  etaSeconds: null,
                  startedAt: stepStartedAt,
                }
              );

              isAiBotRunningRef.current = true;
              try {
                const chosenImagePlatform = selectedImagePlatformRef.current;
                await runProjectAiStudioBot(slug, {
                  task: 'images',
                  imagePlatform: chosenImagePlatform,
                  videoModel: 'omni',
                  autoCloseChrome: true,
                  timeline: timelinePayload,
                  subtitlesSrt,
                  chaptersAss,
                });

                let lastSyncedProduced = 0;
                let finalStatus: 'done' | 'error' | 'stopped' = 'done';
                let finalErr: string | null = null;
                let finalBotFallbackUsed = false;
                let finalJobReadyCount: number | null = null;
                let finalJobTotalCount: number | null = null;
                let finalJobMissingCount: number | null = null;

                while (true) {
                  if (runIdRef.current !== myRunId) return;
                  if (stopRequestedRef.current) {
                    try {
                      await stopProjectAiStudioBot(slug);
                    } catch {
                      // ignore
                    }
                    finalStatus = 'stopped';
                    break;
                  }

                  await sleep(2500);
                  if (runIdRef.current !== myRunId) return;

                  try {
                    const statusRes = await fetchAiStudioBotStatus(slug);
                    const job = statusRes.job;
                    if (job.fallbackUsed) {
                      finalBotFallbackUsed = true;
                    }
                    if (typeof job.readyCount === 'number') finalJobReadyCount = job.readyCount;
                    if (typeof job.totalCount === 'number') finalJobTotalCount = job.totalCount;
                    if (typeof job.missingCount === 'number') finalJobMissingCount = job.missingCount;
                    const produced =
                      (job.generatedImagesCount || 0) + (job.generatedVideosCount || 0);

                    const rawLiveLine =
                      job.activeSceneLine ||
                      job.currentStage ||
                      `AIStudioBot çalışıyor (${produced} görsel üretildi)...`;
                    const liveLine = cleanAutopilotStatusLine(rawLiveLine);

                    if (produced > lastSyncedProduced) {
                      const nowTs = Date.now();
                      const delta = produced - lastSyncedProduced;
                      const sampleMs = Math.max(500, (nowTs - lastProducedAt) / delta);
                      aiImageEmaMs = updateEmaMs(aiImageEmaMs, sampleMs);
                      lastProducedAt = nowTs;
                    }

                    const clampedProduced = Math.min(aiImageTotal, produced);
                    const pct = computeStepPercent(clampedProduced, aiImageTotal);
                    const etaSeconds = estimateRemainingSecondsFromEma(
                      aiImageEmaMs,
                      Math.max(0, aiImageTotal - clampedProduced)
                    );

                    updateStepState(
                      task.id,
                      'running',
                      liveLine,
                      {
                        completed: clampedProduced,
                        total: aiImageTotal,
                        percent: pct,
                        progressFraction: aiImageTotal > 0 ? clampedProduced / aiImageTotal : 0,
                        counterLabel: formatPerSceneProgressCounter(
                          clampedProduced,
                          aiImageTotal,
                          'görsel'
                        ),
                        currentItem: liveLine,
                        etaSeconds,
                        startedAt: stepStartedAt,
                      }
                    );

                    if (produced > lastSyncedProduced) {
                      lastSyncedProduced = produced;
                      try {
                        const synced = await loadProjectTimeline(slug);
                        if (synced.exists && synced.syncedScenes.length > 0) {
                          const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                            latestScenesRef.current,
                            synced.syncedScenes
                          );
                          if (importedCount > 0) {
                            commitScenes(nextScenes);
                          }
                        }
                      } catch {
                        // non-fatal live sync error
                      }
                    }

                    if (job.status === 'done' || job.status === 'error' || job.status === 'stopped') {
                      finalStatus = job.status;
                      finalErr = job.error;
                      break;
                    }
                  } catch {
                    // transient polling hiccup
                  }
                }

                // Final disk sync & timeline save
                try {
                  const finalDisk = await loadProjectTimeline(slug);
                  if (finalDisk.exists && finalDisk.syncedScenes.length > 0) {
                    const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                      latestScenesRef.current,
                      finalDisk.syncedScenes
                    );
                    if (importedCount > 0) {
                      commitScenes(nextScenes);
                    }
                  }
                } catch {
                  // non-fatal
                }
                await persistTimelineSnapshot(slug, latestScenesRef.current, 'AIStudioBot Senkronu');

                // Dürüst durum kontrolü: disk senkronu sonrası gerçekten kaç YZ görseli hâlâ eksik?
                const postBotPlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
                const remainingAiTask = postBotPlan.tasks.find(
                  (t) => t.id === 'generate_missing_ai_images'
                );
                const remainingMissingCount = remainingAiTask?.count ?? 0;

                const botOutcome = evaluateAiStudioBotStepOutcome({
                  finalStatus,
                  finalError: finalErr,
                  initialMissingCount: aiImageTotal,
                  remainingMissingCount,
                  producedCount: lastSyncedProduced,
                  fallbackUsed: finalBotFallbackUsed,
                  jobReadyCount: finalJobReadyCount,
                  jobTotalCount: finalJobTotalCount,
                  jobMissingCount: finalJobMissingCount,
                });

                if (finalStatus === 'stopped') {
                  updateStepState(task.id, botOutcome.stepStatus, botOutcome.detail);
                  break;
                } else if (botOutcome.isPartialOrError) {
                  anyPartialOrErr = true;
                  updateStepState(task.id, botOutcome.stepStatus, botOutcome.detail);
                } else {
                  updateStepState(task.id, botOutcome.stepStatus, botOutcome.detail);
                  completedStepsCount += 1;
                }
              } finally {
                isAiBotRunningRef.current = false;
              }
            }
          }

          // STEP 5: Render missing motion_graphic animations locally with 3x parallel worker pool
          else if (task.id === 'render_missing_animations') {
            await persistTimelineSnapshot(slug, latestScenesRef.current, 'Animasyon Render Öncesi');

            // Quickly sync already-rendered MP4s on disk
            try {
              const diskRes = await loadProjectTimeline(slug);
              if (diskRes.exists && diskRes.syncedScenes.length > 0) {
                const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                  latestScenesRef.current,
                  diskRes.syncedScenes
                );
                if (importedCount > 0) {
                  commitScenes(nextScenes);
                }
              }
            } catch {
              // non-fatal
            }

            const pendingMotions = latestScenesRef.current.filter((sc) => {
              if (resolveSceneMediaType(sc) !== 'motion_graphic') return false;
              const alreadyReady = Boolean(
                sc.status === 'ready' &&
                  sc.motionSpec?.renderedPath &&
                  sc.motionSpec.renderedPath.startsWith('media/') &&
                  sc.staleMotionBackdrop !== true
              );
              return !alreadyReady;
            });

            if (pendingMotions.length === 0) {
              updateStepState(task.id, 'done', 'Tüm animasyonlar zaten render edilmiş.');
              completedStepsCount += 1;
            } else {
              const totalAnimations = pendingMotions.length;
              const poolConcurrency = Math.min(DEFAULT_MOTION_RENDER_CONCURRENCY, totalAnimations);
              let renderedCount = 0;
              const failedLabels: string[] = [];

              const poolAbortCtrl = new AbortController();
              activeStepAbortRef.current = poolAbortCtrl;
              isParallelMotionRunningRef.current = true;

              updateStepState(
                task.id,
                'running',
                `3 paralel worker başlatılıyor (${totalAnimations} animasyon)...`,
                {
                  completed: 0,
                  total: totalAnimations,
                  percent: 0,
                  progressFraction: 0,
                  counterLabel: formatParallelRenderCounter(0, totalAnimations, poolConcurrency),
                  etaSeconds: null,
                  startedAt: stepStartedAt,
                }
              );

              let poolResult: Awaited<
                ReturnType<typeof runParallelWorkerPool<TimelineScene, { label: string }>>
              >;
              try {
                poolResult = await runParallelWorkerPool({
                  items: pendingMotions,
                  concurrency: poolConcurrency,
                  checkpointInterval: 5,
                  abortSignal: poolAbortCtrl.signal,
                  shouldStop: () => stopRequestedRef.current || runIdRef.current !== myRunId,
                  isFatalError: (err) => isFlashApprovalRequiredClientError(err),
                  getLabel: (scene) => {
                    const missingBackdrop = motionSceneNeedsAiBackdrop({
                      mediaType: 'motion_graphic',
                      motionSpec: scene.motionSpec,
                    });
                    return `#${scene.orderNumber} ${scene.cleanTitle || 'Animasyon'}${
                      scene.staleMotionBackdrop
                        ? ' (tazeleme)'
                        : missingBackdrop
                          ? ' (yedek)'
                          : ''
                    }`;
                  },
                  worker: async (scene, _idx, workerSignal) => {
                    const label = `#${scene.orderNumber} ${scene.cleanTitle || 'Animasyon'}`;
                    const res = await renderProjectMotionGraphics(
                      slug,
                      {
                        sceneId: scene.id,
                        force: Boolean(scene.staleMotionBackdrop),
                      },
                      effectiveSettings,
                      {
                        signal: workerSignal,
                        ...(allowFlashForThisTask ? { allowFlashFallback: true } : {}),
                      }
                    );
                    if (runIdRef.current !== myRunId) {
                      return { label };
                    }
                    const match =
                      res.renderedScenes.find(
                        (r) => r.id === scene.id || r.orderNumber === scene.orderNumber
                      ) || res.renderedScenes[0];

                    if (!match) {
                      throw new Error('Render çıktı dosyası eşleştirilemedi.');
                    }

                    const nextScenes = latestScenesRef.current.map((sc) => {
                      if (sc.id !== scene.id && sc.orderNumber !== scene.orderNumber) return sc;
                      return {
                        ...sc,
                        filename: match.renderedPath,
                        videoClips: match.videoClips,
                        motionSpec: {
                          template: sc.motionSpec?.template || match.template,
                          ...(sc.motionSpec?.customHtmlPath
                            ? { customHtmlPath: sc.motionSpec.customHtmlPath }
                            : {}),
                          ...(sc.motionSpec?.data ? { data: sc.motionSpec.data } : {}),
                          renderedPath: match.renderedPath,
                        },
                        status: match.status,
                        staleMotionBackdrop: false,
                      };
                    });
                    commitScenes(nextScenes);
                    return { label };
                  },
                  onItemComplete: (outcome) => {
                    const label = `#${outcome.item.orderNumber} ${outcome.item.cleanTitle || 'Animasyon'}`;
                    if (outcome.status === 'fulfilled') {
                      renderedCount += 1;
                    } else if (outcome.status === 'rejected') {
                      failedLabels.push(label);
                      logError(
                        'Otopilot',
                        `Animasyon render hatası (${label})`,
                        outcome.error,
                        { projectSlug: slug, sceneNumber: outcome.item.orderNumber }
                      );
                    }
                  },
                  onProgress: (prog) => {
                    if (runIdRef.current !== myRunId) return;
                    const activeSummary =
                      prog.activeLabels.length > 0
                        ? prog.activeLabels.join(' · ')
                        : prog.lastCompletedLabel || '';
                    updateStepState(
                      task.id,
                      'running',
                      `${formatParallelRenderCounter(prog.completed, prog.total, prog.concurrency)}${
                        prog.failed > 0 ? ` · ${prog.failed} hata` : ''
                      }`,
                      {
                        completed: prog.completed,
                        total: prog.total,
                        percent: prog.percent,
                        progressFraction: prog.total > 0 ? prog.completed / prog.total : 1,
                        counterLabel: formatParallelRenderCounter(
                          prog.completed,
                          prog.total,
                          prog.concurrency
                        ),
                        currentItem: activeSummary,
                        etaSeconds: prog.etaSeconds,
                        startedAt: stepStartedAt,
                      }
                    );
                  },
                  onCheckpoint: async (doneCount) => {
                    if (runIdRef.current !== myRunId) return;
                    await persistTimelineSnapshot(
                      slug,
                      latestScenesRef.current,
                      `Animasyon Ara Kayıt (${doneCount}/${totalAnimations})`
                    );
                  },
                });
              } finally {
                isParallelMotionRunningRef.current = false;
                if (activeStepAbortRef.current === poolAbortCtrl) {
                  activeStepAbortRef.current = null;
                }
              }

              if (runIdRef.current !== myRunId) return;
              if (poolResult.fatalError) {
                throw poolResult.fatalError;
              }

              await persistTimelineSnapshot(slug, latestScenesRef.current, 'Animasyon Render');

              if (stopRequestedRef.current || poolResult.cancelled) {
                stopRequestedRef.current = true;
                updateStepState(
                  task.id,
                  'partial',
                  `Durduruldu — ${renderedCount}/${pendingMotions.length} animasyon kaydedildi.`
                );
                break;
              } else if (failedLabels.length > 0) {
                anyPartialOrErr = true;
                updateStepState(
                  task.id,
                  'partial',
                  `${renderedCount}/${pendingMotions.length} animasyon hazır, ${failedLabels.length} hata (${failedLabels.slice(0, 2).join(', ')}).`
                );
              } else {
                updateStepState(
                  task.id,
                  'done',
                  `${renderedCount} animasyon 1080p MP4 olarak (${poolConcurrency} paralel) render edildi ve kaydedildi.`
                );
                completedStepsCount += 1;
              }
            }
          } else if (task.id === 'generate_omni_videos') {
            if (!includeOmniVideoRef.current || aiVideoRatioPctRef.current <= 0) {
              updateStepState(
                task.id,
                'skipped',
                aiVideoRatioPctRef.current <= 0
                  ? "Ayarlar'da YZ Video %0 seçili olduğu için Omni video üretimi engellendi."
                  : 'Omni AI video seçeneği kapatıldığı için bu adım atlandı.'
              );
              continue;
            }

            const targetMaxClips = Math.max(5, Math.min(10, Math.round(omniMaxClipsRef.current || 8)));
            const targetDurationSec = Math.max(
              5,
              Math.min(15, Math.round(omniDurationSecRef.current || 8))
            );
            const serializedScenes = buildSerializedScenesForVideoDirector();

            // 1) Altın sahneleri 0-kota puanlayıcı ile seç
            updateStepState(
              task.id,
              'running',
              `En iyi ${targetMaxClips} altın sahne seçiliyor (0 Kota)...`,
              {
                completed: 0,
                total: targetMaxClips,
                percent: 0,
                progressFraction: 0.03,
                phaseLabel: '1/3 Altın Sahne Seçimi',
                counterLabel: formatPerSceneProgressCounter(0, targetMaxClips, 'video'),
                etaSeconds: null,
                startedAt: stepStartedAt,
              }
            );

            const selectRes = await selectVideoDirectorScenesApi({
              projectSlug: slug,
              scenes: serializedScenes,
              maxClips: targetMaxClips,
              defaultDurationSec: targetDurationSec,
            });
            if (runIdRef.current !== myRunId) return;

            // 2) Diskte bekleyen video_jobs.json varsa yeniden kullan, yoksa aktif LLM rotasıyla üret
            let jobsToRun: OmniVideoJobSpec[] = [];
            let savedJobsPath = `projects/${slug}/video_jobs.json`;
            const diskJobs = await fetchProjectVideoJobs(slug);
            if (runIdRef.current !== myRunId) return;

            if (diskJobs?.exists && diskJobs.jobs.length > 0 && diskJobs.pendingCount > 0) {
              jobsToRun = diskJobs.jobs;
              savedJobsPath = diskJobs.savedPath || savedJobsPath;
              setExistingVideoJobs(diskJobs);
            } else {
              if (selectRes.selectedScenes.length === 0) {
                updateStepState(
                  task.id,
                  'skipped',
                  'Videoya çevrilebilecek uygun altın sahne bulunamadı (tüm sahneler zaten video veya infografik).'
                );
                continue;
              }
              updateStepState(
                task.id,
                'running',
                `${selectRes.selectedScenes.length} altın sahne için Omni 1.2 Flash promptları üretiliyor...`,
                {
                  completed: 0,
                  total: selectRes.selectedScenes.length,
                  percent: 5,
                  progressFraction: 0.08,
                  phaseLabel: '2/3 video_jobs.json Üretimi',
                  counterLabel: formatPerSceneProgressCounter(
                    0,
                    selectRes.selectedScenes.length,
                    'video'
                  ),
                  etaSeconds: null,
                  startedAt: stepStartedAt,
                }
              );
              if (usesColabProvider(effectiveSettings)) {
                colabTouched = true;
                setUsedColabInRun(true);
              }
              const genRes = await generateVideoJobsApi(
                {
                  projectSlug: slug,
                  projectTitle: slug,
                  scenes: serializedScenes,
                  maxClips: targetMaxClips,
                  defaultDurationSec: targetDurationSec,
                },
                effectiveSettings
              );
              if (runIdRef.current !== myRunId) return;
              jobsToRun = genRes.jobs;
              savedJobsPath = genRes.savedPath || savedJobsPath;
            }

            if (jobsToRun.length === 0) {
              updateStepState(
                task.id,
                'skipped',
                'Omni 1.2 Flash için işlenecek video görevi bulunamadı.'
              );
              continue;
            }

            // 3) timeline.json kaydet ve AIStudioBot'u Omni Video modunda başlat
            await persistTimelineSnapshot(slug, latestScenesRef.current, 'Omni Video Öncesi Kayıt');
            const timelinePayload = buildCurrentTimelinePayload(latestScenesRef.current);
            const subtitlesSrt =
              burnSubtitles && activeSubtitleSegments.length > 0
                ? segmentsToSrt(activeSubtitleSegments)
                : null;
            const chaptersAss =
              burnChapterTitles && chapterTitles.length > 0
                ? generateChaptersAss(chapterTitles, chapterTitleStyle)
                : null;

            const videoTotal = Math.max(1, jobsToRun.length);
            const omniStartedAt = Date.now();
            let omniVideoEmaMs: number | null = null;
            let lastVideoProducedAt = omniStartedAt;

            updateStepState(
              task.id,
              'running',
              `AIStudioBot (Gemini Omni 1.2 Flash · 1080p) başlatılıyor (${videoTotal} video)...`,
              {
                completed: 0,
                total: videoTotal,
                percent: 8,
                progressFraction: 0.1,
                phaseLabel: '3/3 Omni 1.2 Flash Video',
                counterLabel: formatPerSceneProgressCounter(0, videoTotal, 'video'),
                etaSeconds: null,
                startedAt: stepStartedAt,
              }
            );

            isAiBotRunningRef.current = true;
            try {
              await runProjectAiStudioBot(slug, {
                task: 'videos',
                mode: 'video',
                videoModel: 'omni',
                autoCloseChrome: true,
                videoJobs: jobsToRun,
                videoJobsPath: savedJobsPath,
                timeline: timelinePayload,
                subtitlesSrt,
                chaptersAss,
              });

              let lastSyncedVideos = 0;
              let finalStatus: 'done' | 'error' | 'stopped' = 'done';
              let finalErr: string | null = null;
              let finalQuotaHit = false;

              while (true) {
                if (runIdRef.current !== myRunId) return;
                if (stopRequestedRef.current) {
                  try {
                    await stopProjectAiStudioBot(slug);
                  } catch {
                    // ignore
                  }
                  finalStatus = 'stopped';
                  break;
                }

                await sleep(2500);
                if (runIdRef.current !== myRunId) return;

                try {
                  const statusRes = await fetchAiStudioBotStatus(slug);
                  const job = statusRes.job;
                  if (job.quotaHit) {
                    finalQuotaHit = true;
                  }
                  const produced = job.generatedVideosCount || 0;
                  const rawLiveLine =
                    job.activeSceneLine ||
                    job.currentStage ||
                    `Omni 1.2 Flash çalışıyor (${produced}/${videoTotal} video)...`;
                  const liveLine = cleanAutopilotStatusLine(rawLiveLine);

                  if (produced > lastSyncedVideos) {
                    const nowTs = Date.now();
                    const delta = produced - lastSyncedVideos;
                    const sampleMs = Math.max(1000, (nowTs - lastVideoProducedAt) / delta);
                    omniVideoEmaMs = updateEmaMs(omniVideoEmaMs, sampleMs);
                    lastVideoProducedAt = nowTs;
                  }

                  const clampedProduced = Math.min(videoTotal, produced);
                  const pct = computeStepPercent(clampedProduced, videoTotal);
                  const etaSeconds = estimateRemainingSecondsFromEma(
                    omniVideoEmaMs,
                    Math.max(0, videoTotal - clampedProduced)
                  );

                  updateStepState(task.id, 'running', liveLine, {
                    completed: clampedProduced,
                    total: videoTotal,
                    percent: pct,
                    progressFraction: videoTotal > 0 ? clampedProduced / videoTotal : 0,
                    phaseLabel: '3/3 Omni 1.2 Flash Video',
                    counterLabel: formatPerSceneProgressCounter(
                      clampedProduced,
                      videoTotal,
                      'video'
                    ),
                    currentItem: liveLine,
                    etaSeconds,
                    startedAt: stepStartedAt,
                  });

                  if (produced > lastSyncedVideos) {
                    lastSyncedVideos = produced;
                    try {
                      const synced = await loadProjectTimeline(slug);
                      if (synced.exists && synced.syncedScenes.length > 0) {
                        const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                          latestScenesRef.current,
                          synced.syncedScenes
                        );
                        if (importedCount > 0) {
                          commitScenes(nextScenes);
                        }
                      }
                    } catch {
                      // non-fatal live sync error
                    }
                  }

                  if (job.status === 'done' || job.status === 'error' || job.status === 'stopped') {
                    finalStatus = job.status;
                    finalErr = job.error;
                    break;
                  }
                } catch {
                  // transient polling hiccup
                }
              }

              // Final disk sync & timeline save
              try {
                const finalDisk = await loadProjectTimeline(slug);
                if (finalDisk.exists && finalDisk.syncedScenes.length > 0) {
                  const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                    latestScenesRef.current,
                    finalDisk.syncedScenes
                  );
                  if (importedCount > 0) {
                    commitScenes(nextScenes);
                  }
                }
              } catch {
                // ignore
              }
              await persistTimelineSnapshot(slug, latestScenesRef.current, 'Omni 1.2 Flash Video');
              const refreshedJobs = await fetchProjectVideoJobs(slug);
              if (refreshedJobs) {
                setExistingVideoJobs(refreshedJobs);
                existingVideoJobsRef.current = refreshedJobs;
              }
              const readyVideosCount = refreshedJobs?.readyCount ?? lastSyncedVideos;
              const pendingVideosCount =
                refreshedJobs?.pendingCount ?? Math.max(0, videoTotal - readyVideosCount);

              const omniOutcome = evaluateOmniVideoStepOutcome({
                finalStatus: stopRequestedRef.current ? 'stopped' : finalStatus,
                finalError: finalErr,
                quotaHit: finalQuotaHit,
                readyCount: readyVideosCount,
                totalCount: refreshedJobs?.totalCount ?? videoTotal,
                pendingCount: pendingVideosCount,
              });

              if (omniOutcome.quotaBannerText) {
                setOmniQuotaBanner(omniOutcome.quotaBannerText);
              }

              if (finalStatus === 'stopped' || stopRequestedRef.current) {
                anyPartialOrErr = true;
                updateStepState(task.id, omniOutcome.stepStatus, omniOutcome.detail);
                break;
              } else if (omniOutcome.isPartialOrError) {
                anyPartialOrErr = true;
                updateStepState(task.id, omniOutcome.stepStatus, omniOutcome.detail);
              } else {
                updateStepState(task.id, omniOutcome.stepStatus, omniOutcome.detail);
                completedStepsCount += 1;
              }
            } finally {
              isAiBotRunningRef.current = false;
            }
          }
        } catch (err) {
          if (stopAbortTimerRef.current !== null) {
            window.clearTimeout(stopAbortTimerRef.current);
            stopAbortTimerRef.current = null;
          }
          if (
            (err as { name?: string })?.name === 'AbortError' ||
            stopRequestedRef.current
          ) {
            stopRequestedRef.current = true;
            updateStepState(
              task.id,
              'partial',
              '⏹️ Durduruldu — o ana kadarki ilerleme kaydedildi.'
            );
            await persistTimelineSnapshot(slug, latestScenesRef.current, `Durdurma Koruma (${task.id})`);
            break;
          }

          if (isFlashApprovalRequiredClientError(err)) {
            if (Array.isArray(err.partialResults) && err.partialResults.length > 0) {
              if (task.id === 'fetch_missing_stock') {
                applyAutoFillResults(err.partialResults as AutoFillStockResultItem[]);
              } else if (task.id === 'fill_short_video_clips') {
                applyMultiClipResults(
                  err.partialResults as FillMultiClipsResultItem[],
                  undefined,
                  false
                );
              }
            }
            await persistTimelineSnapshot(
              slug,
              latestScenesRef.current,
              `Flash Onayı Bekleniyor (${task.id})`
            );
            updateStepState(
              task.id,
              'partial',
              '⏸️ Hydrogen ve Colab şu an meşgul — sizin izniniz olmadan Flash modeline geçilmedi.'
            );
            logWarn('Otopilot', `Flash onayı bekleniyor (${task.shortTitle})`, {
              projectSlug: slug,
              taskId: task.id,
              details: err.details,
            });
            setActiveBackendPollTask(null);
            setColabUrlInput(effectiveSettings.customLlmBaseUrl || '');
            setColabError(null);
            setFlashApprovalState({
              task,
              remainingTasks: [...pendingTasks],
              effectiveSettings,
              errorMessage: err.message,
              details: err.details,
              showColabUrlEditor: false,
            });
            setPhase('flash_approval');
            notifyWarning(
              'Otopilot duraklatıldı — onay gerekiyor',
              'Hem Gemini Hydrogen hem Colab şu an meşgul. Sizin izniniz olmadan Flash kullanılmadı.'
            );
            return;
          }

          const msg = err instanceof Error ? err.message : 'Adım çalıştırılırken hata oluştu.';
          anyPartialOrErr = true;
          updateStepState(task.id, 'partial', msg);
          logError('Otopilot', `Adım hatası (${task.shortTitle}): ${msg}`, err, {
            projectSlug: slug,
            taskId: task.id,
          });
          // Save whatever progress exists so nothing is ever lost
          await persistTimelineSnapshot(slug, latestScenesRef.current, `Hata Sonrası Koruma (${task.id})`);
        }

        // v4.9.0: As soon as all LLM tasks finish while 0-LLM tasks remain, alert user that Colab can be safely closed!
        if (
          anyLlmTaskRan &&
          !stopRequestedRef.current &&
          pendingTasks.length > 0 &&
          !pendingTasks.some((t) => t.needsLlm)
        ) {
          setLlmWorkCompletedNotice(true);
        }

        // If user enabled the Omni Video toggle while earlier steps were running, append it seamlessly right after
        if (
          pendingTasks.length === 0 &&
          !stopRequestedRef.current &&
          aiVideoRatioPctRef.current > 0 &&
          includeOmniVideoRef.current &&
          !executedIds.has('generate_omni_videos') &&
          latestScenesRef.current.length > 0
        ) {
          const dynamicOmniTask = createOmniVideoAutopilotTask(
            omniMaxClipsRef.current,
            omniDurationSecRef.current,
            {
              hasReadyJobsFile: Boolean(existingVideoJobsRef.current?.exists),
              pendingExistingCount: existingVideoJobsRef.current?.pendingCount,
            }
          );
          pendingTasks.push(dynamicOmniTask);
          setLiveSteps((prev) =>
            prev.some((st) => st.task.id === 'generate_omni_videos')
              ? prev
              : [
                  ...prev,
                  {
                    task: dynamicOmniTask,
                    status: 'pending',
                    detail: `${dynamicOmniTask.unitLabel} · ${dynamicOmniTask.engineLabel}`,
                  },
                ]
          );
        }
      }

      if (runIdRef.current !== myRunId) return;

      if (stopAbortTimerRef.current !== null) {
        window.clearTimeout(stopAbortTimerRef.current);
        stopAbortTimerRef.current = null;
      }

      const finishedAtNow = Date.now();
      setActiveBackendPollTask(null);
      setRunFinishedAt(finishedAtNow);
      setClockNowMs(finishedAtNow);
      setHadErrorsOrPartial(anyPartialOrErr);
      setUsedColabInRun(colabTouched);

      if (stopRequestedRef.current) {
        setIsStopping(false);
        setPhase('stopped');
        setRunSummary(
          `⏹️ Otopilot durduruldu — o ana kadarki ilerleme kaydedildi (${completedStepsCount} tamamlanan adım ve ara kazanımlar timeline.json içine yazıldı).`
        );
        logAction('Otopilot', 'Otopilot kullanıcı tarafından güvenli durduruldu', {
          projectSlug: slug,
          completedStepsCount,
        });
        notifyWarning(
          'Otopilot durduruldu',
          'O ana kadarki ilerleme timeline.json içine güvenle kaydedildi.'
        );
        return;
      }

      const finalEval = computeWorkflowSteps(buildSnapshot(latestScenesRef.current));
      setPhase('finished');
      if (finalEval.readyForFinalRender && !anyPartialOrErr) {
        setRunSummary(
          'Tüm eksikler, kısa video klipleri ve animasyonlar başarıyla tamamlandı. Proje 1080p Final Render için tamamen hazır!'
        );
        notifySuccess('🎉 Otopilot Tamamlandı — Proje Hazır!', '1080p Final Render’a geçebilirsiniz.');
      } else if (anyPartialOrErr) {
        setRunSummary(
          'Otopilot adımları tamamlandı ancak bazı adımlarda kısmi uyarı veya hata oluştu. Kazanımlarınız kaydedildi; detayları yukarıda görebilirsiniz.'
        );
        notifyWarning('Otopilot kısmen tamamlandı', 'Bazı adımlarda uyarı oluştu; ara ilerleme kaydedildi.');
      } else {
        setRunSummary(
          `Otomatik otopilot adımları bitti.${
            finalEval.audit.counts.critical > 0
              ? ` Manuel inceleme gerektiren ${finalEval.audit.counts.critical} uyarı kaldı.`
              : ''
          }`
        );
        notifySuccess('Otopilot tamamlandı', 'Tüm otomatik görevler işlendi.');
      }

      logAction('Otopilot', 'Otonom Otopilot tamamlandı', {
        projectSlug: slug,
        completedStepsCount,
        readyForFinalRender: finalEval.readyForFinalRender,
        hadErrorsOrPartial: anyPartialOrErr,
      });
    },
    [
      applyAutoFillResults,
      applyMultiClipResults,
      buildSnapshot,
      buildCurrentTimelinePayload,
      burnSubtitles,
      activeSubtitleSegments,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
      commitScenes,
      onEnsureProjectSlug,
      persistTimelineSnapshot,
      studioFlow,
      totalAudioDuration,
      transcriptSegments,
      updateStepProgress,
      updateStepState,
      zoomSpeedPerSec,
    ]
  );

  // Live 1-second elapsed clock while Autopilot is running
  useEffect(() => {
    if (!open || phase !== 'running') return;
    setClockNowMs(Date.now());
    const timer = window.setInterval(() => {
      setClockNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, phase]);

  // Silent 1.5-second backend polling ONLY while a batch/stock backend task is actively running
  useEffect(() => {
    if (!open || phase !== 'running' || !activeBackendPollTask) return;
    let cancelled = false;

    const pollOnce = async () => {
      const slug = activeSlugRef.current;
      if (!slug || cancelled) return;
      const snap = await getAutopilotProgress(slug);
      if (cancelled || !snap || !snap.active) return;
      if (snap.taskId && snap.taskId !== activeBackendPollTask) return;

      updateStepProgress(activeBackendPollTask, (prev, task) => {
        const monotonic = resolveMonotonicBackendStepProgress({
          phase: snap.phase,
          completed: snap.completed,
          total: snap.total,
          stageProgress: snap.stageProgress,
          prevFraction: prev?.progressFraction ?? 0,
        });
        const counterLabel = formatBackendProgressCounter({
          batchIndex: snap.batchIndex,
          totalBatches: snap.totalBatches,
          completed: snap.completed,
          total: snap.total,
          stageProgress: monotonic.progressFraction,
        });
        return {
          completed: snap.completed,
          total: snap.total > 0 ? snap.total : prev?.total ?? task.count,
          percent: Math.max(prev?.percent ?? 0, monotonic.percent),
          progressFraction: monotonic.progressFraction,
          counterLabel,
          phaseLabel: snap.phase,
          currentItem: snap.currentItem,
          etaSeconds: snap.etaSeconds ?? null,
          startedAt: prev?.startedAt ?? snap.startedAt ?? Date.now(),
        };
      });
    };

    void pollOnce();
    const intervalId = window.setInterval(() => {
      void pollOnce();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [open, phase, activeBackendPollTask, updateStepProgress]);

  const attachOptionalOmniTask = useCallback((basePlan: AutopilotPlan): AutopilotPlan => {
    return buildAutopilotPlanWithOmni(basePlan, {
      includeOmniVideo: includeOmniVideoRef.current,
      aiVideoRatioPct: aiVideoRatioPctRef.current,
      sceneCount: latestScenesRef.current.length,
      maxClips: omniMaxClipsRef.current,
      durationSec: omniDurationSecRef.current,
      hasReadyJobsFile: Boolean(existingVideoJobsRef.current?.exists),
      pendingExistingCount: existingVideoJobsRef.current?.pendingCount,
    });
  }, []);

  // Refresh existing video_jobs.json status whenever modal opens
  useEffect(() => {
    if (!open || !projectSlug) return;
    let cancelled = false;
    void fetchProjectVideoJobs(projectSlug).then((info) => {
      if (!cancelled) {
        setExistingVideoJobs(info);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectSlug]);

  // Entry flow whenever modal opens
  const startAutopilotFlow = useCallback(
    async (settingsOverride?: EditorSettings) => {
      const activeSettings = settingsOverride ?? editorSettings;
      const basePlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
      const plan = attachOptionalOmniTask(basePlan);
      setAlreadyDoneSummaries(plan.alreadyDoneSummaries);
      setColabError(null);
      setGeminiFallbackNotice(false);

      if (plan.tasks.length === 0) {
        setLiveSteps([]);
        setUsedColabInRun(false);
        setHadErrorsOrPartial(false);
        setRunStartedAt(null);
        setRunFinishedAt(null);
        setRunSummary('Projede otopilotun çözmesi gereken hiçbir eksik bulunmuyor!');
        setPhase('finished');
        return;
      }

      setLiveSteps(
        plan.tasks.map((task) => ({
          task,
          status: 'pending',
          detail: `${task.unitLabel} · ${task.engineLabel}`,
        }))
      );

      // Smart Colab / LLM health check ONLY when at least one task needs LLM AND active LLM mode uses Colab
      if (plan.needsLlm && usesColabProvider(activeSettings)) {
        setPhase('checking_colab');
        setColabUrlInput(activeSettings.customLlmBaseUrl || '');
        const rawUrl = (activeSettings.customLlmBaseUrl || '').trim();
        if (!rawUrl) {
          setColabError('Kayıtlı bir Colab sunucu URL adresi bulunamadı.');
          setPhase('needs_colab');
          return;
        }

        const check = await checkColabHealth({
          url: rawUrl,
          model: activeSettings.customLlmModel,
          apiKey: activeSettings.customLlmApiKey,
        });

        if (!check.ok) {
          setColabError(check.error || 'Colab bağlantısı kurulamadı.');
          setPhase('needs_colab');
          return;
        }

        // Colab is alive! Auto-fill model if discovered and missing, then start silently without asking!
        let resolvedSettings = activeSettings;
        if (check.model && !activeSettings.customLlmModel?.trim()) {
          resolvedSettings = {
            ...activeSettings,
            customLlmBaseUrl: check.url || rawUrl,
            customLlmModel: check.model,
          };
          onUpdateSettings(resolvedSettings);
        }
        void runAutopilotPipeline(resolvedSettings, plan);
        return;
      }

      // No LLM steps needed OR user is on Gemini API -> start immediately without touching Colab!
      void runAutopilotPipeline(activeSettings, plan);
    },
    [attachOptionalOmniTask, buildSnapshot, editorSettings, onUpdateSettings, runAutopilotPipeline]
  );

  useEffect(() => {
    if (!open) {
      sessionStartedRef.current = false;
      runIdRef.current += 1;
      stopRequestedRef.current = false;
      if (stopAbortTimerRef.current !== null) {
        window.clearTimeout(stopAbortTimerRef.current);
        stopAbortTimerRef.current = null;
      }
      activeStepAbortRef.current?.abort();
      activeStepAbortRef.current = null;
      setFlashApprovalState(null);
      return;
    }
    if (sessionStartedRef.current) return;
    sessionStartedRef.current = true;
    void startAutopilotFlow();
  }, [open, startAutopilotFlow]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase !== 'running' && phase !== 'checking_colab') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, phase, onClose]);

  const handleConnectColabAndStart = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = colabUrlInput.trim();
    if (!trimmed || isTestingColabInput) return;

    setIsTestingColabInput(true);
    setColabError(null);
    try {
      const check = await checkColabHealth({
        url: trimmed,
        model: editorSettings.customLlmModel,
        apiKey: editorSettings.customLlmApiKey,
      });

      if (!check.ok) {
        setColabError(check.error || 'Colab tüneli yanıt vermedi. URL’yi kontrol edin.');
        return;
      }

      const nextSettings: EditorSettings = {
        ...editorSettings,
        customLlmBaseUrl: check.url || trimmed,
        ...(check.model && !editorSettings.customLlmModel?.trim()
          ? { customLlmModel: check.model }
          : {}),
      };
      onUpdateSettings(nextSettings);
      logAction('Otopilot', `Colab bağlandı ve Otopilot başlatıldı (${nextSettings.customLlmBaseUrl})`, {
        projectSlug: activeSlugRef.current || undefined,
        model: check.model || nextSettings.customLlmModel || undefined,
      });

      const plan = attachOptionalOmniTask(computeAutopilotPlan(buildSnapshot(latestScenesRef.current)));
      void runAutopilotPipeline(nextSettings, plan);
    } finally {
      setIsTestingColabInput(false);
    }
  };

  const handleContinueWithGemini = () => {
    setGeminiFallbackNotice(true);
    setColabError(null);
    const tempGeminiSettings: EditorSettings = {
      ...editorSettings,
      llmProvider: 'gemini',
    };
    logAction('Otopilot', 'Colab olmadan Gemini API ile Otopilot başlatıldı', {
      projectSlug: activeSlugRef.current || undefined,
    });
    const plan = attachOptionalOmniTask(computeAutopilotPlan(buildSnapshot(latestScenesRef.current)));
    void runAutopilotPipeline(tempGeminiSettings, plan);
  };

  const handleRequestStop = () => {
    if (phase !== 'running' || isStopping) return;
    stopRequestedRef.current = true;
    setIsStopping(true);
    const slug = activeSlugRef.current;

    if (stopAbortTimerRef.current !== null) {
      window.clearTimeout(stopAbortTimerRef.current);
      stopAbortTimerRef.current = null;
    }

    // For parallel motion render pool, abort immediately so queued scenes drain and all 3 workers cancel at once
    if (isParallelMotionRunningRef.current) {
      activeStepAbortRef.current?.abort();
    }

    if (slug) {
      void cancelProjectAutopilot(slug)
        .catch(() => undefined)
        .finally(() => {
          // Ensure frontend fetch aborts promptly if backend hasn't already returned partial JSON
          if (stopAbortTimerRef.current !== null) {
            window.clearTimeout(stopAbortTimerRef.current);
            stopAbortTimerRef.current = null;
          }
          stopAbortTimerRef.current = window.setTimeout(() => {
            activeStepAbortRef.current?.abort();
            stopAbortTimerRef.current = null;
          }, 900);
        });
      if (isAiBotRunningRef.current) {
        void stopProjectAiStudioBot(slug).catch(() => undefined);
      }
    } else {
      activeStepAbortRef.current?.abort();
    }

    // Hard safety cap: guarantee frontend abort within 2 seconds even if cancel endpoint stalls
    stopAbortTimerRef.current = window.setTimeout(() => {
      activeStepAbortRef.current?.abort();
      stopAbortTimerRef.current = null;
    }, 2000);
  };

  const buildResumeAutopilotPlan = (tasks: AutopilotTask[]): AutopilotPlan => ({
    tasks,
    alreadyDoneSummaries,
    needsLlm: tasks.some((t) => t.needsLlm),
    totalTaskCount: tasks.length,
    totalAffectedItems: tasks.reduce((sum, t) => sum + t.count, 0),
    llmTaskTitles: tasks.filter((t) => t.needsLlm).map((t) => t.title),
    summaryHeadline:
      tasks.length > 0 ? `${tasks.length} adım kaldığı yerden devam ediyor` : 'Tüm adımlar hazır',
  });

  const handleFlashRetryPrimary = () => {
    if (!flashApprovalState) return;
    const resumePlan = buildResumeAutopilotPlan([
      flashApprovalState.task,
      ...flashApprovalState.remainingTasks,
    ]);
    void runAutopilotPipeline(flashApprovalState.effectiveSettings, resumePlan, {
      allowFlashForFirstTask: false,
    });
  };

  const handleFlashAllowSingleStep = () => {
    if (!flashApprovalState) return;
    logAction('Otopilot', `Kullanıcı tek adım için Flash onayı verdi (${flashApprovalState.task.shortTitle})`, {
      projectSlug: activeSlugRef.current || undefined,
      taskId: flashApprovalState.task.id,
    });
    const resumePlan = buildResumeAutopilotPlan([
      flashApprovalState.task,
      ...flashApprovalState.remainingTasks,
    ]);
    void runAutopilotPipeline(flashApprovalState.effectiveSettings, resumePlan, {
      allowFlashForFirstTask: true,
    });
  };

  const handleFlashUpdateColabAndResume = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flashApprovalState) return;
    const trimmed = colabUrlInput.trim();
    if (!trimmed || isTestingColabInput) return;

    setIsTestingColabInput(true);
    setColabError(null);
    try {
      const check = await checkColabHealth({
        url: trimmed,
        model: flashApprovalState.effectiveSettings.customLlmModel,
        apiKey: flashApprovalState.effectiveSettings.customLlmApiKey,
      });
      if (!check.ok) {
        setColabError(check.error || 'Colab tüneli yanıt vermedi. URL’yi kontrol edin.');
        return;
      }

      const nextSettings: EditorSettings = {
        ...flashApprovalState.effectiveSettings,
        customLlmBaseUrl: check.url || trimmed,
        ...(check.model && !flashApprovalState.effectiveSettings.customLlmModel?.trim()
          ? { customLlmModel: check.model }
          : {}),
      };
      onUpdateSettings(nextSettings);
      const resumePlan = buildResumeAutopilotPlan([
        flashApprovalState.task,
        ...flashApprovalState.remainingTasks,
      ]);
      void runAutopilotPipeline(nextSettings, resumePlan, {
        allowFlashForFirstTask: false,
      });
    } finally {
      setIsTestingColabInput(false);
    }
  };

  if (!open) return null;

  const llmStepExamples = liveSteps
    .filter((s) => s.task.needsLlm)
    .map((s) => s.task.title.toLowerCase())
    .slice(0, 2)
    .join(', ');

  const canDismiss = phase !== 'running' && phase !== 'checking_colab';
  const isFullyReadyNow =
    phase === 'finished' && currentEvaluation.readyForFinalRender && !hadErrorsOrPartial;

  const overallProgress = computeWeightedOverallProgress(
    liveSteps.map((st) => ({
      taskId: st.task.id,
      count: st.task.count,
      status: st.status,
      progressFraction: st.progress?.progressFraction ?? 0,
    })),
    overallHighWaterPctRef.current
  );
  if (phase === 'running' && overallProgress.percent > overallHighWaterPctRef.current) {
    overallHighWaterPctRef.current = overallProgress.percent;
  }
  const totalElapsedMs =
    runStartedAt !== null
      ? Math.max(0, (runFinishedAt ?? clockNowMs) - runStartedAt)
      : 0;
  const activeRunningStep = liveSteps.find((s) => s.status === 'running') || null;
  const hasAiImageTask =
    liveSteps.some((s) => s.task.id === 'generate_missing_ai_images') ||
    currentEvaluation.autopilotTasks.some((t) => t.id === 'generate_missing_ai_images');
  const isImagePlatformLocked = phase === 'running' || phase === 'checking_colab';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Otonom Otopilot Motoru"
      onClick={() => canDismiss && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                isFullyReadyNow
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#D99B26]/40 bg-[#D99B26]/15 text-[#D99B26]'
              }`}
            >
              {phase === 'running' || phase === 'checking_colab' ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : isFullyReadyNow ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <Rocket className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-[#F1F5F9]">
                  Otonom Stüdyo Otopilotu
                </h2>
                {projectSlug && (
                  <span className="truncate rounded border border-white/[0.09] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]">
                    {projectSlug}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                {phase === 'checking_colab'
                  ? 'Sıradaki AI adımları için Colab bağlantısı kontrol ediliyor...'
                  : phase === 'needs_colab'
                    ? 'AI Küratör adımları için bağlantı seçimi gerekiyor.'
                    : phase === 'flash_approval'
                      ? 'Hydrogen ve Colab meşgul — devam etmek için seçiminiz bekleniyor.'
                      : phase === 'running'
                        ? 'Sadece gereken adımlar sırayla çalıştırılıyor ve her adımda timeline.json kaydediliyor.'
                        : phase === 'stopped'
                          ? '⏹️ Otopilot durduruldu — o ana kadarki ilerleme kaydedildi.'
                          : isFullyReadyNow
                            ? 'Tüm otomatik görevler tamamlandı — Final Render’a hazırsınız!'
                            : 'Otopilot turu tamamlandı.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!canDismiss}
            onClick={onClose}
            aria-label="Otopilot penceresini kapat"
            title={canDismiss ? 'Kapat' : 'Kapatmadan önce Durdur butonuna basın'}
            className="rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Compact Single-Row Starting Image Engine Selector (only when missing AI images exist) */}
          {hasAiImageTask && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#131924] px-3 py-2">
              <span className="text-[11px] font-medium text-[#CBD5E1]">
                Görsel Başlangıç Motoru
              </span>
              <div
                className={`inline-flex items-center rounded-md border border-white/[0.1] bg-[#0B0F17] p-0.5 ${
                  isImagePlatformLocked ? 'opacity-70' : ''
                }`}
                role="radiogroup"
                aria-label="Görsel başlangıç motoru seçimi"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedImagePlatform === 'aistudio'}
                  disabled={isImagePlatformLocked}
                  onClick={() => setSelectedImagePlatform('aistudio')}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                    selectedImagePlatform === 'aistudio'
                      ? 'bg-[#D99B26]/20 text-[#FDE68A] ring-1 ring-inset ring-[#D99B26]/45'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  AI Studio (Oto Yedekli)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedImagePlatform === 'gemini'}
                  disabled={isImagePlatformLocked}
                  onClick={() => setSelectedImagePlatform('gemini')}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                    selectedImagePlatform === 'gemini'
                      ? 'bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-400/45'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  Gemini Web (Doğrudan)
                </button>
              </div>
            </div>
          )}

          {/* Apple-Clean Single-Row Optional Omni 1.2 Flash AI Video Toggle (Strict v5.2.5 %0 Shield) */}
          {scenes.length > 0 && (
            <div className="rounded-lg border border-white/[0.09] bg-[#131924] px-3 py-2">
              {aiVideoRatioPct <= 0 ? (
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-emerald-200">
                  <span className="font-medium">
                    🛡️ Ayarlar&apos;da YZ Video %0 — Omni 1.2 Flash videosu kapalı (Otopilot video indirmez)
                  </span>
                  <span className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                    %0 KALKANI
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 cursor-pointer items-center gap-2 text-[11.5px] text-[#E2E8F0]">
                      <input
                        type="checkbox"
                        checked={includeOmniVideo}
                        disabled={activeRunningStep?.task.id === 'generate_omni_videos'}
                        onChange={(e) => setIncludeOmniVideo(e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 rounded border-white/20 accent-violet-400"
                      />
                      <span className="truncate font-medium">
                        🎬 Altın Sahneleri Omni 1.2 Flash AI Videosuna Çevir
                      </span>
                      <span className="shrink-0 text-[11px] font-normal text-[#94A3B8]">
                        (%{aiVideoRatioPct} → {omniMaxClips} × {omniDurationSec} sn · 1080p
                        {existingVideoJobs?.exists && existingVideoJobs.pendingCount > 0
                          ? ` · ${existingVideoJobs.pendingCount} bekliyor`
                          : ''}
                        )
                      </span>
                    </label>

                    <button
                      type="button"
                      disabled={activeRunningStep?.task.id === 'generate_omni_videos'}
                      onClick={() => setShowOmniSettings((prev) => !prev)}
                      className="shrink-0 text-[11px] font-medium text-[#94A3B8] transition-colors hover:text-[#E2E8F0] disabled:opacity-45"
                    >
                      {showOmniSettings ? 'Gizle' : 'Ayarla'}
                    </button>
                  </div>

                  {showOmniSettings && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2 pl-5 text-[11px] text-[#94A3B8]">
                      <label className="flex items-center gap-1.5">
                        <span>Sahne:</span>
                        <select
                          aria-label="Omni altın sahne sayısı"
                          disabled={activeRunningStep?.task.id === 'generate_omni_videos'}
                          value={omniMaxClips}
                          onChange={(e) => setOmniMaxClips(Number(e.target.value))}
                          className="rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-0.5 text-[11px] text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none disabled:opacity-45"
                        >
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                            <option key={n} value={n}>
                              {n} Sahne
                            </option>
                          ))}
                        </select>
                      </label>
                  <label className="flex items-center gap-1.5">
                    <span>Süre:</span>
                    <select
                      aria-label="Omni klip süresi"
                      disabled={activeRunningStep?.task.id === 'generate_omni_videos'}
                      value={omniDurationSec}
                      onChange={(e) => setOmniDurationSec(Number(e.target.value))}
                      className="rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-0.5 text-[11px] text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none disabled:opacity-45"
                    >
                      {[5, 6, 8, 10, 12, 15].map((d) => (
                        <option key={d} value={d}>
                          {d} sn
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
                </>
              )}
            </div>
          )}

          {/* Silent Colab Check Spinner */}
          {phase === 'checking_colab' && (
            <div className="flex items-center gap-3 rounded-xl border border-violet-400/30 bg-violet-500/[0.08] p-4">
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-violet-300" />
              <div className="text-xs text-violet-100">
                <p className="font-semibold">🟣 Colab tüneli kontrol ediliyor (maks. 4.5 sn)...</p>
                <p className="mt-0.5 text-[11px] text-violet-200/80">
                  Canlıysa soru sormadan otopilot anında başlayacak.
                </p>
              </div>
            </div>
          )}

          {/* Smart Colab Connection Box (only when needsLlm && Colab offline/empty) */}
          {phase === 'needs_colab' && (
            <form
              onSubmit={(e) => void handleConnectColabAndStart(e)}
              className="space-y-3.5 rounded-xl border border-violet-400/40 bg-violet-950/25 p-4"
            >
              <div className="flex items-start gap-2.5">
                <Server className="mt-0.5 h-4 w-4 shrink-0 text-violet-300" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-violet-100">
                    🟣 Sıradaki otomatik adımlar (
                    {llmStepExamples || 'AI Küratör ile medya ve 2. klip seçimi'}) için Colab
                    bağlantısı gerekiyor.
                  </p>
                  <p className="text-[11px] leading-relaxed text-[#CBD5E1]/90">
                    Google Colab defterindeki yeni Cloudflared tünel adresini yapıştırın veya Colab
                    açmadan doğrudan Gemini API ile devam edin.
                  </p>
                </div>
              </div>

              {colabError && (
                <div className="rounded-lg border border-rose-500/35 bg-rose-950/35 px-3 py-2 text-[11px] text-rose-200">
                  ⚠️ {colabError}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="autopilot-colab-url"
                  className="block text-[11px] font-medium text-[#CBD5E1]"
                >
                  Colab Cloudflared URL
                </label>
                <input
                  id="autopilot-colab-url"
                  type="text"
                  autoFocus
                  value={colabUrlInput}
                  onChange={(e) => setColabUrlInput(e.target.value)}
                  placeholder="https://xxxx-xxxx.trycloudflare.com"
                  autoComplete="off"
                  className="w-full rounded-lg border border-white/[0.14] bg-[#0B0F17] px-3 py-2 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-violet-400/70 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={!colabUrlInput.trim() || isTestingColabInput}
                  className="inline-flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isTestingColabInput ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Bağlanıyor...</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" />
                      <span>Bağlan ve Otopilotu Başlat</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isTestingColabInput}
                  onClick={handleContinueWithGemini}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-300" />
                  <span>Colab Olmadan Gemini API ile Devam Et</span>
                </button>
              </div>
            </form>
          )}

          {/* Flash Fallback Explicit User Approval Box (NEVER auto-fall back to Flash!) */}
          {phase === 'flash_approval' && flashApprovalState && (
            <div className="space-y-3.5 rounded-xl border border-amber-400/50 bg-amber-950/25 p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold leading-relaxed text-amber-100">
                    ⚠️ Hem Gemini Hydrogen hem Colab şu an meşgul/ulaşılamıyor. Sistem sizin
                    izniniz olmadan Flash modeline geçmedi.
                  </p>
                  <p className="text-[11px] leading-relaxed text-[#CBD5E1]/90">
                    Duraklatılan adım:{' '}
                    <strong className="text-white">{flashApprovalState.task.title}</strong>. O ana
                    kadarki tüm ilerlemeniz <code className="font-mono text-amber-200">timeline.json</code>{' '}
                    içine güvenle kaydedildi.
                  </p>
                  {flashApprovalState.details && (
                    <p className="rounded bg-black/30 px-2.5 py-1.5 font-mono text-[10px] text-amber-200/85 break-words">
                      Detay: {flashApprovalState.details}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isTestingColabInput}
                  onClick={handleFlashRetryPrimary}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-[#06120D] shadow-sm transition-colors hover:bg-emerald-400 disabled:opacity-50"
                >
                  <span>🔄 Hydrogen / Colab ile Tekrar Dene</span>
                </button>

                <button
                  type="button"
                  disabled={isTestingColabInput}
                  onClick={() =>
                    setFlashApprovalState((prev) =>
                      prev ? { ...prev, showColabUrlEditor: !prev.showColabUrlEditor } : prev
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/50 bg-violet-500/20 px-3.5 py-2 text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/30 disabled:opacity-50"
                >
                  <span>🟣 Colab URL Güncelle &amp; Devam Et</span>
                </button>

                <button
                  type="button"
                  disabled={isTestingColabInput}
                  onClick={handleFlashAllowSingleStep}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <span>⚠️ Sadece Bu Adım İçin Flash İzni Ver</span>
                </button>
              </div>

              {flashApprovalState.showColabUrlEditor && (
                <form
                  onSubmit={(e) => void handleFlashUpdateColabAndResume(e)}
                  className="space-y-2.5 rounded-lg border border-violet-400/35 bg-[#0B0F17]/80 p-3"
                >
                  {colabError && (
                    <div className="rounded border border-rose-500/35 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-200">
                      ⚠️ {colabError}
                    </div>
                  )}
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      autoFocus
                      value={colabUrlInput}
                      onChange={(e) => setColabUrlInput(e.target.value)}
                      placeholder="https://xxxx-xxxx.trycloudflare.com"
                      autoComplete="off"
                      className="flex-1 rounded-lg border border-white/[0.14] bg-[#0B0F17] px-3 py-1.5 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-violet-400/70 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!colabUrlInput.trim() || isTestingColabInput}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-500 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:opacity-45"
                    >
                      {isTestingColabInput ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Test Ediliyor...</span>
                        </>
                      ) : (
                        <>
                          <Link2 className="h-3.5 w-3.5" />
                          <span>Bağlan &amp; Devam Et</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Temporary Gemini mode badge */}
          {geminiFallbackNotice && phase === 'running' && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
              <Zap className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>Bu otopilot koşusu Colab olmadan Gemini API ile yürütülüyor (Colab ayarlarınız korunur).</span>
            </div>
          )}

          {/* v4.9.0 Zero-Waste Colab Green Banner: shown the instant all LLM/Colab prompt work finishes */}
          {llmWorkCompletedNotice && (phase === 'running' || phase === 'finished') && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-400/45 bg-emerald-950/35 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-100">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
              <span>
                ✅ Tüm LLM/Colab prompt işleri tamamlandı — Colab kullanıyorsanız şu an güvenle
                kapatabilirsiniz! Görseller ve videolar 0-LLM ile arkadan tamamlanacak.
              </span>
            </div>
          )}

          {/* v4.9.0 Honest Omni Daily Quota Banner (NEVER displays green done on quota limit!) */}
          {omniQuotaBanner && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/55 bg-amber-950/35 px-3.5 py-3 text-xs leading-relaxed text-amber-100">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span className="font-medium">{omniQuotaBanner}</span>
            </div>
          )}

          {/* Overall Live Progress Bar (only shown for multi-step runs to avoid duplicate single-step bars) */}
          {liveSteps.length > 1 && (phase === 'running' || phase === 'finished' || phase === 'stopped') && (
            <div className="rounded-xl border border-white/[0.09] bg-[#131924] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[#CBD5E1]">
                    Genel İlerleme
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-bold ${
                      phase === 'finished'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                        : phase === 'stopped'
                          ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                          : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                    }`}
                  >
                    %{overallProgress.percent}
                  </span>
                  <span className="text-[11px] text-[#94A3B8]">
                    ({overallProgress.completedSteps}/{overallProgress.totalSteps} görev)
                  </span>
                </div>

                {runStartedAt !== null && (
                  <div className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 font-mono text-[11px] text-[#E2E8F0]">
                    <span>⏱️ {formatElapsedClock(totalElapsedMs)}</span>
                  </div>
                )}
              </div>

              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className={`h-full rounded-full transition-all duration-500 ease-out ${
                    phase === 'finished'
                      ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                      : phase === 'stopped'
                        ? 'bg-gradient-to-r from-amber-500 to-amber-300'
                        : 'bg-gradient-to-r from-cyan-500 via-sky-400 to-[#D99B26]'
                  }`}
                  style={{ width: `${Math.max(phase === 'running' ? 2 : 0, overallProgress.percent)}%` }}
                />
              </div>
            </div>
          )}

          {/* Completion Hero Banner */}
          {phase === 'finished' && (
            <div
              className={`rounded-xl border p-4 ${
                isFullyReadyNow
                  ? 'border-emerald-500/40 bg-emerald-950/25'
                  : 'border-amber-500/35 bg-amber-950/20'
              }`}
            >
              <div className="flex items-start gap-3">
                {isFullyReadyNow ? (
                  <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                )}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3
                      className={`font-display text-base font-semibold ${
                        isFullyReadyNow ? 'text-emerald-200' : 'text-amber-100'
                      }`}
                    >
                      {isFullyReadyNow
                        ? 'Proje Hazır!'
                        : hadErrorsOrPartial
                          ? 'Otopilot Kısmen Tamamlandı'
                          : 'Otomatik Görevler Tamamlandı'}
                    </h3>
                    {runStartedAt !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-black/25 px-2.5 py-0.5 font-mono text-[11px] text-[#E2E8F0]">
                        ⏱️ Toplam süre: {formatTurkishDuration(totalElapsedMs)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-[#CBD5E1]">{runSummary}</p>
                </div>
              </div>
            </div>
          )}

          {/* Stopped Banner */}
          {phase === 'stopped' && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 text-xs text-amber-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">⏹️ Otopilot Güvenli Durduruldu</p>
                {runStartedAt !== null && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-black/25 px-2.5 py-0.5 font-mono text-[11px] text-amber-100">
                    ⏱️ Toplam süre: {formatTurkishDuration(totalElapsedMs)}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[#CBD5E1]">{runSummary}</p>
            </div>
          )}

          {/* Live Step List (Only required tasks) */}
          {liveSteps.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                  Otomatik Görev Akışı ({liveSteps.length} adım)
                </p>
                {phase === 'running' && (
                  <span className="font-mono text-[10px] text-cyan-300">
                    Her adımda timeline.json otomatik kaydedilir
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {liveSteps.map((step, idx) => {
                  const statusBadge =
                    step.status === 'running'
                      ? {
                          label: '⏳ Çalışıyor...',
                          cls: 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200',
                        }
                      : step.status === 'done'
                        ? {
                            label: '✅ Tamamlandı',
                            cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
                          }
                        : step.status === 'skipped'
                          ? {
                              label: '⏭️ Zaten Hazır',
                              cls: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
                            }
                          : step.status === 'partial'
                            ? {
                                label: '⚠️ Kısmi/Hata',
                                cls: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
                              }
                            : {
                                label: '⏸️ Sırada',
                                cls: 'border-white/[0.1] bg-white/[0.04] text-[#94A3B8]',
                              };

                  return (
                    <div
                      key={step.task.id}
                      className={`rounded-lg border p-3 transition-colors ${
                        step.status === 'running'
                          ? 'border-cyan-400/45 bg-cyan-950/20'
                          : step.status === 'done'
                            ? 'border-emerald-500/30 bg-emerald-950/15'
                            : step.status === 'partial'
                              ? 'border-amber-500/35 bg-amber-950/15'
                              : 'border-white/[0.08] bg-[#131924]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] font-mono text-[10px] font-bold text-[#CBD5E1]">
                            {idx + 1}
                          </span>
                          <span className="text-xs font-semibold text-[#F1F5F9]">
                            {step.task.title}
                          </span>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
                        >
                          {step.status === 'running' && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>{statusBadge.label}</span>
                        </span>
                      </div>
                      {!(step.status === 'running' && step.progress) && (
                        <p className="mt-1.5 pl-7 text-[11px] leading-relaxed text-[#CBD5E1]/90">
                          {step.detail}
                        </p>
                      )}

                      {step.status === 'running' && step.progress && (
                        <div className="mt-2.5 pl-7 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono text-[11px] font-semibold text-cyan-100">
                              {step.progress.counterLabel}
                              {typeof step.progress.etaSeconds === 'number' &&
                              Number.isFinite(step.progress.etaSeconds) &&
                              step.progress.etaSeconds > 0
                                ? ` · ${formatEtaLabel(step.progress.etaSeconds)}`
                                : ''}
                            </span>

                            <span className="font-mono text-[10.5px] text-[#94A3B8]">
                              {formatElapsedClock(
                                Math.max(0, clockNowMs - step.progress.startedAt)
                              )}
                            </span>
                          </div>

                          <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className={`h-full rounded-full bg-gradient-to-r from-cyan-400 to-sky-300 transition-all duration-500 ease-out ${
                                step.progress.percent === 0 ? 'animate-pulse' : ''
                              }`}
                              style={{
                                width: `${Math.max(3, Math.min(100, step.progress.percent))}%`,
                              }}
                            />
                          </div>

                          <p className="truncate text-[11px] text-[#CBD5E1]">
                            {formatCompactActiveLine(step.progress.currentItem || step.detail)}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Already-ready compact green summary pills */}
          {alreadyDoneSummaries.length > 0 && (
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-950/10 px-3.5 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300/90">
                ⏭️ Zaten Hazır Olan Adımlar (Atlandı)
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {alreadyDoneSummaries.map((line, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-200"
                  >
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                    <span>{line}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Polite Colab Credit Protection Note */}
          {(phase === 'finished' || phase === 'stopped') && usedColabInRun && (
            <div className="rounded-lg border border-sky-400/25 bg-sky-950/20 px-3.5 py-2.5 text-[11px] leading-relaxed text-sky-100">
              💡 <strong>Kredi Koruması:</strong> Colab ile işiniz bittiyse{' '}
              <code className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-sky-200">
                Runtime → Disconnect and delete runtime
              </code>{' '}
              yapmayı unutmayın.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.08] bg-[#131924] px-5 py-3.5">
          {phase === 'running' ? (
            <>
              <span className="text-[11px] text-[#94A3B8]">
                {isStopping
                  ? 'Aktif adım güvenle sonlandırılıyor, mevcut kazanımlar korunuyor...'
                  : 'Otopilot çalışıyor — güvenle bekleyebilir veya durdurabilirsiniz.'}
              </span>
              <button
                type="button"
                disabled={isStopping}
                onClick={handleRequestStop}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>{isStopping ? 'Durduruluyor...' : 'Durdur'}</span>
              </button>
            </>
          ) : phase === 'finished' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenRetouchModal();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/12 px-3.5 py-2 text-xs font-semibold text-fuchsia-100 transition-colors hover:bg-fuchsia-500/22"
              >
                <Palette className="h-3.5 w-3.5 text-fuchsia-300" />
                <span>Görsel &amp; Metin Rötuşları</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {hadErrorsOrPartial && currentEvaluation.autopilotTasks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void startAutopilotFlow()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#1A2230] px-3 py-2 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#243044]"
                  >
                    <Play className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Kalanları Tekrar Dene</span>
                  </button>
                )}
                {includeOmniVideo &&
                !liveSteps.some(
                  (s) => s.task.id === 'generate_omni_videos' && s.status === 'done'
                ) ? (
                  <button
                    type="button"
                    onClick={() => void startAutopilotFlow()}
                    className="inline-flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2 text-xs font-bold text-white shadow-sm transition-colors hover:bg-violet-400"
                  >
                    <span>🎬 AI Videolarını Başlat →</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onProceedToFinalRender();
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-bold text-[#0B0F17] shadow-sm transition-colors hover:bg-[#E8AF3C]"
                  >
                    <span>🎬 1080p Final Render’a Git</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </>
          ) : phase === 'stopped' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white"
              >
                Kapat
              </button>
              <button
                type="button"
                onClick={() => void startAutopilotFlow()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] hover:bg-[#E8AF3C]"
              >
                <Rocket className="h-3.5 w-3.5" />
                <span>🔄 Kaldığı Yerden Devam Et</span>
              </button>
            </>
          ) : (
            <div className="flex w-full justify-end">
              <button
                type="button"
                disabled={!canDismiss}
                onClick={onClose}
                className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3.5 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-40"
              >
                Vazgeç
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
