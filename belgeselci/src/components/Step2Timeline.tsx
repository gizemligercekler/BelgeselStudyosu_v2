import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { logAction } from '../utils/clientLogger';
import {
  computeViewportPopoverPosition,
  type ViewportPopoverPosition,
} from '../utils/popoverPosition';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  FileText,
  Download,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Lock,
  Upload,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  RefreshCw,
  AlertCircle,
  FolderOpen,
  Sparkles,
  Save,
  Film,
  Search,
  Check,
  Loader2,
  Clapperboard,
  Trash2,
  Wand2,
  Volume1,
  Volume2,
  VolumeX,
  Bot,
  Copy,
  Terminal,
  Square,
  Rocket,
  Eye,
  FolderSearch,
  Palette,
  Wrench,
  X,
  RotateCcw,
  Zap,
  Target,
  ShieldCheck,
  Music,
  Clock,
} from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  AtmosphereFxMode,
  AtmosphereFxOverride,
  CameraMotionType,
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  clampSubtitleSyncOffsetSec,
  CULTURAL_MOTIFS,
  CULTURAL_MOTIF_IDS,
  CulturalMotifId,
  DEFAULT_CULTURAL_MOTIF_ID,
  DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  DialogueSubtitleEntry,
  DEFAULT_MOTION_THEME_ID,
  EditorSettings,
  FIXED_DISSOLVE_SEC,
  KineticHighlightSelectionMap,
  KineticSubtitleMode,
  MOTION_THEME_IDS,
  MOTION_THEMES,
  MotionThemeId,
  AutoSfxPlanPreviewItem,
  ProjectAnimationsFingerprintResponse,
  RealSfxEvent,
  resolveCulturalMotif,
  resolveMotionTheme,
  SceneCustomSfxConfig,
  SceneMediaType,
  SceneMotionSpec,
  SfxEvent,
  SfxLibraryCategoryStatus,
  SfxLibraryEntryItem,
  StockMediaCandidate,
  QualityAuditReport,
  StudioFlowSettings,
  SubtitleStyleConfig,
  suggestMotionThemeForProject,
  TimelineScene,
  TranscriptSegment,
  UploadedImage,
  ZOOM_SPEED_PRESETS,
} from '../types/editor';
import {
  formatMMSS,
  formatPct,
  formatZoomSpeedPct,
  isStaticSceneMediaType,
  parseTimeInputToSeconds,
  resolveSceneCameraMotion,
  resolveSceneMediaType,
  shiftTimelineFromSec,
  ShiftTimelineFromSecResult,
  validateTimelineEditorialRules,
} from '../utils/timelineMath';
import { segmentsToSrt } from '../utils/mediaUtils';
import {
  forceMuteVideoElement,
  handleForceMuteVideoEvent,
} from '../utils/videoMute';
import {
  buildTimelineJson,
  downloadTextFile,
  generateChaptersAss,
} from '../utils/exportBundle';
import {
  buildKineticCueGroups,
  findActiveKineticState,
  generateKineticAss,
  hasKineticAssDialogueEvents,
} from '../utils/kineticSubtitles';
import { sceneSuppressesOverlaySubtitles } from '../utils/subtitleOverlapShield';
import { formatEtaLabel } from '../utils/autopilotProgress';
import {
  DEFAULT_MOTION_RENDER_CONCURRENCY,
  formatParallelRenderCounter,
} from '../utils/parallelPool';
import {
  ALL_CAMERA_MOTIONS,
  buildProjectMediaUrl,
  CAMERA_MOTION_LABEL_MAP,
  evalCameraMotionCssTransform,
  getMotionBackdropImagePath,
  isVideoPath,
  MOTION_TEMPLATE_LABELS,
  motionSceneNeedsAiBackdrop,
  SCENE_MEDIA_TYPE_META,
} from '../utils/sceneMediaMeta';
import { matchRealSfxForScenes } from '../utils/sfxMatcher';
import {
  AiStudioBotImagePlatform,
  AiStudioBotJobState,
  AiStudioBotTask,
  AiStudioBotVideoModel,
  AutoClassifyMediaIntakeResponse,
  autoFillProjectStock,
  buildProjectAudioUrl,
  cancelMotionBatchRender,
  fetchAiStudioBotStatus,
  fetchAutoSfxPlanPreview,
  fetchProjectAnimationsFingerprintStatus,
  fetchQualityAuditState,
  fetchSfxLibraryItems,
  fetchSfxLibraryStatus,
  fetchUserSfxDefaults,
  fillMissingAiScenesFromArchive,
  fillShortVideoMultiClips,
  getMotionBatchStatus,
  loadProjectTimeline,
  MotionBatchJobStatus,
  OmniVideoJobSpec,
  openProjectOutputFolder,
  PendingMediaIntakeResponse,
  renderProjectMotionGraphics,
  RetryNotice,
  runProjectAiStudioBot,
  runVisionAuditNatural,
  saveMotionBackdropAtomicApi,
  saveProjectCulturalMotifApi,
  saveProjectMotionThemeApi,
  saveProjectTimeline,
  saveUserSfxDefault,
  startMotionBatchRender,
  StockDownloadResponse,
  stopProjectAiStudioBot,
  TranscribeProgress,
  VisionAuditItem,
  VisionAuditResponse,
} from '../services/editorApi';
import {
  DEFAULT_VISUAL_MOOD_PRESET,
  resolveVisualMoodPreset,
  SCENE_LIGHTING_MOOD_IDS,
  SCENE_LIGHTING_MOODS,
  VISUAL_MOOD_PRESET_IDS,
  VISUAL_MOOD_PRESETS,
  type SceneLightingMood,
  type VisualMoodPreset,
} from '../utils/visualMood';
import type { ResyncTimelineResult } from '../utils/audioResync';
import { getSubtitlePreviewPresentation } from './SubtitleStyleEditor';
import {
  ChapterTitleVisual,
  evalChapterTitleAtTime,
  getChapterFadeTiming,
} from './ChapterTitleStyleEditor';
import { EditorialSummaryBar } from './EditorialSummaryBar';
import {
  auditProjectQuality,
  computeAutopilotPlan,
  type AutopilotPlan,
  type QualityIssue,
} from '../utils/workflowGuide';
import { StockMediaPickerDrawer } from './StockMediaPickerDrawer';
import { MotionEditorDrawer } from './MotionEditorDrawer';
import { RetouchModalTab, VisualTextRetouchModal } from './VisualTextRetouchModal';
import { QualityAuditModal } from './QualityAuditModal';
import { OmniVideoDirectorModal } from './OmniVideoDirectorModal';
import { useLiveStudioAudio } from './useLiveStudioAudio';
import {
  loadLiveLayers,
  resolveAdjacentSceneJumpTarget,
  resolveSceneJumpByIndex,
  saveLiveLayers,
  toggleLiveLayer,
  type LiveLayerKey,
  type LiveLayerState,
} from '../utils/livePlayerMath';
import { SceneSfxPopover } from './SceneSfxPopover';
import {
  MotionAtmosphereChoice,
  SceneVisualFxPopover,
} from './SceneVisualFxPopover';
import { ActiveSceneEffectsDock } from './ActiveSceneEffectsDock';
import {
  VisualAndAnimationPreviewModal,
  VisualAndAnimationPreviewMode,
} from './VisualAndAnimationPreviewModal';
import {
  ThemeAndLookPreviewModal,
  type ThemeAndLookSelection,
} from './ThemeAndLookPreviewModal';
import {
  formatActiveLlmRouteBadge,
  resolveLiveColorGradingCss,
} from '../utils/themeLivePreview';
import {
  applySfxPatchToMatchingScenes,
  countScenesSharingSfx,
  resolveEffectiveSceneSfxPath,
  resolveUserDefaultDbForSfxFile,
} from '../utils/sfxPlanner';
import {
  CinemaVfxPreviewOverlay,
  CinemaVfxPreviewProfile,
  resolvePreviewAtmosphereProfiles,
} from './CinemaVfxPreviewOverlay';
import {
  applySceneVfxPatchWithMotionSync,
  type SceneVfxPatch,
} from '../utils/vfxFlatList';
import {
  notifyError,
  notifySuccess,
  notifyWarning,
} from '../utils/soundNotifier';
import {
  applySceneMediaReplacement,
  createSerializedTimelineSaver,
  type SceneSaveFeedbackState,
} from '../utils/sceneMediaReplace';
import type { YoutubeCtaPlacement } from '../types/editor';
import {
  getActiveYoutubeCtaPlacementsAtTime,
  resolveYoutubeCtaPreviewPosition,
} from '../utils/youtubeCtaCatalog';
import { YoutubeCtaOverlayCard } from './YoutubeCtaManagerModal';


// v5.1.0: Unified Live Studio Player — selectable preview layers (Apple-style tactile check chips)
const LIVE_LAYER_CHIPS: ReadonlyArray<{ key: LiveLayerKey; emoji: string; label: string; hint: string }> = [
  { key: 'music', emoji: '🎵', label: 'Müzik', hint: 'Proje fon müziğini (BGM) önizlemede çal' },
  { key: 'sfx', emoji: '🔊', label: 'Ses Efektleri', hint: 'Sahne SFX\'lerini önizlemede çal' },
  { key: 'vfx', emoji: '✨', label: 'Görsel Efektler', hint: 'Atmosfer VFX + renk atmosferi önizlemesi' },
  { key: 'animations', emoji: '🎬', label: 'Animasyonlar', hint: 'Animasyon sahnelerinde render edilmiş .mp4 yerine ham arka planı göster/gizle' },
  { key: 'chapters', emoji: '🏷️', label: 'Bölüm Başlığı', hint: 'Bölüm başlıklarını önizlemede göster' },
  { key: 'subtitles', emoji: '📝', label: 'Altyazılar', hint: 'Kinetik + seçme .SRT altyazılarını önizlemede göster' },
];
const LIVE_PLAYBACK_RATES = [1, 1.25, 1.5] as const;
interface Step2TimelineProps {
  projectSlug: string;
  motionThemeId?: MotionThemeId;
  onChangeMotionThemeId?: (next: MotionThemeId) => void;
  visualMoodPreset?: VisualMoodPreset;
  onChangeVisualMoodPreset?: (next: VisualMoodPreset) => void;
  culturalMotif?: CulturalMotifId;
  onChangeCulturalMotif?: (next: CulturalMotifId) => void;
  onChangeChapterTitles?: (next: ChapterTitleEntry[]) => void;
  audioFileName: string;
  audioObjectUrl: string | null;
  projectAudioStatus?: 'idle' | 'checking' | 'found' | 'missing';
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  kineticSubtitleMode?: KineticSubtitleMode;
  kineticHighlightSelection?: KineticHighlightSelectionMap;
  subtitleSyncOffsetSec?: number;
  subtitleStyle: SubtitleStyleConfig;
  subtitleSourceLabel?: string;
  atmosphereFxMode?: AtmosphereFxMode;
  burnChapterTitles: boolean;
  chapterTitles: ChapterTitleEntry[];
  chapterTitleStyle: ChapterTitleStyleConfig;
  alignmentModelUsed: string;
  activeLlmLabel?: string;
  editorSettings?: EditorSettings;
  isRealigning: boolean;
  realignRetryNotice: RetryNotice | null;
  realignError: string | null;
  transcriptSegments: TranscriptSegment[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  activeSubtitleSegments: TranscriptSegment[];
  scenes: TimelineScene[];
  sfxTrack: SfxEvent[];
  studioFlow: StudioFlowSettings;
  images: UploadedImage[];
  canUndoTimeShift: boolean;
  lastTimeShiftLabel: string;
  focusSceneRequest?: { sceneId?: string; orderNumber?: number; nonce: number } | null;
  autopilotPlan?: AutopilotPlan;
  externalMediaCacheBust?: number;
  openRetouchRequestNonce?: number;
  initialPlayerVolume?: number;
  initialPlayerMuted?: boolean;
  pendingMediaIntake?: PendingMediaIntakeResponse | null;
  isClassifyingMediaIntake?: boolean;
  lastMediaIntakeResult?: AutoClassifyMediaIntakeResponse | null;
  onAutoClassifyMediaIntake?: () => void;
  onRefreshPendingMediaIntake?: () => void;
  onChangePlayerAudioPrefs?: (prefs: { playerVolume: number; playerMuted: boolean }) => void;
  onOpenWorkflowGuide?: () => void;
  onOpenAutopilot?: () => void;
  onChangeZoomSpeed: (nextSpeed: number) => void;
  onToggleSubtitles: (enabled: boolean) => void;
  onChangeKineticSubtitleMode?: (mode: KineticSubtitleMode) => void;
  onToggleChapterTitles: (enabled: boolean) => void;
  onRealignWithHydrogen: () => void;
  onAdjustSceneDuration: (sceneIndex: number, newDurationSec: number) => void;
  onToggleZoomDirection: (sceneIndex: number) => void;
  onChangeSceneMediaType: (sceneIndex: number, nextType: SceneMediaType) => void;
  onChangeSceneCameraMotion: (sceneIndex: number, nextMotion: CameraMotionType) => void;
  onUpdateScene: (sceneIndex: number, patch: Partial<TimelineScene>) => void;
  onBatchUpdateScenes: (updater: (prev: TimelineScene[]) => TimelineScene[]) => void;
  onAutoGenerateSfx: () => SfxEvent[];
  onEnsureProjectSlug: (preferredName?: string) => Promise<string>;
  onReattachAudio: (file: File) => void;
  onProjectAudioDetected?: (detectedAudioFile: string | null, audioStreamUrl?: string | null) => void;
  onReplaceAudio: (
    file: File
  ) => Promise<{
    fileName: string;
    durationSec: number;
    prevDurationSec: number;
    savedToDisk?: boolean;
  }>;
  canUndoAudioReplace?: boolean;
  onProportionalResyncAudio?: (
    prevDurationSec: number,
    newDurationSec: number
  ) => Promise<ResyncTimelineResult>;
  onSmartResyncAudioWithDeepgram?: (
    prevDurationSec: number,
    newDurationSec: number,
    callbacks?: {
      signal?: AbortSignal;
      onProgress?: (p: TranscribeProgress) => void;
      onRetryWait?: (notice: RetryNotice | null) => void;
    }
  ) => Promise<ResyncTimelineResult>;
  onUndoAudioReplace?: () => Promise<void> | void;
  onShiftTimelineFrom: (fromSec: number, deltaSec: number) => ShiftTimelineFromSecResult;
  onUndoLastTimelineShift: () => void;
  onReattachImages: (files: File[]) => void;
  onProceedToExport: () => void;
  youtubeCtaPlacements?: YoutubeCtaPlacement[];
  onOpenYoutubeCtaModal?: () => void;
  seekPlayerRequest?: { sec: number; nonce: number } | null;
  onCurrentPlaybackSecChange?: (sec: number) => void;
  channelName?: string;
  brandLogoUrl?: string | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function findSceneIndexAtTime(scenes: TimelineScene[], t: number): number {
  if (scenes.length === 0) return -1;
  for (let i = 0; i < scenes.length; i++) {
    if (t < scenes[i].endSec || i === scenes.length - 1) {
      return i;
    }
  }
  return scenes.length - 1;
}

function findSubtitleAtTime(
  segments: TranscriptSegment[],
  t: number,
  syncOffsetSec = 0
): string {
  if (segments.length === 0) return '';
  const safeOff =
    syncOffsetSec === 0
      ? 0
      : Number.isFinite(syncOffsetSec)
        ? clampSubtitleSyncOffsetSec(syncOffsetSec)
        : 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const effStart = Math.max(0, seg.startSec + safeOff);
    const effEnd = Math.max(effStart + 0.05, seg.endSec + safeOff);
    if (t >= effStart && t <= effEnd + 0.15) {
      return seg.text;
    }
    if (effStart > t) break;
  }
  return '';
}

interface ResolvedSceneVideoTarget {
  url: string;
  baseUrl: string;
  clipIndex: number;
  clipCount: number;
  localOffsetSec: number;
  playbackRate: number;
  isHoldZoom: boolean;
  holdScale: number;
  clipDurationSec: number;
}

function resolveSceneVideoTarget(
  scene: TimelineScene | null,
  elapsedInSceneSec: number,
  projectSlug: string,
  cacheBust: number,
  zoomSpeedPerSec: number = 0.0065,
  measuredDurations?: Record<string, number>
): ResolvedSceneVideoTarget | null {
  if (!scene) return null;
  const mediaType = resolveSceneMediaType(scene);
  if (isStaticSceneMediaType(mediaType)) return null;

  const clips: Array<{ path: string; durationSec?: number; trimStartSec?: number }> = [];

  if (
    mediaType === 'motion_graphic' &&
    scene.motionSpec?.renderedPath &&
    isVideoPath(scene.motionSpec.renderedPath)
  ) {
    clips.push({ path: scene.motionSpec.renderedPath, durationSec: scene.durationSec });
  } else if (scene.videoClips && scene.videoClips.length > 0) {
    for (const c of scene.videoClips) {
      if (c.path) clips.push(c);
    }
  } else if (scene.filename && isVideoPath(scene.filename)) {
    clips.push({ path: scene.filename, durationSec: scene.durationSec });
  }

  if (clips.length === 0) return null;

  const resolvedUrls = clips
    .map((c) => {
      const base = buildProjectMediaUrl(projectSlug, c.path);
      if (!base) return null;
      const measured = measuredDurations?.[base];
      const knownDur =
        typeof measured === 'number' && Number.isFinite(measured) && measured > 0.2
          ? measured
          : typeof c.durationSec === 'number' && Number.isFinite(c.durationSec) && c.durationSec > 0.2
            ? c.durationSec
            : 8;
      return {
        url: cacheBust > 0 ? `${base}?v=${cacheBust}` : base,
        baseUrl: base,
        durationSec: Math.max(0.5, knownDur),
        trimStartSec: Math.max(0, Number(c.trimStartSec) || 0),
      };
    })
    .filter(
      (x): x is { url: string; baseUrl: string; durationSec: number; trimStartSec: number } =>
        Boolean(x)
    );

  if (resolvedUrls.length === 0) return null;

  const sceneDur = Math.max(0.5, Number(scene.durationSec) || 8);
  const totalRawDur = resolvedUrls.reduce((acc, c) => acc + c.durationSec, 0);
  const safeElapsed = Math.max(0, elapsedInSceneSec);

  // Strict 0-Loop preview: gentle slow-mo down to 0.75x if total clip duration < scene duration,
  // then hold last frame with subtle CSS Ken Burns zoom instead of ever rewinding/looping!
  const playbackRate =
    mediaType !== 'motion_graphic' && totalRawDur < sceneDur - 0.1
      ? Math.max(0.75, totalRawDur / sceneDur)
      : 1.0;

  let cursor = 0;
  for (let i = 0; i < resolvedUrls.length; i++) {
    const clip = resolvedUrls[i];
    const effClipDur = clip.durationSec / playbackRate;
    if (safeElapsed < cursor + effClipDur) {
      const localElapsed = Math.max(0, (safeElapsed - cursor) * playbackRate);
      return {
        url: clip.url,
        baseUrl: clip.baseUrl,
        clipIndex: i,
        clipCount: resolvedUrls.length,
        localOffsetSec: clip.trimStartSec + Math.min(Math.max(0, clip.durationSec - 0.04), localElapsed),
        playbackRate,
        isHoldZoom: false,
        holdScale: 1.0,
        clipDurationSec: clip.durationSec,
      };
    }
    cursor += effClipDur;
  }

  // All clips finished before scene end -> stay on final frame of last clip with smooth CSS Ken Burns zoom
  const lastClip = resolvedUrls[resolvedUrls.length - 1];
  const holdElapsed = Math.max(0, safeElapsed - cursor);
  const holdZoomRate = Math.max(0.008, zoomSpeedPerSec * 2.5);
  const holdScale = Math.min(1.22, 1.0 + holdElapsed * holdZoomRate);

  return {
    url: lastClip.url,
    baseUrl: lastClip.baseUrl,
    clipIndex: resolvedUrls.length - 1,
    clipCount: resolvedUrls.length,
    localOffsetSec: lastClip.trimStartSec + Math.max(0, lastClip.durationSec - 0.05),
    playbackRate,
    isHoldZoom: true,
    holdScale,
    clipDurationSec: lastClip.durationSec,
  };
}

function resolveSceneImageUrl(
  scene: TimelineScene | null,
  projectSlug: string,
  imageUrlByFilename: Map<string, string>,
  imageUrlByOrderNumber: Map<number, string>,
  cacheBust: number
): string | undefined {
  if (!scene) return undefined;
  const mediaType = resolveSceneMediaType(scene);
  if (!isStaticSceneMediaType(mediaType)) return undefined;

  const directBlob = imageUrlByFilename.get(scene.filename);
  if (directBlob) return directBlob;

  const serverUrl = buildProjectMediaUrl(projectSlug, scene.filename);
  if (serverUrl) {
    return cacheBust > 0 ? `${serverUrl}?v=${cacheBust}` : serverUrl;
  }

  if (mediaType === 'ai_image' || !scene.filename.startsWith('media/')) {
    const byOrderBlob = imageUrlByOrderNumber.get(scene.orderNumber);
    if (byOrderBlob) return byOrderBlob;
  }

  return undefined;
}

const PLAYER_AUDIO_PREFS_KEY = 'belgeselci_player_audio_prefs_v1';

function loadPlayerAudioPrefs(): { volume: number; muted: boolean } {
  try {
    const raw = window.localStorage.getItem(PLAYER_AUDIO_PREFS_KEY);
    if (!raw) return { volume: 1, muted: false };
    const parsed = JSON.parse(raw) as { volume?: unknown; muted?: unknown };
    const vol =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(1, parsed.volume))
        : 1;
    const muted = Boolean(parsed.muted);
    return { volume: vol, muted };
  } catch {
    return { volume: 1, muted: false };
  }
}

export const Step2Timeline: React.FC<Step2TimelineProps> = ({
  projectSlug,
  motionThemeId,
  onChangeMotionThemeId,
  visualMoodPreset = DEFAULT_VISUAL_MOOD_PRESET,
  onChangeVisualMoodPreset,
  culturalMotif = DEFAULT_CULTURAL_MOTIF_ID,
  onChangeCulturalMotif,
  onChangeChapterTitles,
  audioFileName,
  audioObjectUrl,
  projectAudioStatus = 'idle',
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  kineticSubtitleMode = 'highlights',
  kineticHighlightSelection,
  subtitleSyncOffsetSec = DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  subtitleStyle,
  subtitleSourceLabel,
  atmosphereFxMode = 'subtle',
  burnChapterTitles,
  chapterTitles,
  chapterTitleStyle,
  alignmentModelUsed,
  activeLlmLabel,
  editorSettings = {
    customApiKey: '',
    deepgramApiKey: '',
    deepgramModel: 'nova-3',
    alignmentModel: 'gemini-4-helium',
    llmProvider: 'gemini',
  } as EditorSettings,
  isRealigning,
  realignRetryNotice,
  realignError,
  transcriptSegments,
  selectiveSubtitles,
  activeSubtitleSegments,
  scenes,
  sfxTrack,
  studioFlow,
  images,
  canUndoTimeShift,
  lastTimeShiftLabel,
  focusSceneRequest,
  autopilotPlan: externalAutopilotPlan,
  externalMediaCacheBust = 0,
  openRetouchRequestNonce = 0,
  initialPlayerVolume,
  initialPlayerMuted,
  pendingMediaIntake,
  isClassifyingMediaIntake = false,
  lastMediaIntakeResult,
  onAutoClassifyMediaIntake,
  onRefreshPendingMediaIntake,
  onChangePlayerAudioPrefs,
  onOpenWorkflowGuide,
  onOpenAutopilot,
  onChangeZoomSpeed,
  onToggleSubtitles,
  onChangeKineticSubtitleMode,
  onToggleChapterTitles,
  onRealignWithHydrogen,
  onAdjustSceneDuration,
  onChangeSceneMediaType,
  onChangeSceneCameraMotion,
  onUpdateScene,
  onBatchUpdateScenes,
  onAutoGenerateSfx,
  onEnsureProjectSlug,
  onReattachAudio,
  onProjectAudioDetected,
  onReplaceAudio,
  canUndoAudioReplace = false,
  onProportionalResyncAudio,
  onSmartResyncAudioWithDeepgram,
  onUndoAudioReplace,
  onShiftTimelineFrom,
  onUndoLastTimelineShift,
  onReattachImages,
  onProceedToExport,
  youtubeCtaPlacements = [],
  onOpenYoutubeCtaModal,
  seekPlayerRequest = null,
  onCurrentPlaybackSecChange,
  channelName,
  brandLogoUrl = null,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const playerWrapperRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const reattachAudioInputRef = useRef<HTMLInputElement>(null);
  const replaceAudioInputRef = useRef<HTMLInputElement>(null);
  const reattachImagesInputRef = useRef<HTMLInputElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [showTranscript, setShowTranscript] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editingDraft, setEditingDraft] = useState<Record<string, string>>({});

  // Persistent Player Volume & Mute Controls (controls both preview narration audio and video clip audio)
  const initialAudioPrefs = useMemo(() => loadPlayerAudioPrefs(), []);
  const [playerVolume, setPlayerVolume] = useState<number>(() =>
    typeof initialPlayerVolume === 'number' && Number.isFinite(initialPlayerVolume)
      ? Math.max(0, Math.min(1, initialPlayerVolume))
      : initialAudioPrefs.volume
  );
  const [isPlayerMuted, setIsPlayerMuted] = useState<boolean>(() =>
    typeof initialPlayerMuted === 'boolean' ? initialPlayerMuted : initialAudioPrefs.muted
  );
  const lastNonZeroVolumeRef = useRef<number>(
    (typeof initialPlayerVolume === 'number' && initialPlayerVolume > 0.01
      ? initialPlayerVolume
      : initialAudioPrefs.volume) > 0.01
      ? typeof initialPlayerVolume === 'number' && initialPlayerVolume > 0.01
        ? initialPlayerVolume
        : initialAudioPrefs.volume
      : 0.85
  );

  // Sync external server hydration (GET /api/studio-defaults) into local player audio controls
  useEffect(() => {
    if (typeof initialPlayerVolume === 'number' && Number.isFinite(initialPlayerVolume)) {
      const clamped = Math.max(0, Math.min(1, initialPlayerVolume));
      setPlayerVolume((prev) => (Math.abs(prev - clamped) > 0.001 ? clamped : prev));
      if (clamped > 0.01) lastNonZeroVolumeRef.current = clamped;
    }
  }, [initialPlayerVolume]);

  useEffect(() => {
    if (typeof initialPlayerMuted === 'boolean') {
      setIsPlayerMuted((prev) => (prev !== initialPlayerMuted ? initialPlayerMuted : prev));
    }
  }, [initialPlayerMuted]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        PLAYER_AUDIO_PREFS_KEY,
        JSON.stringify({ volume: playerVolume, muted: isPlayerMuted })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [playerVolume, isPlayerMuted]);

  const handleTogglePlayerMute = useCallback(() => {
    const nextMuted = !isPlayerMuted;
    let nextVol = playerVolume;
    if (!nextMuted && playerVolume <= 0.001) {
      nextVol = lastNonZeroVolumeRef.current || 0.85;
      setPlayerVolume(nextVol);
    }
    setIsPlayerMuted(nextMuted);
    onChangePlayerAudioPrefs?.({ playerVolume: nextVol, playerMuted: nextMuted });
  }, [isPlayerMuted, playerVolume, onChangePlayerAudioPrefs]);

  const handleChangePlayerVolumePct = useCallback(
    (pct: number) => {
      const clampedPct = Math.max(0, Math.min(100, Math.round(pct)));
      const nextVol = clampedPct / 100;
      const nextMuted = nextVol <= 0.001;
      setPlayerVolume(nextVol);
      if (!nextMuted) {
        lastNonZeroVolumeRef.current = nextVol;
      }
      setIsPlayerMuted(nextMuted);
      onChangePlayerAudioPrefs?.({ playerVolume: nextVol, playerMuted: nextMuted });
    },
    [onChangePlayerAudioPrefs]
  );

  // Faz 2 & 3B Hybrid UI states
  const [openStockPickerSceneId, setOpenStockPickerSceneId] = useState<string | null>(null);
  const [openMotionEditorSceneId, setOpenMotionEditorSceneId] = useState<string | null>(null);
  const [mediaCacheBust, setMediaCacheBust] = useState<number>(0);

  // v4.7.7 + v4.8.1 + v5.0.1: Per-scene real SFX library, 0-quota auto-match preview, user defaults & 1-click SFX filter
  const [sfxLibraryItems, setSfxLibraryItems] = useState<SfxLibraryEntryItem[]>([]);
  const [userSfxDefaults, setUserSfxDefaults] = useState<Record<string, number>>({});
  const [isLoadingSfxLibrary, setIsLoadingSfxLibrary] = useState(false);
  const sfxLibraryLoadedRef = useRef(false);
  const [autoSfxPreviewMap, setAutoSfxPreviewMap] = useState<Record<string, AutoSfxPlanPreviewItem>>({});
  const [realSfxCategories, setRealSfxCategories] = useState<SfxLibraryCategoryStatus[]>([]);
  const [onlySfxScenes, setOnlySfxScenes] = useState(false);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const reloadSfxStatus = () => {
      void fetchSfxLibraryStatus()
        .then((res) => {
          if (cancelled) return;
          if (Array.isArray(res?.categories)) {
            setRealSfxCategories(res.categories);
          }
          if (res?.userDefaults && typeof res.userDefaults === 'object') {
            setUserSfxDefaults(res.userDefaults);
          }
        })
        .catch(() => undefined);
    };
    reloadSfxStatus();

    const handleSfxDefaultsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ userDefaults?: Record<string, number> }>).detail;
      if (detail?.userDefaults && typeof detail.userDefaults === 'object') {
        setUserSfxDefaults(detail.userDefaults);
      } else {
        void fetchUserSfxDefaults()
          .then((defaults) => {
            if (!cancelled && defaults && typeof defaults === 'object') {
              setUserSfxDefaults(defaults);
            }
          })
          .catch(() => undefined);
      }
      reloadSfxStatus();
    };
    window.addEventListener('belgesel:sfx-defaults-changed', handleSfxDefaultsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('belgesel:sfx-defaults-changed', handleSfxDefaultsChanged);
    };
  }, []);

  // v5.0.8 Single Source of Truth: live-compute the exact realSfxConfig events that Step3Export/render_v2 will mix (respecting user_sfx_defaults)
  const matchedRealSfxBySceneIndex = useMemo(() => {
    const map = new Map<number, RealSfxEvent>();
    if (realSfxCategories.length === 0 || scenes.length === 0) return map;
    const events = matchRealSfxForScenes(scenes, realSfxCategories, {
      userDefaults: userSfxDefaults,
      strictPlannedOnly: true,
    });
    for (const ev of events) {
      if (typeof ev.sceneIndex === 'number') {
        map.set(ev.sceneIndex, ev);
      }
    }
    return map;
  }, [scenes, realSfxCategories, userSfxDefaults]);

  const isSfxRelatedScene = useCallback(
    (sc: TimelineScene, sceneIdx?: number) => {
      if (sc.muteAutoSfx === true) return true;
      if (sc.customSfx && typeof sc.customSfx.path === 'string' && sc.customSfx.path.trim()) {
        return true;
      }
      if (
        Array.isArray(sc.extraSfx) &&
        sc.extraSfx.some((item) => item && typeof item.path === 'string' && item.path.trim().length > 0)
      ) {
        return true;
      }
      if (typeof sceneIdx === 'number' && matchedRealSfxBySceneIndex.has(sceneIdx)) {
        return true;
      }
      const autoMatch =
        autoSfxPreviewMap[sc.id] || autoSfxPreviewMap[`order:${sc.orderNumber}`] || null;
      return Boolean(autoMatch && autoMatch.kind !== 'none');
    },
    [autoSfxPreviewMap, matchedRealSfxBySceneIndex]
  );

  const sfxRelatedScenesCount = useMemo(
    () => scenes.filter((sc, idx) => isSfxRelatedScene(sc, idx)).length,
    [scenes, isSfxRelatedScene]
  );

  const displayedSceneEntries = useMemo(() => {
    const allEntries = scenes.map((scene, idx) => ({ scene, idx }));
    if (!onlySfxScenes) return allEntries;
    return allEntries.filter(({ scene, idx }) => isSfxRelatedScene(scene, idx));
  }, [scenes, onlySfxScenes, isSfxRelatedScene]);

  const ensureSfxLibraryLoaded = useCallback(() => {
    if (sfxLibraryLoadedRef.current) return;
    sfxLibraryLoadedRef.current = true;
    setIsLoadingSfxLibrary(true);
    Promise.all([
      fetchSfxLibraryItems(),
      fetchUserSfxDefaults().catch(() => ({} as Record<string, number>)),
    ])
      .then(([res, defaults]) => {
        setSfxLibraryItems(Array.isArray(res.items) ? res.items : []);
        if (defaults && typeof defaults === 'object') {
          setUserSfxDefaults(defaults);
        }
      })
      .catch(() => {
        sfxLibraryLoadedRef.current = false;
      })
      .finally(() => {
        setIsLoadingSfxLibrary(false);
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchUserSfxDefaults()
      .then((defaults) => {
        if (!cancelled && defaults && typeof defaults === 'object') {
          setUserSfxDefaults(defaults);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const sfxPreviewSignature = useMemo(
    () =>
      scenes
        .map(
          (sc) =>
            `${sc.id}:${sc.orderNumber}:${sc.startSec}:${sc.mediaType || ''}:${sc.cleanTitle || ''}:${(sc.matchedExcerpt || sc.transcriptSnippet || '').slice(0, 120)}:${sc.muteAutoSfx ? 'm' : ''}:${sc.customSfx?.path || ''}`
        )
        .join('|'),
    [scenes]
  );

  useEffect(() => {
    if (scenes.length === 0) {
      setAutoSfxPreviewMap({});
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void fetchAutoSfxPlanPreview(scenes).then((items) => {
        if (cancelled) return;
        const map: Record<string, AutoSfxPlanPreviewItem> = {};
        for (const it of items) {
          if (it.sceneId) map[it.sceneId] = it;
          map[`order:${it.orderNumber}`] = it;
        }
        setAutoSfxPreviewMap(map);
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sfxPreviewSignature, scenes]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Sync external cache-busting updates triggered by AutopilotModal
  useEffect(() => {
    if (externalMediaCacheBust > 0) {
      setMediaCacheBust(externalMediaCacheBust);
    }
  }, [externalMediaCacheBust]);

  // Clean Studio Modals: 🎨 Görsel & Metin Rötuşları + 🧰 Gelişmiş Araçlar + 🕵️ YZ Son Kontrol
  const [retouchModalOpen, setRetouchModalOpen] = useState(false);
  const [retouchInitialTab, setRetouchInitialTab] = useState<RetouchModalTab>('ai_images');
  const [advancedToolsOpen, setAdvancedToolsOpen] = useState(false);
  const [advancedToolsTab, setAdvancedToolsTab] = useState<
    'all' | 'media' | 'aibot' | 'motion_sfx' | 'timing_audio'
  >('all');
  const [forensicAuditOpen, setForensicAuditOpen] = useState(false);
  const [forensicAuditReport, setForensicAuditReport] = useState<QualityAuditReport | null>(null);

  useEffect(() => {
    const slug = projectSlug.trim();
    if (!slug) {
      setForensicAuditReport(null);
      return;
    }
    let active = true;
    void fetchQualityAuditState(slug)
      .then((res) => {
        if (active) setForensicAuditReport(res.report);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [projectSlug]);

  const forensicCriticalCount = forensicAuditReport?.stats?.criticalCount ?? 0;

  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [isFillingMultiClips, setIsFillingMultiClips] = useState(false);
  const [measuredClipDurations, setMeasuredClipDurations] = useState<Record<string, number>>({});
  const [autoFillBanner, setAutoFillBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [isRenderingAllMotion, setIsRenderingAllMotion] = useState(false);
  const [isStoppingAllMotion, setIsStoppingAllMotion] = useState(false);
  const [motionRenderProgress, setMotionRenderProgress] = useState<{
    current: number;
    total: number;
    sceneTitle: string;
    completed: number;
    failed: number;
    concurrency: number;
    etaSeconds: number | null;
    counterLabel: string;
  } | null>(null);
  const motionBatchPollTimerRef = useRef<number | null>(null);
  const motionBatchPollInFlightRef = useRef(false);
  const motionBatchActiveSlugRef = useRef<string | null>(null);
  const appliedMotionBatchKeysRef = useRef<Set<string>>(new Set());
  const motionBatchFinalizedRunRef = useRef<string | null>(null);
  const latestScenesForMotionRef = useRef<TimelineScene[]>(scenes);
  latestScenesForMotionRef.current = scenes;
  const [renderingMotionSceneId, setRenderingMotionSceneId] = useState<string | null>(null);
  const [motionBanner, setMotionBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [sfxBanner, setSfxBanner] = useState<{
    kind: 'success' | 'warning';
    message: string;
  } | null>(null);

  const [isSavingTimeline, setIsSavingTimeline] = useState(false);
  const [saveTimelineBanner, setSaveTimelineBanner] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const mediaSaveQueueRef = useRef(createSerializedTimelineSaver());
  const [sceneSaveStatus, setSceneSaveStatus] = useState<
    Record<string, SceneSaveFeedbackState>
  >({});

  const [isSyncingAiBot, setIsSyncingAiBot] = useState(false);
  const [aiSyncBanner, setAiSyncBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [copiedBotCmd, setCopiedBotCmd] = useState(false);

  // Categorized "🧰 Araçlar ▾" dropdown menu state (v4.7.0)
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);

  // v4.9.2: Project-isolated 5-Broadcast Theme Selector Pill
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const [isSavingMotionTheme, setIsSavingMotionTheme] = useState(false);
  const [themeRefreshBanner, setThemeRefreshBanner] = useState<{
    themeName: string;
    sceneIds: string[];
  } | null>(null);

  const suggestedMotionThemeId = useMemo<MotionThemeId>(
    () => suggestMotionThemeForProject(projectSlug, audioFileName),
    [projectSlug, audioFileName]
  );
  const effectiveMotionThemeId: MotionThemeId =
    motionThemeId ?? suggestedMotionThemeId ?? DEFAULT_MOTION_THEME_ID;
  const activeMotionTheme = useMemo(
    () => resolveMotionTheme(effectiveMotionThemeId),
    [effectiveMotionThemeId]
  );

  // v4.9.6: Project-isolated Visual Mood Preset ("🌓 Atmosfer") Pill
  const [moodMenuOpen, setMoodMenuOpen] = useState(false);
  const moodMenuRef = useRef<HTMLDivElement | null>(null);
  const effectiveVisualMoodPreset = resolveVisualMoodPreset(visualMoodPreset);
  const activeVisualMoodMeta = VISUAL_MOOD_PRESETS[effectiveVisualMoodPreset];

  // v5.0.1: Project-isolated Cultural Architectural Motif ("🏛️ Motif") Pill
  const [motifMenuOpen, setMotifMenuOpen] = useState(false);
  const motifMenuRef = useRef<HTMLDivElement | null>(null);
  const [isSavingCulturalMotif, setIsSavingCulturalMotif] = useState(false);
  const [themeLookPreviewOpen, setThemeLookPreviewOpen] = useState(false);
  const activeCulturalMotifMeta = useMemo(
    () => resolveCulturalMotif(culturalMotif),
    [culturalMotif]
  );

  useEffect(() => {
    if (!toolsMenuOpen && !themeMenuOpen && !moodMenuOpen && !motifMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (toolsMenuOpen && toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
      if (themeMenuOpen && themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
      if (moodMenuOpen && moodMenuRef.current && !moodMenuRef.current.contains(e.target as Node)) {
        setMoodMenuOpen(false);
      }
      if (motifMenuOpen && motifMenuRef.current && !motifMenuRef.current.contains(e.target as Node)) {
        setMotifMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolsMenuOpen(false);
        setThemeMenuOpen(false);
        setMoodMenuOpen(false);
        setMotifMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [toolsMenuOpen, themeMenuOpen, moodMenuOpen, motifMenuOpen]);

  // Ripple Time Shift (±sn) & Replace Audio + 0-Quota Resync feedback state (v4.7.0)
  const [timeShiftFromInput, setTimeShiftFromInput] = useState('00:00');
  const [timeShiftDeltaInput, setTimeShiftDeltaInput] = useState('+1.75');
  const [timeShiftBanner, setTimeShiftBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [replaceAudioBanner, setReplaceAudioBanner] = useState<{
    kind: 'success' | 'error';
    message: string;
    prevDurationSec?: number;
    newDurationSec?: number;
    savedToDisk?: boolean;
    resyncResult?: ResyncTimelineResult | null;
  } | null>(null);
  const [isResyncingAudio, setIsResyncingAudio] = useState<'proportional' | 'deepgram' | null>(
    null
  );
  const [resyncProgressMsg, setResyncProgressMsg] = useState<string | null>(null);
  const [staleMotionIdsAfterResync, setStaleMotionIdsAfterResync] = useState<string[]>([]);
  const [animFingerprintStatus, setAnimFingerprintStatus] =
    useState<ProjectAnimationsFingerprintResponse | null>(null);
  const [isCheckingAnimFingerprint, setIsCheckingAnimFingerprint] = useState(false);

  // Map filename & orderNumber -> objectUrl for instant preview lookup (supports both exact filename and numbered hybrid AI images)
  const { imageUrlByFilename, imageUrlByOrderNumber } = useMemo(() => {
    const byName = new Map<string, string>();
    const byOrder = new Map<number, string>();
    for (const img of images) {
      if (img.objectUrl) {
        byName.set(img.filename, img.objectUrl);
        if (!byOrder.has(img.orderNumber)) {
          byOrder.set(img.orderNumber, img.objectUrl);
        }
      }
    }
    return { imageUrlByFilename: byName, imageUrlByOrderNumber: byOrder };
  }, [images]);

  const editorialReport = useMemo(
    () => validateTimelineEditorialRules(scenes, studioFlow),
    [scenes, studioFlow]
  );

  const qualityAudit = useMemo(
    () =>
      auditProjectQuality({
        projectSlug,
        audioFileName,
        totalAudioDuration,
        transcriptSegments,
        chapterTitles,
        selectiveSubtitles,
        scenes,
        uploadedImageFilenames: images.map((im) => im.filename),
      }),
    [
      projectSlug,
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      scenes,
      images,
    ]
  );

  const [highlightedSceneId, setHighlightedSceneId] = useState<string | null>(null);

  const stockScenesStats = useMemo(() => {
    let totalStock = 0;
    let missingStock = 0;
    let readyStockVideo = 0;
    for (const sc of scenes) {
      const mt = resolveSceneMediaType(sc);
      if (mt === 'stock_video') {
        totalStock += 1;
        const hasClip = Boolean(
          (sc.videoClips && sc.videoClips.some((c) => c.path && c.path.startsWith('media/'))) ||
            (sc.filename && sc.filename.startsWith('media/') && isVideoPath(sc.filename))
        );
        if (hasClip) {
          readyStockVideo += 1;
        } else {
          missingStock += 1;
        }
      } else if (mt === 'stock_image') {
        totalStock += 1;
        const hasImg = Boolean(
          imageUrlByFilename.has(sc.filename) ||
            (sc.filename && sc.filename.startsWith('media/') && sc.status === 'ready')
        );
        if (!hasImg) missingStock += 1;
      }
    }
    return { totalStock, missingStock, readyStockVideo };
  }, [scenes, imageUrlByFilename]);

  const motionScenesStats = useMemo(() => {
    let totalMotion = 0;
    let missingMotion = 0;
    for (const sc of scenes) {
      if (resolveSceneMediaType(sc) !== 'motion_graphic') continue;
      totalMotion += 1;
      const hasRendered = Boolean(
        sc.motionSpec?.renderedPath &&
          sc.motionSpec.renderedPath.startsWith('media/') &&
          sc.status === 'ready'
      );
      if (!hasRendered) missingMotion += 1;
    }
    return { totalMotion, missingMotion };
  }, [scenes]);

  const missingAiImagesCount = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        if (mt === 'motion_graphic') {
          return motionSceneNeedsAiBackdrop({ mediaType: mt, motionSpec: sc.motionSpec });
        }
        if (mt !== 'ai_image') return false;
        const hasBlob =
          imageUrlByFilename.has(sc.filename) || imageUrlByOrderNumber.has(sc.orderNumber);
        const hasLocal = Boolean(projectSlug && buildProjectMediaUrl(projectSlug, sc.filename));
        return !hasBlob && !hasLocal;
      }).length,
    [scenes, imageUrlByFilename, imageUrlByOrderNumber, projectSlug]
  );

  const missingAiVideosCount = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        if (mt !== 'ai_video') return false;
        const hasClip = Boolean(
          sc.videoClips && sc.videoClips.some((c) => c.path && c.path.startsWith('media/'))
        );
        const hasFile = Boolean(sc.filename && sc.filename.startsWith('media/') && isVideoPath(sc.filename));
        return !hasClip && !hasFile;
      }).length,
    [scenes]
  );

  const totalAiVideoScenesCount = useMemo(
    () => scenes.filter((sc) => resolveSceneMediaType(sc) === 'ai_video').length,
    [scenes]
  );

  const isAiVideoDisabled =
    (studioFlow.sceneRatios?.ai_video ?? 0) <= 0 && totalAiVideoScenesCount === 0;

  const totalAiScenesCount = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        if (mt === 'ai_image' || mt === 'ai_video') return true;
        return mt === 'motion_graphic' && sc.motionSpec?.data?.needsAiBackdrop === true;
      }).length,
    [scenes]
  );

  const aiBotCliCommand = useMemo(() => {
    const slugDisplay = projectSlug || '<proje_adi>';
    const taskFlag =
      missingAiImagesCount > 0 && missingAiVideosCount > 0
        ? 'all'
        : missingAiVideosCount > 0
          ? 'videos'
          : 'images';
    return `python bot.py --timeline "../projects/${slugDisplay}/timeline.json" --task ${taskFlag} --mode auto`;
  }, [projectSlug, missingAiImagesCount, missingAiVideosCount]);

  // Sync native browser fullscreen exit
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const enterFullscreen = useCallback(async () => {
    setIsFullscreen(true);
    const el = playerWrapperRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
      } catch {
        // Fallback cinema overlay remains active
      }
    }
  }, []);

  const exitFullscreen = useCallback(async () => {
    setIsFullscreen(false);
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  // Sync playhead via requestAnimationFrame when playing
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameTsRef.current = null;
      return;
    }

    const tick = (now: number) => {
      const audioEl = audioRef.current;
      if (audioEl && audioObjectUrl) {
        const current = audioEl.currentTime;
        setPlayheadSec(current);
        if (audioEl.ended || current >= totalAudioDuration) {
          setIsPlaying(false);
          setPlayheadSec(totalAudioDuration);
          return;
        }
      } else {
        if (lastFrameTsRef.current !== null) {
          const dt = (now - lastFrameTsRef.current) / 1000;
          setPlayheadSec((prev) => {
            const next = prev + dt;
            if (next >= totalAudioDuration) {
              setIsPlaying(false);
              return totalAudioDuration;
            }
            return next;
          });
        }
        lastFrameTsRef.current = now;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, audioObjectUrl, totalAudioDuration]);

  // Pause audio on unmount
  useEffect(() => {
    const el = audioRef.current;
    return () => {
      el?.pause();
    };
  }, []);

  const seekTo = useCallback(
    (sec: number, autoPlay?: boolean) => {
      const clamped = clamp(sec, 0, Math.max(0, totalAudioDuration - 0.05));
      setPlayheadSec(clamped);
      const el = audioRef.current;
      if (el && audioObjectUrl) {
        el.currentTime = clamped;
        if (autoPlay) {
          el.play()
            .then(() => setIsPlaying(true))
            .catch(() => setIsPlaying(false));
        }
      } else if (autoPlay) {
        setIsPlaying(true);
      }
    },
    [audioObjectUrl, totalAudioDuration]
  );

  const scrollToTimelineSceneCard = useCallback((sceneId: string, highlightMs = 1800) => {
    if (!sceneId) return;
    setHighlightedSceneId(sceneId);
    const el =
      document.querySelector<HTMLElement>(`[data-scene-id="${CSS.escape ? CSS.escape(sceneId) : sceneId}"]`) ||
      document.getElementById(`timeline-scene-card-${sceneId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedSceneId((curr) => (curr === sceneId ? null : curr));
      highlightTimerRef.current = null;
    }, highlightMs);
  }, []);

  const scrollToPreviewPlayer = useCallback(() => {
    const playerEl = playerWrapperRef.current;
    if (!playerEl) return;
    playerEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const jumpToTimelineScene = useCallback(
    (target: { sceneId?: string; orderNumber?: number }) => {
      const matched =
        scenes.find(
          (sc) =>
            (target.sceneId && sc.id === target.sceneId) ||
            (typeof target.orderNumber === 'number' && sc.orderNumber === target.orderNumber)
        ) || null;
      if (!matched) return;
      if (onlySfxScenes && !isSfxRelatedScene(matched)) {
        setOnlySfxScenes(false);
      }
      seekTo(matched.startSec, false);
      window.setTimeout(() => {
        scrollToTimelineSceneCard(matched.id, 1800);
      }, 60);
    },
    [scenes, seekTo, scrollToTimelineSceneCard, onlySfxScenes, isSfxRelatedScene]
  );

  useEffect(() => {
    if (!focusSceneRequest) return;
    jumpToTimelineScene(focusSceneRequest);
  }, [focusSceneRequest, jumpToTimelineScene]);

  useEffect(() => {
    if (!seekPlayerRequest) return;
    seekTo(seekPlayerRequest.sec, false);
    scrollToPreviewPlayer();
  }, [seekPlayerRequest, seekTo, scrollToPreviewPlayer]);

  useEffect(() => {
    onCurrentPlaybackSecChange?.(playheadSec);
  }, [playheadSec, onCurrentPlaybackSecChange]);

  const activeYoutubeCtaPlacements = useMemo(
    () => getActiveYoutubeCtaPlacementsAtTime(youtubeCtaPlacements, playheadSec),
    [youtubeCtaPlacements, playheadSec]
  );

  const handleQualityIssueJump = (issue: QualityIssue) => {
    logAction('Timeline', `3 seviyeli uyarıdan sahneye gidildi: ${issue.title}`, {
      projectSlug: projectSlug || undefined,
      sceneNumber: issue.orderNumber,
      sceneId: issue.sceneId,
      severity: issue.severity,
    });
    jumpToTimelineScene({ sceneId: issue.sceneId, orderNumber: issue.orderNumber });
  };

  const togglePlayPause = useCallback(() => {
    const el = audioRef.current;
    if (isPlaying) {
      el?.pause();
      setIsPlaying(false);
      return;
    }

    const startPos = playheadSec >= totalAudioDuration - 0.15 ? 0 : playheadSec;
    if (el && audioObjectUrl) {
      el.currentTime = startPos;
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      setPlayheadSec(startPos);
      setIsPlaying(true);
    }
  }, [isPlaying, playheadSec, totalAudioDuration, audioObjectUrl]);

  // Compute active scene & dissolve overlap
  const dissolveSec =
    typeof studioFlow.transitionDurationSec === 'number' &&
    studioFlow.transitionDurationSec >= 0
      ? studioFlow.transitionDurationSec
      : FIXED_DISSOLVE_SEC;

  const activeIdx = findSceneIndexAtTime(scenes, playheadSec);
  const activeScene = activeIdx >= 0 ? scenes[activeIdx] : null;

  // v5.1.0 + v5.1.1: Unified Live Studio Player — single layer bar, real BGM + SFX playback
  const [liveLayers, setLiveLayers] = useState<LiveLayerState>(() => loadLiveLayers());
  const [liveRate, setLiveRate] = useState<(typeof LIVE_PLAYBACK_RATES)[number]>(1);
  const setLiveLayerExplicit = (key: LiveLayerKey, value: boolean) => {
    setLiveLayers((prev) => {
      if (prev[key] === value) return prev;
      const next = { ...prev, [key]: value };
      saveLiveLayers(next);
      return next;
    });
  };
  const handleToggleLiveLayer = (key: LiveLayerKey) => {
    if (key === 'chapters' && chapterTitles.length > 0) {
      const nextOn = !(liveLayers.chapters && burnChapterTitles);
      setLiveLayerExplicit('chapters', nextOn);
      onToggleChapterTitles(nextOn);
      return;
    }
    if (key === 'subtitles') {
      const hasAnySubSource =
        kineticSourceSegments.length > 0 || activeSubtitleSegments.length > 0;
      const effectiveOn =
        liveLayers.subtitles && (kineticSubtitleMode !== 'off' || burnSubtitles);
      const nextOn = !effectiveOn;
      setLiveLayerExplicit('subtitles', nextOn);
      if (nextOn && hasAnySubSource && kineticSubtitleMode === 'off' && !burnSubtitles) {
        if (kineticSourceSegments.length > 0) {
          onChangeKineticSubtitleMode?.('highlights');
        } else if (activeSubtitleSegments.length > 0) {
          onToggleSubtitles(true);
        }
      }
      return;
    }
    setLiveLayers((prev) => {
      const next = toggleLiveLayer(prev, key);
      saveLiveLayers(next);
      return next;
    });
  };
  const liveAudio = useLiveStudioAudio({
    projectSlug: projectSlug || null,
    scenes,
    activeIdx,
    isPlaying,
    playheadSec,
    playbackRate: liveRate,
    masterVolume: isPlayerMuted || playerVolume <= 0.001 ? 0 : playerVolume,
    layers: liveLayers,
    matchedRealSfxBySceneIndex,
    autoSfxPreviewMap,
    userSfxDefaults,
  });
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = liveRate;
  }, [liveRate, audioObjectUrl, isPlaying]);

  const effectsUndoStackRef = useRef<Array<{ scenes: TimelineScene[]; labelTr: string }>>([]);
  const effectsUndoActionRef = useRef<(() => void) | null>(null);
  const [effectsDockToast, setEffectsDockToast] = useState<{
    messageTr: string;
    canUndo: boolean;
  } | null>(null);

  useEffect(() => {
    if (!effectsDockToast) return;
    const t = window.setTimeout(() => setEffectsDockToast(null), 5500);
    return () => window.clearTimeout(t);
  }, [effectsDockToast]);

  const resolvePreviewMoodGrade = (sc: TimelineScene | null | undefined) =>
    resolveLiveColorGradingCss(effectiveVisualMoodPreset, sc, {
      includeSceneLightingMood: liveLayers.vfx,
    });
  const prevScene = activeIdx > 0 ? scenes[activeIdx - 1] : null;

  const isInDissolve =
    dissolveSec > 0.01 &&
    Boolean(activeScene && prevScene) &&
    playheadSec >= (activeScene?.startSec ?? 0) &&
    playheadSec < (activeScene?.startSec ?? 0) + dissolveSec;

  const dissolveProgress =
    isInDissolve && activeScene
      ? clamp((playheadSec - activeScene.startSec) / Math.max(0.05, dissolveSec), 0, 1)
      : 1;

  // Evaluate 7-motion CSS transform for active & previous static image scenes
  const activeMediaType = activeScene ? resolveSceneMediaType(activeScene) : 'ai_image';
  const activeCameraMotion = activeScene ? resolveSceneCameraMotion(activeScene) : 'zoom_out';
  const activeElapsedSec = activeScene ? Math.max(0, playheadSec - activeScene.startSec) : 0;
  const activeProgress01 = activeScene
    ? clamp(activeElapsedSec / Math.max(0.1, activeScene.renderDurationSec), 0, 1)
    : 0;
  const activeMotionEval = activeScene
    ? evalCameraMotionCssTransform(
        activeCameraMotion,
        activeProgress01,
        activeScene.renderDurationSec,
        zoomSpeedPerSec
      )
    : { transform: 'scale(1)', scale: 1.0 };

  // v5.1.4 + v5.2.0: 1:1 Cinema Volumetric Multi-VFX Live Preview (strictPlannedOnly default)
  const activeVfxPreviewProfiles = liveLayers.vfx
    ? resolvePreviewAtmosphereProfiles(activeScene, atmosphereFxMode, {
        strictPlannedOnly: true,
      })
    : [];

  const prevCameraMotion = prevScene ? resolveSceneCameraMotion(prevScene) : 'zoom_out';
  const prevProgress01 =
    isInDissolve && prevScene
      ? clamp(Math.max(0, playheadSec - prevScene.startSec) / Math.max(0.1, prevScene.renderDurationSec), 0, 1)
      : 1;
  const prevMotionEval =
    isInDissolve && prevScene
      ? evalCameraMotionCssTransform(
          prevCameraMotion,
          prevProgress01,
          prevScene.renderDurationSec,
          zoomSpeedPerSec
        )
      : { transform: 'scale(1)', scale: 1.0 };

  // Resolve visual URLs (image or video) for active and previous scenes
  const activeImgUrlBase = resolveSceneImageUrl(
    activeScene,
    projectSlug,
    imageUrlByFilename,
    imageUrlByOrderNumber,
    mediaCacheBust
  );
  const prevImgUrl = resolveSceneImageUrl(
    prevScene,
    projectSlug,
    imageUrlByFilename,
    imageUrlByOrderNumber,
    mediaCacheBust
  );
  // v5.1.0: 🎬 Animasyonlar katmanı kapalıyken motion_graphic sahnelerinde ham arka plan görseli gösterilir
  const animationsHidden = !liveLayers.animations && activeMediaType === 'motion_graphic';
  const motionBackdropUrl = (() => {
    if (!animationsHidden || !activeScene || !projectSlug) return null;
    const md = (activeScene.motionSpec?.data || {}) as Record<string, unknown>;
    const raw = String(md.imagePath || md.backdrop || activeScene.imagePath || activeScene.filename || '').trim();
    return raw && !isVideoPath(raw) ? buildProjectMediaUrl(projectSlug, raw) : null;
  })();
  const activeImgUrl = activeImgUrlBase || motionBackdropUrl;
  const rawActiveVideoTarget = resolveSceneVideoTarget(
    activeScene,
    activeElapsedSec,
    projectSlug,
    mediaCacheBust,
    zoomSpeedPerSec,
    measuredClipDurations
  );
  const activeVideoTarget = animationsHidden ? null : rawActiveVideoTarget;

  // Synchronize HTML5 <video> element with narration timeline & 0-loop slow-mo + hold_zoom state
  useEffect(() => {
    const vid = activeVideoRef.current;
    if (!vid || !activeVideoTarget) return;

    const syncTimeAndPlayback = () => {
      forceMuteVideoElement(vid);
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
      const desiredRate = Math.max(0.75, Math.min(1.0, activeVideoTarget.playbackRate || 1.0));
      if (Math.abs(vid.playbackRate - desiredRate) > 0.01) {
        try {
          vid.playbackRate = desiredRate;
        } catch {
          // ignore
        }
      }

      if (activeVideoTarget.isHoldZoom) {
        const lastFrameTime = dur > 0 ? Math.max(0, dur - 0.06) : activeVideoTarget.localOffsetSec;
        if (Math.abs(vid.currentTime - lastFrameTime) > 0.15) {
          try {
            vid.currentTime = lastFrameTime;
          } catch {
            // Video metadata not loaded yet
          }
        }
        if (!vid.paused) {
          vid.pause();
        }
        return;
      }

      const targetTime =
        dur > 0
          ? Math.min(Math.max(0, dur - 0.04), activeVideoTarget.localOffsetSec)
          : activeVideoTarget.localOffsetSec;
      if (Math.abs(vid.currentTime - targetTime) > 0.35) {
        try {
          vid.currentTime = targetTime;
        } catch {
          // Video metadata not loaded yet
        }
      }
      if (isPlaying && (dur <= 0 || targetTime < dur - 0.06)) {
        if (vid.paused) {
          void vid.play().catch(() => undefined);
        }
      } else if (!vid.paused) {
        vid.pause();
      }
    };

    if (vid.readyState >= 1) {
      syncTimeAndPlayback();
      return;
    }

    vid.addEventListener('loadedmetadata', syncTimeAndPlayback, { once: true });
    return () => {
      vid.removeEventListener('loadedmetadata', syncTimeAndPlayback);
    };
  }, [
    activeVideoTarget?.url,
    activeVideoTarget?.localOffsetSec,
    activeVideoTarget?.playbackRate,
    activeVideoTarget?.isHoldZoom,
    isPlaying,
  ]);

  // Apply persistent volume & mute to narration <audio> and unconditionally force-mute active clip <video>
  // v5.1.5: All <video> clips (stock_video, ai_video, motion_graphic) stay 100% muted in studio preview
  // to match final render 1:1 — only narration <audio>, BGM, and useLiveStudioAudio SFX produce sound.
  useEffect(() => {
    const audioEl = audioRef.current;
    const effectiveMuted = isPlayerMuted || playerVolume <= 0.001;
    if (audioEl) {
      audioEl.muted = effectiveMuted;
      audioEl.volume = effectiveMuted ? 0 : playerVolume;
    }
    const vid = activeVideoRef.current;
    if (vid) {
      forceMuteVideoElement(vid);
    }
  }, [
    playerVolume,
    isPlayerMuted,
    audioObjectUrl,
    activeVideoTarget?.url,
    activeScene,
    activeScene?.mediaType,
  ]);

  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState(false);
  const subtitleMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!subtitleMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (subtitleMenuRef.current && !subtitleMenuRef.current.contains(e.target as Node)) {
        setSubtitleMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSubtitleMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [subtitleMenuOpen]);

  const effectiveSelectiveForKinetic = useMemo(
    () =>
      burnSubtitles && Array.isArray(selectiveSubtitles) && selectiveSubtitles.length > 0
        ? selectiveSubtitles
        : undefined,
    [burnSubtitles, selectiveSubtitles]
  );

  const kineticSourceSegments = useMemo(
    () => (transcriptSegments.length > 0 ? transcriptSegments : activeSubtitleSegments),
    [transcriptSegments, activeSubtitleSegments]
  );

  const kineticCueGroups = useMemo(() => {
    if (kineticSubtitleMode === 'off' || kineticSourceSegments.length === 0) return [];
    return buildKineticCueGroups(kineticSourceSegments, {
      mode: kineticSubtitleMode,
      scenes,
      chapterTitles,
      highlightSelection: kineticHighlightSelection,
      selectiveSubtitles: effectiveSelectiveForKinetic,
    });
  }, [
    kineticSubtitleMode,
    kineticSourceSegments,
    scenes,
    chapterTitles,
    kineticHighlightSelection,
    effectiveSelectiveForKinetic,
  ]);

  const isKineticActive = kineticSubtitleMode !== 'off' && kineticCueGroups.length > 0;

  const safeSubtitleSyncOffsetSec = clampSubtitleSyncOffsetSec(subtitleSyncOffsetSec);

  const activeKineticState = useMemo(() => {
    if (!isKineticActive) return null;
    const candidate = findActiveKineticState(
      kineticCueGroups,
      playheadSec,
      safeSubtitleSyncOffsetSec
    );
    if (!candidate) return null;
    if (activeScene) {
      const kineticText = candidate.group.words.map((w) => w.text).join(' ');
      if (sceneSuppressesOverlaySubtitles(activeScene, kineticText)) {
        return null;
      }
    }
    return candidate;
  }, [isKineticActive, kineticCueGroups, playheadSec, activeScene, safeSubtitleSyncOffsetSec]);

  const activeSubtitleText = useMemo(() => {
    if (!liveLayers.subtitles || !burnSubtitles || activeSubtitleSegments.length === 0) return '';
    const candidate = findSubtitleAtTime(
      activeSubtitleSegments,
      playheadSec,
      safeSubtitleSyncOffsetSec
    );
    if (!candidate) return '';
    if (activeScene && sceneSuppressesOverlaySubtitles(activeScene, candidate)) {
      return '';
    }
    return candidate;
  }, [liveLayers.subtitles, burnSubtitles, activeSubtitleSegments, playheadSec, activeScene, safeSubtitleSyncOffsetSec]);

  const hasActiveSelectiveSubtitleNow = Boolean(burnSubtitles && activeSubtitleText);

  const subtitlePresentation = useMemo(
    () => getSubtitlePreviewPresentation(subtitleStyle, isFullscreen ? 1.45 : 1.0),
    [subtitleStyle, isFullscreen]
  );

  const { fadeInMs: chapterFadeInMs, fadeOutMs: chapterFadeOutMs } = useMemo(
    () => getChapterFadeTiming(chapterTitleStyle),
    [chapterTitleStyle]
  );

  const activeChapterOverlay = useMemo(() => {
    if (!liveLayers.chapters || !burnChapterTitles || chapterTitles.length === 0) return null;
    return evalChapterTitleAtTime(chapterTitles, playheadSec, chapterFadeInMs, chapterFadeOutMs);
  }, [liveLayers.chapters, burnChapterTitles, chapterTitles, playheadSec, chapterFadeInMs, chapterFadeOutMs]);

  const [hudScenePickerOpen, setHudScenePickerOpen] = useState(false);
  const [hudPickerLayout, setHudPickerLayout] = useState<{
    pos: ViewportPopoverPosition;
    bottomAnchorPx: number | null;
  } | null>(null);
  const hudScenePickerRef = useRef<HTMLDivElement | null>(null);
  const hudScenePickerMenuRef = useRef<HTMLDivElement | null>(null);
  const hudSceneActiveOptionRef = useRef<HTMLButtonElement | null>(null);

  const updateHudPickerPosition = useCallback(() => {
    const anchorEl = hudScenePickerRef.current;
    if (!anchorEl || typeof window === 'undefined') return;
    const rect = anchorEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const desiredWidth = vw < 640 ? 270 : 320;
    const desiredMaxHeight = isFullscreen ? Math.max(260, Math.round(vh * 0.55)) : 320;
    const pos = computeViewportPopoverPosition({
      anchorRect: rect,
      popoverWidth: desiredWidth,
      popoverMaxHeight: desiredMaxHeight,
      viewportWidth: vw,
      viewportHeight: vh,
      gap: 6,
      margin: 12,
      align: 'left',
    });
    const spaceAbove = rect.top - 6;
    const bottomAnchorPx =
      pos.placement === 'top' && spaceAbove - 12 >= 180
        ? Math.round(Math.max(12, vh - spaceAbove))
        : null;
    setHudPickerLayout({ pos, bottomAnchorPx });
  }, [isFullscreen]);

  useLayoutEffect(() => {
    if (!hudScenePickerOpen) {
      setHudPickerLayout(null);
      return;
    }
    updateHudPickerPosition();
  }, [hudScenePickerOpen, updateHudPickerPosition]);

  useEffect(() => {
    if (!hudScenePickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (hudScenePickerRef.current?.contains(t) || hudScenePickerMenuRef.current?.contains(t)) {
        return;
      }
      setHudScenePickerOpen(false);
    };
    const onResize = () => updateHudPickerPosition();
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && hudScenePickerMenuRef.current?.contains(t)) return;
      updateHudPickerPosition();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [hudScenePickerOpen, updateHudPickerPosition]);

  useEffect(() => {
    if (!hudScenePickerOpen) return;
    const raf = window.requestAnimationFrame(() => {
      hudSceneActiveOptionRef.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [hudScenePickerOpen]);

  const handleStepScene = useCallback(
    (delta: number) => {
      if (scenes.length === 0) return;
      const baseIdx = activeIdx < 0 ? 0 : activeIdx;
      const target = resolveAdjacentSceneJumpTarget(scenes, baseIdx, delta < 0 ? 'prev' : 'next');
      if (!target) return;
      seekTo(target.seekSec, isPlaying);
    },
    [scenes, activeIdx, seekTo, isPlaying]
  );

  const handleJumpToSceneIndex = useCallback(
    (targetIdx: number) => {
      const target = resolveSceneJumpByIndex(scenes, targetIdx);
      if (!target) return;
      seekTo(target.seekSec, isPlaying);
    },
    [scenes, seekTo, isPlaying]
  );

  // v4.8.1: Studio ergonomic keyboard shortcuts (normal + fullscreen)
  // Active whenever focus is NOT inside <input>, <textarea>, <select>, or contentEditable.
  useEffect(() => {
    const isEditableElement = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (hudScenePickerOpen && e.key === 'Escape') {
        e.preventDefault();
        setHudScenePickerOpen(false);
        return;
      }

      if (isFullscreen && e.key === 'Escape') {
        e.preventDefault();
        void exitFullscreen();
        return;
      }

      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (effectsUndoStackRef.current.length > 0 && effectsUndoActionRef.current) {
          e.preventDefault();
          effectsUndoActionRef.current();
          return;
        }
      }

      if ((e.key === ' ' || e.code === 'Space') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        togglePlayPause();
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepScene(-1);
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepScene(1);
        return;
      }

      if (isFullscreen && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepScene(-1);
      } else if (isFullscreen && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepScene(1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hudScenePickerOpen, isFullscreen, exitFullscreen, togglePlayPause, handleStepScene]);

  const handleDownloadSrt = () => {
    if (transcriptSegments.length === 0) return;
    const base = audioFileName.replace(/\.[^.]+$/, '') || 'belgesel';
    downloadTextFile(`${base}.srt`, segmentsToSrt(transcriptSegments), 'application/x-subrip;charset=utf-8');
  };

  const commitDurationDraft = (sceneIndex: number, sceneId: string, fallbackDur: number) => {
    const raw = editingDraft[sceneId];
    setEditingDraft((prev) => {
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
    if (raw === undefined) return;
    const parsed = Number(raw.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    if (Math.abs(parsed - fallbackDur) < 0.01) return;
    onAdjustSceneDuration(sceneIndex, parsed);
  };

  // Faz 2: Auto-fill all missing stock_video and stock_image scenes in one click
  const handleAutoFillAllStock = async () => {
    if (isAutoFilling || scenes.length === 0) return;
    setIsAutoFilling(true);
    setAutoFillBanner(null);
    logAction('Medya', `Otomatik doğal medya doldurma başlatıldı (${scenes.length} sahne)`, {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await autoFillProjectStock(slug, scenes, studioFlow, editorSettings);

      if (res.results.length > 0) {
        const resultById = new Map(res.results.map((r) => [r.sceneId, r]));
        const nextScenes = scenes.map((sc) => {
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
          if (match.mediaType === 'stock_video') {
            return {
              ...sc,
              filename: match.filename || sc.filename,
              videoClips: match.videoClips || sc.videoClips,
              status: 'ready' as const,
            };
          }
          return {
            ...sc,
            filename: match.filename || sc.filename,
            status: 'ready' as const,
          };
        });
        onBatchUpdateScenes(() => nextScenes);
        setMediaCacheBust(Date.now());

        // Persist updated timeline.json so newly filled / AI-converted scenes are immediately visible to AIStudioBot & Render
        try {
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          const subtitlesSrt =
            burnSubtitles && activeSubtitleSegments.length > 0
              ? segmentsToSrt(activeSubtitleSegments)
              : selectiveSubtitles.length > 0 && activeSubtitleSegments.length > 0
                ? segmentsToSrt(activeSubtitleSegments)
                : null;
          const chaptersAss =
            burnChapterTitles && chapterTitles.length > 0
              ? generateChaptersAss(chapterTitles, chapterTitleStyle)
              : null;
          const kineticSubtitlesAss = buildCurrentKineticAss(nextScenes);
          await saveProjectTimeline(slug, {
            timeline: timelinePayload,
            subtitlesSrt,
            chaptersAss,
            kineticSubtitlesAss,
            ...(transcriptSegments.length > 0
              ? { transcriptJson: { segments: transcriptSegments } }
              : {}),
          });
        } catch {
          // timeline save failure should not block UI update
        }
      }

      const backdropParts: string[] = [];
      if ((res.motionBackdropArchiveCount || 0) > 0) {
        backdropParts.push(`${res.motionBackdropArchiveCount} animasyon görseli arşivden bağlandı`);
      }
      if ((res.motionBackdropQueuedAiCount || 0) > 0) {
        backdropParts.push(`${res.motionBackdropQueuedAiCount} animasyon AI Studio arka plan kuyruğuna eklendi`);
      }
      const backdropSuffix = backdropParts.length > 0 ? ` · ${backdropParts.join(', ')}.` : '';
      const totalConverted =
        (res.convertedToAiImageCount || 0) + (res.convertedToMotionBackdropCount || 0);

      if (
        (res.aiCuratorUsed || (res.convertedToLivingPhotoCount || 0) > 0) &&
        res.summaryText &&
        (res.filledCount > 0 || totalConverted > 0 || (res.motionBackdropArchiveCount || 0) > 0)
      ) {
        const msg = `🧠 ${res.summaryText}${res.failedCount > 0 ? ` (${res.failedCount} hata)` : ''}.`;
        setAutoFillBanner({ kind: res.failedCount > 0 ? 'warning' : 'success', message: msg });
        if (res.failedCount > 0) {
          notifyWarning('AI Medya Küratörü kısmen tamamlandı', msg);
        } else {
          notifySuccess('AI Medya Küratörü tamamlandı', msg);
        }
      } else if (res.filledCount > 0 && res.failedCount === 0) {
        const msg = `${res.filledCount} doğal medya sahnesi otomatik olarak indirildi ve eşleştirildi (${res.skippedCount} sahne zaten hazırdı)${backdropSuffix}`;
        setAutoFillBanner({ kind: 'success', message: msg });
        notifySuccess('Doğal stok medyalar indirildi', msg);
      } else if (res.filledCount > 0 && res.failedCount > 0) {
        const msg = `${res.filledCount} sahne indirildi, ${res.failedCount} sahne doldurulamadı.${
          res.warnings.length > 0 ? ` ${res.warnings[0]}` : ''
        }${backdropSuffix}`;
        setAutoFillBanner({ kind: 'warning', message: msg });
        notifyWarning('Doğal stok indirme kısmen tamamlandı', msg);
      } else if (res.failedCount > 0) {
        const msg =
          (res.warnings[0] ||
            `${res.failedCount} stok sahnesi için uygun medya bulunamadı veya API anahtarı eksik.`) +
          backdropSuffix;
        setAutoFillBanner({ kind: 'warning', message: msg });
        notifyWarning('Doğal stok medya bulunamadı', msg);
      } else {
        const msg =
          backdropParts.length > 0
            ? `Doğal medya sahneleri hazır${backdropSuffix}`
            : 'Tüm doğal video ve doğal resim sahneleri zaten hazır durumda.';
        setAutoFillBanner({
          kind: 'success',
          message: msg,
        });
        notifySuccess('Doğal stok medyalar hazır', msg);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Otomatik doğal medya indirme sırasında bir hata oluştu.';
      setAutoFillBanner({ kind: 'error', message: msg });
      notifyError('Doğal stok indirme hatası', msg);
    } finally {
      setIsAutoFilling(false);
    }
  };

  // One-click multi-clip enrichment for existing projects: inspect short stock_video scenes via ffprobe & attach 2nd clip from KEEP archive
  const handleFillShortVideoMultiClips = async () => {
    if (isFillingMultiClips || isAutoFilling || scenes.length === 0) return;
    setIsFillingMultiClips(true);
    setAutoFillBanner(null);
    logAction('Medya', `Kısa videolara 2. klip ekleme başlatıldı`, {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await fillShortVideoMultiClips(slug, scenes, studioFlow, editorSettings);

      if (res.results.length > 0) {
        const resultById = new Map(res.results.map((r) => [r.sceneId, r]));
        const nextScenes = scenes.map((sc) => {
          const match = resultById.get(sc.id);
          if (!match) return sc;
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
          if (!match.videoClips || match.videoClips.length === 0) return sc;
          const stillShort =
            match.addedCount === 0 ||
            match.newTotalDurationSec < (sc.durationSec || match.sceneDurationSec) * 0.78;
          return {
            ...sc,
            filename: sc.filename || match.videoClips[0].path,
            videoClips: match.videoClips,
            status: 'ready' as const,
            ...(stillShort ? { clipBudgetChecked: true } : { clipBudgetChecked: undefined }),
          };
        });
        onBatchUpdateScenes(() => nextScenes);
        setMediaCacheBust(Date.now());
        if (!res.timelineSaved && res.updatedCount > 0) {
          try {
            const timelinePayload = buildCurrentTimelinePayload(nextScenes);
            await saveProjectTimeline(slug, {
              timeline: timelinePayload,
              ...(transcriptSegments.length > 0
                ? {
                    transcriptJson: { segments: transcriptSegments },
                    subtitlesSrt: segmentsToSrt(transcriptSegments),
                  }
                : {}),
            });
          } catch {
            // non-fatal
          }
        }
      }

      if (res.updatedCount > 0) {
        const msg = res.summaryText
          ? `🔗 ${res.summaryText}${res.timelineSaved ? ' ve timeline.json güncellendi' : ''}.`
          : `🔗 ${res.updatedCount}/${res.shortScenesCount} kısa video sahnesine ⭐ Kendi Arşivim'den toplam ${res.addedClipsCount} ek klip eklendi${res.timelineSaved ? ' ve timeline.json güncellendi' : ''}.${res.shortScenesCount > res.updatedCount ? ' Kalan kısa sahneler 0-loop slow-mo + Ken Burns ile korunacak.' : ''}`;
        setAutoFillBanner({ kind: 'success', message: msg });
        notifySuccess('2. klipler eklendi', msg);
      } else if (res.shortScenesCount === 0) {
        const msg = `🔗 Kontrol edilen ${res.checkedCount} Doğal Video sahnesinin tamamı yeterli uzunlukta (ek klip gerekmiyor).`;
        setAutoFillBanner({ kind: 'success', message: msg });
        notifySuccess('Kısa video sahnesi yok', msg);
      } else {
        const msg =
          res.warnings[0] ||
          `🔗 ${res.shortScenesCount} kısa Doğal Video sahnesi tespit edildi ancak arşivde tekrarsız uyumlu 2. klip bulunamadı — render ve önizleme kesin 0-loop (slow-mo + Ken Burns) ile korunacak.`;
        setAutoFillBanner({ kind: 'warning', message: msg });
        notifyWarning('Ek klip bulunamadı', msg);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Kısa videolara 2. klip eklenirken bir hata oluştu.';
      setAutoFillBanner({ kind: 'error', message: msg });
      notifyError('2. klip ekleme hatası', msg);
    } finally {
      setIsFillingMultiClips(false);
    }
  };

  const buildCurrentTimelinePayload = (
    scenesOverride?: TimelineScene[],
    themeOverrides?: Partial<ThemeAndLookSelection>
  ) => {
    const effectiveAudioName = audioFileName || 'anlatim.mp3';
    const nextScenes = scenesOverride ?? scenes;
    const hasKinetic =
      kineticSubtitleMode !== 'off' && kineticSourceSegments.length > 0 && kineticCueGroups.length > 0;
    return buildTimelineJson(
      effectiveAudioName,
      totalAudioDuration,
      zoomSpeedPerSec,
      nextScenes,
      burnSubtitles && activeSubtitleSegments.length > 0,
      subtitleStyle,
      burnChapterTitles && chapterTitles.length > 0,
      chapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow,
      hasKinetic ? kineticSubtitleMode : 'off',
      hasKinetic,
      undefined,
      undefined,
      true,
      'subtle',
      true,
      true,
      themeOverrides?.motionThemeId ?? effectiveMotionThemeId,
      themeOverrides?.visualMoodPreset ?? effectiveVisualMoodPreset,
      themeOverrides?.culturalMotif ?? activeCulturalMotifMeta.id,
      safeSubtitleSyncOffsetSec,
      'auto',
      youtubeCtaPlacements,
      kineticHighlightSelection
    );
  };

  // v4.9.6: Animasyon arka plan (backdrop) değişiminde 0-ekstra-buton atomik timeline.json kaydı + anında bayat işareti
  const handleMotionBackdropAutoSave = async (
    sceneIdx: number,
    scene: TimelineScene,
    nextSpec: SceneMotionSpec,
    _changedPath: string
  ) => {
    onUpdateScene(sceneIdx, {
      motionSpec: nextSpec,
      staleMotionBackdrop: true,
    });
    setSceneSaveStatus((prev) => ({
      ...prev,
      [scene.id]: { state: 'saving', message: 'Arka plan kaydediliyor...', at: Date.now() },
    }));
    try {
      const activeSlug = projectSlug?.trim() || (await onEnsureProjectSlug());
      if (!activeSlug) return;
      await mediaSaveQueueRef.current.enqueue(() =>
        saveMotionBackdropAtomicApi({
          projectSlug: activeSlug,
          sceneId: scene.id,
          orderNumber: scene.orderNumber,
          motionSpec: nextSpec,
        })
      );
      setMediaCacheBust(Date.now());
      setSceneSaveStatus((prev) => ({
        ...prev,
        [scene.id]: { state: 'saved', message: 'Arka plan kaydedildi', at: Date.now() },
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Arka plan diske kaydedilemedi.';
      setSceneSaveStatus((prev) => ({
        ...prev,
        [scene.id]: { state: 'error', message: msg, at: Date.now() },
      }));
      notifyError('Arka plan kaydedilemedi', msg);
    }
  };

  const handleSelectMotionTheme = async (nextThemeId: MotionThemeId) => {
    setThemeMenuOpen(false);
    if (nextThemeId === effectiveMotionThemeId && !themeRefreshBanner) {
      return;
    }

    onChangeMotionThemeId?.(nextThemeId);
    const nextTheme = resolveMotionTheme(nextThemeId);

    // v4.9.3: custom_html dahil TÜM motion_graphic sahnelerini yeni temayla tazelenebilir olarak işaretle
    const allMotionIds = scenes
      .filter((sc) => resolveSceneMediaType(sc) === 'motion_graphic')
      .map((sc) => sc.id);

    if (allMotionIds.length > 0) {
      const idSet = new Set(allMotionIds);
      onBatchUpdateScenes((prev) =>
        prev.map((sc) =>
          idSet.has(sc.id) ? { ...sc, staleMotionBackdrop: true } : sc
        )
      );
      setThemeRefreshBanner({
        themeName: nextTheme.nameTr,
        sceneIds: allMotionIds,
      });
    } else {
      setThemeRefreshBanner(null);
    }

    setIsSavingMotionTheme(true);
    try {
      const activeSlug = projectSlug.trim() || (await onEnsureProjectSlug());
      if (activeSlug) {
        const res = await saveProjectMotionThemeApi(activeSlug, nextThemeId);
        const serverIds =
          Array.isArray(res.allMotionSceneIds) && res.allMotionSceneIds.length > 0
            ? res.allMotionSceneIds
            : res.templateMotionSceneIds;
        if (serverIds.length > 0 && allMotionIds.length === 0) {
          setThemeRefreshBanner({
            themeName: nextTheme.nameTr,
            sceneIds: serverIds,
          });
        }
        notifySuccess(
          'Broadcast teması güncellendi',
          `${nextTheme.nameTr} yalnızca bu projeye kaydedildi.`
        );
      }
    } catch (err) {
      notifyError(
        'Tema kaydedilemedi',
        err instanceof Error ? err.message : 'Tema değişikliği diske yazılamadı.'
      );
    } finally {
      setIsSavingMotionTheme(false);
    }
  };

  const handleSelectCulturalMotif = async (nextMotifId: CulturalMotifId) => {
    setMotifMenuOpen(false);
    if (nextMotifId === activeCulturalMotifMeta.id && !themeRefreshBanner) {
      return;
    }

    onChangeCulturalMotif?.(nextMotifId);
    const nextMotif = resolveCulturalMotif(nextMotifId);

    const allMotionIds = scenes
      .filter((sc) => resolveSceneMediaType(sc) === 'motion_graphic')
      .map((sc) => sc.id);

    if (allMotionIds.length > 0) {
      const idSet = new Set(allMotionIds);
      onBatchUpdateScenes((prev) =>
        prev.map((sc) =>
          idSet.has(sc.id) ? { ...sc, staleMotionBackdrop: true } : sc
        )
      );
      setThemeRefreshBanner({
        themeName: `${activeMotionTheme.nameTr} · ${nextMotif.shortLabelTr}`,
        sceneIds: allMotionIds,
      });
    } else {
      setThemeRefreshBanner(null);
    }

    setIsSavingCulturalMotif(true);
    try {
      const activeSlug = projectSlug.trim() || (await onEnsureProjectSlug());
      if (activeSlug) {
        const res = await saveProjectCulturalMotifApi(activeSlug, nextMotifId);
        const serverIds =
          Array.isArray(res.allMotionSceneIds) && res.allMotionSceneIds.length > 0
            ? res.allMotionSceneIds
            : res.templateMotionSceneIds;
        if (serverIds.length > 0 && allMotionIds.length === 0) {
          setThemeRefreshBanner({
            themeName: `${activeMotionTheme.nameTr} · ${nextMotif.shortLabelTr}`,
            sceneIds: serverIds,
          });
        }
        notifySuccess(
          'Kültürel motif güncellendi',
          `${nextMotif.nameTr} yalnızca bu projeye kaydedildi.`
        );
      }
    } catch (err) {
      notifyError(
        'Motif kaydedilemedi',
        err instanceof Error ? err.message : 'Motif değişikliği diske yazılamadı.'
      );
    } finally {
      setIsSavingCulturalMotif(false);
    }
  };

  const handleApplyThemeAndLookFromPreview = async (
    next: ThemeAndLookSelection,
    options?: { refreshAnimations?: boolean }
  ) => {
    const themeChanged = next.motionThemeId !== effectiveMotionThemeId;
    const motifChanged = next.culturalMotif !== activeCulturalMotifMeta.id;
    const moodChanged = next.visualMoodPreset !== effectiveVisualMoodPreset;
    const needsMotionRefresh = themeChanged || motifChanged;

    if (themeChanged) {
      onChangeMotionThemeId?.(next.motionThemeId);
    }
    if (moodChanged) {
      onChangeVisualMoodPreset?.(next.visualMoodPreset);
    }
    if (motifChanged) {
      onChangeCulturalMotif?.(next.culturalMotif);
    }

    const nextThemeMeta = resolveMotionTheme(next.motionThemeId);
    const nextMotifMeta = resolveCulturalMotif(next.culturalMotif);
    const allMotionIds = scenes
      .filter((sc) => resolveSceneMediaType(sc) === 'motion_graphic')
      .map((sc) => sc.id);

    if (!options?.refreshAnimations && needsMotionRefresh && allMotionIds.length > 0) {
      const idSet = new Set(allMotionIds);
      onBatchUpdateScenes((prev) =>
        prev.map((sc) =>
          idSet.has(sc.id) ? { ...sc, staleMotionBackdrop: true } : sc
        )
      );
      setThemeRefreshBanner({
        themeName:
          next.culturalMotif !== 'classic'
            ? `${nextThemeMeta.nameTr} · ${nextMotifMeta.shortLabelTr}`
            : nextThemeMeta.nameTr,
        sceneIds: allMotionIds,
      });
    }

    try {
      const activeSlug = projectSlug.trim() || (await onEnsureProjectSlug());
      if (activeSlug) {
        if (themeChanged) {
          setIsSavingMotionTheme(true);
          try {
            await saveProjectMotionThemeApi(activeSlug, next.motionThemeId);
          } finally {
            setIsSavingMotionTheme(false);
          }
        }
        if (motifChanged) {
          setIsSavingCulturalMotif(true);
          try {
            await saveProjectCulturalMotifApi(activeSlug, next.culturalMotif);
          } finally {
            setIsSavingCulturalMotif(false);
          }
        }
      }

      if (options?.refreshAnimations) {
        await handleForceRefreshAllMotionGraphics(next);
      } else {
        notifySuccess(
          'Görünüm ayarları uygulandı',
          `${nextThemeMeta.nameTr} · ${VISUAL_MOOD_PRESETS[next.visualMoodPreset].shortLabelTr} · ${nextMotifMeta.shortLabelTr}`
        );
      }
    } catch (err) {
      notifyError(
        'Görünüm ayarları kaydedilemedi',
        err instanceof Error ? err.message : 'Tema ve motif ayarları diske yazılamadı.'
      );
    }
  };

  const buildCurrentKineticAss = (scenesOverride?: TimelineScene[]): string | null => {
    if (kineticSubtitleMode === 'off' || kineticSourceSegments.length === 0) return null;
    const groups = scenesOverride
      ? buildKineticCueGroups(kineticSourceSegments, {
          mode: kineticSubtitleMode,
          scenes: scenesOverride,
          chapterTitles,
          highlightSelection: kineticHighlightSelection,
          selectiveSubtitles: effectiveSelectiveForKinetic,
        })
      : kineticCueGroups;
    if (groups.length === 0) return null;
    const ass = generateKineticAss(groups);
    return hasKineticAssDialogueEvents(ass) ? ass : null;
  };

  const clearMotionBatchPolling = useCallback(() => {
    if (motionBatchPollTimerRef.current !== null) {
      window.clearInterval(motionBatchPollTimerRef.current);
      motionBatchPollTimerRef.current = null;
    }
    motionBatchPollInFlightRef.current = false;
  }, []);

  const applyRenderedScenesFromBatchJob = useCallback(
    (job: MotionBatchJobStatus, opts?: { forceUpdateAll?: boolean }) => {
      if (!Array.isArray(job.renderedScenes) || job.renderedScenes.length === 0) return false;
      const runStamp = job.startedAt || 'run';
      const byId = new Map<string, (typeof job.renderedScenes)[number]>();
      const byOrder = new Map<number, (typeof job.renderedScenes)[number]>();
      let hasNewScene = false;

      for (const item of job.renderedScenes) {
        if (!item.renderedPath || !item.renderedPath.startsWith('media/')) continue;
        if (item.id) byId.set(String(item.id), item);
        byOrder.set(item.orderNumber, item);
        const key = `${runStamp}:${item.id || item.orderNumber}:${item.renderedPath}`;
        if (opts?.forceUpdateAll || !appliedMotionBatchKeysRef.current.has(key)) {
          hasNewScene = true;
        }
      }

      if (!hasNewScene) return false;

      let changed = false;
      const updatedScenes = latestScenesForMotionRef.current.map((sc) => {
        if (resolveSceneMediaType(sc) !== 'motion_graphic') return sc;
        const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
        if (!match) return sc;
        const key = `${runStamp}:${match.id || match.orderNumber}:${match.renderedPath}`;
        const alreadyApplied = !opts?.forceUpdateAll && appliedMotionBatchKeysRef.current.has(key);
        if (
          alreadyApplied &&
          sc.status === match.status &&
          sc.filename === match.renderedPath &&
          sc.motionSpec?.renderedPath === match.renderedPath
        ) {
          return sc;
        }
        appliedMotionBatchKeysRef.current.add(key);
        changed = true;
        return {
          ...sc,
          filename: match.renderedPath,
          videoClips:
            Array.isArray(match.videoClips) && match.videoClips.length > 0
              ? match.videoClips
              : [{ path: match.renderedPath }],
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

      if (changed) {
        latestScenesForMotionRef.current = updatedScenes;
        onBatchUpdateScenes(() => updatedScenes);
        setMediaCacheBust(Date.now());
      }
      return changed;
    },
    [onBatchUpdateScenes]
  );

  const syncMotionBatchProgressUi = useCallback((job: MotionBatchJobStatus) => {
    const activeTitle =
      job.activeLabels.length > 0
        ? job.activeLabels.join(' · ')
        : job.lastCompletedLabel || `${job.concurrency} paralel worker çalışıyor...`;
    setMotionRenderProgress({
      current: job.completed,
      total: job.total,
      sceneTitle: activeTitle,
      completed: job.alreadyReadyCount + job.succeeded,
      failed: job.failed,
      concurrency: job.concurrency,
      etaSeconds: job.etaSeconds,
      counterLabel:
        job.counterLabel ||
        formatParallelRenderCounter(job.completed, job.total, job.concurrency),
    });
  }, []);

  const finalizeMotionBatchJobUi = useCallback(
    (job: MotionBatchJobStatus, opts?: { notify?: boolean }) => {
      clearMotionBatchPolling();
      applyRenderedScenesFromBatchJob(job);
      motionBatchActiveSlugRef.current = null;
      setIsRenderingAllMotion(false);
      setIsStoppingAllMotion(false);
      setMotionRenderProgress(null);

      const finishKey = `${job.projectSlug}:${job.startedAt || ''}:${job.finishedAt || ''}:${job.status}`;
      if (motionBatchFinalizedRunRef.current === finishKey) {
        return;
      }
      motionBatchFinalizedRunRef.current = finishKey;

      const totalReady = job.alreadyReadyCount + job.succeeded;
      const shouldNotify = opts?.notify !== false;

      if (job.status === 'cancelled') {
        const msg = `⏹️ Animasyon render durduruldu — ${totalReady} / ${job.total} hazır animasyon (${job.succeeded} yeni) timeline.json içine kaydedildi.`;
        setMotionBanner({ kind: 'warning', message: msg });
        if (shouldNotify) {
          notifyWarning(
            'Animasyon render durduruldu',
            `${totalReady}/${job.total} hazır, ilerleme kaydedildi.`
          );
        }
      } else if (job.status === 'error') {
        const firstErr = job.failedItems[0];
        const msg = firstErr
          ? `Animasyon render başarısız oldu (${firstErr.label}: ${firstErr.error}).`
          : job.error || 'Animasyon render başarısız oldu.';
        setMotionBanner({ kind: 'error', message: msg });
        if (shouldNotify) {
          notifyError('Animasyon render hatası', msg);
        }
      } else if (job.status === 'completed') {
        if (job.failed === 0) {
          const msg = `${totalReady} / ${job.total} animasyon sahnesi 1080p 30fps olarak (${job.concurrency} paralel) hazırlandı ve canlı önizlemeye bağlandı${job.alreadyReadyCount > 0 ? ` (${job.alreadyReadyCount} hazır atlandı, ${job.succeeded} işlendi)` : ''}.`;
          setMotionBanner({ kind: 'success', message: msg });
          if (shouldNotify) {
            notifySuccess('Animasyon render tamamlandı', msg);
          }
        } else {
          const failedPreview = job.failedItems
            .slice(0, 3)
            .map((f) => f.label)
            .join(', ');
          const msg = `${totalReady} / ${job.total} animasyon hazırlandı, ${job.failed} sahne hata verdi (${failedPreview}${job.failedItems.length > 3 ? '...' : ''}). Tekrar "Tüm Animasyonları Render Et" butonuna basarak yalnızca eksikleri yeniden deneyebilirsiniz.`;
          setMotionBanner({ kind: 'warning', message: msg });
          if (shouldNotify) {
            notifyWarning(
              'Animasyon render kısmen tamamlandı',
              `${totalReady}/${job.total} hazır, ${job.failed} hatalı.`
            );
          }
        }
      }
      if (job.projectSlug) {
        void fetchProjectAnimationsFingerprintStatus(job.projectSlug)
          .then((fp) => {
            setAnimFingerprintStatus(fp);
          })
          .catch(() => undefined);
      }
    },
    [applyRenderedScenesFromBatchJob, clearMotionBatchPolling]
  );

  // v5.0.8: Cryptographic animation fingerprint watch (strictly excludes SFX/subtitles/BGM changes)
  const motionFingerprintWatchKey = useMemo(() => {
    const slug = projectSlug.trim();
    if (!slug) return '';
    const motionDigest = scenes
      .filter((sc) => resolveSceneMediaType(sc) === 'motion_graphic')
      .map((sc) => {
        const dur =
          typeof sc.renderDurationSec === 'number' && Number.isFinite(sc.renderDurationSec)
            ? sc.renderDurationSec
            : sc.durationSec;
        return [
          sc.id,
          sc.status || '',
          sc.motionSpec?.template || '',
          sc.motionSpec?.renderedPath || '',
          sc.motionSpec?.customHtmlPath || '',
          getMotionBackdropImagePath(sc.motionSpec) || '',
          sc.filename || '',
          Math.round((Number(dur) || 0) * 20),
          sc.cleanTitle || '',
          sc.era || '',
          sc.atmosphereTag || '',
          sc.atmosphereFxOverride || '',
          Array.isArray(sc.atmosphereFxLayers) ? sc.atmosphereFxLayers.join(',') : '',
          sc.lightingMood || '',
          JSON.stringify(sc.motionSpec?.data ?? null),
        ].join('|');
      })
      .join(';;');
    return `${slug}::${effectiveMotionThemeId}::${effectiveVisualMoodPreset}::${activeCulturalMotifMeta.id}::${atmosphereFxMode}::${mediaCacheBust}::${motionDigest}`;
  }, [
    projectSlug,
    scenes,
    effectiveMotionThemeId,
    effectiveVisualMoodPreset,
    activeCulturalMotifMeta.id,
    atmosphereFxMode,
    mediaCacheBust,
  ]);

  const refreshAnimFingerprintStatus = useCallback(async () => {
    const slug = projectSlug.trim();
    if (!slug || motionScenesStats.totalMotion === 0) {
      setAnimFingerprintStatus(null);
      return;
    }
    setIsCheckingAnimFingerprint(true);
    try {
      const fp = await fetchProjectAnimationsFingerprintStatus(slug);
      setAnimFingerprintStatus(fp);
    } catch {
      // Keep prior state on transient network hiccup
    } finally {
      setIsCheckingAnimFingerprint(false);
    }
  }, [projectSlug, motionScenesStats.totalMotion]);

  useEffect(() => {
    const slug = projectSlug.trim();
    if (!slug || motionScenesStats.totalMotion === 0) {
      setAnimFingerprintStatus(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setIsCheckingAnimFingerprint(true);
      void fetchProjectAnimationsFingerprintStatus(slug)
        .then((fp) => {
          if (!cancelled) {
            setAnimFingerprintStatus(fp);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) {
            setIsCheckingAnimFingerprint(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [motionFingerprintWatchKey, projectSlug, motionScenesStats.totalMotion]);

  const startMotionBatchPolling = useCallback(
    (slug: string) => {
      clearMotionBatchPolling();
      motionBatchActiveSlugRef.current = slug;
      setIsRenderingAllMotion(true);
      let consecutivePollErrors = 0;

      const pollOnce = async () => {
        if (motionBatchPollInFlightRef.current) return;
        motionBatchPollInFlightRef.current = true;
        try {
          const res = await getMotionBatchStatus(slug);
          consecutivePollErrors = 0;
          const job = res.job;
          applyRenderedScenesFromBatchJob(job);

          if (job.status === 'running') {
            syncMotionBatchProgressUi(job);
          } else if (
            job.status === 'completed' ||
            job.status === 'cancelled' ||
            job.status === 'error'
          ) {
            finalizeMotionBatchJobUi(job, { notify: true });
          } else {
            clearMotionBatchPolling();
            motionBatchActiveSlugRef.current = null;
            setIsRenderingAllMotion(false);
            setIsStoppingAllMotion(false);
            setMotionRenderProgress(null);
          }
        } catch {
          consecutivePollErrors += 1;
          if (consecutivePollErrors >= 20) {
            clearMotionBatchPolling();
            setIsRenderingAllMotion(false);
            setIsStoppingAllMotion(false);
            setMotionRenderProgress(null);
            setMotionBanner({
              kind: 'warning',
              message:
                'Sunucu durum sorgulaması geçici olarak kesildi. Sunucu arka planda render etmeye devam ediyor; sayfayı yenileyerek canlı durumu tekrar takip edebilirsiniz.',
            });
          }
        } finally {
          motionBatchPollInFlightRef.current = false;
        }
      };

      motionBatchPollTimerRef.current = window.setInterval(() => {
        void pollOnce();
      }, 1500);
    },
    [
      applyRenderedScenesFromBatchJob,
      clearMotionBatchPolling,
      finalizeMotionBatchJobUi,
      syncMotionBatchProgressUi,
    ]
  );

  // v4.6.1 Re-hydration: resume live polling if a server-side motion batch job is still running
  // after page reload or tab switch (never cancels server job on unmount).
  useEffect(() => {
    clearMotionBatchPolling();
    motionBatchActiveSlugRef.current = null;
    if (!projectSlug) {
      setIsRenderingAllMotion(false);
      setIsStoppingAllMotion(false);
      setMotionRenderProgress(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await getMotionBatchStatus(projectSlug);
        if (cancelled) return;
        const job = res.job;
        if (job.status === 'running') {
          applyRenderedScenesFromBatchJob(job);
          syncMotionBatchProgressUi(job);
          startMotionBatchPolling(projectSlug);
        } else {
          setIsRenderingAllMotion(false);
          setIsStoppingAllMotion(false);
          setMotionRenderProgress(null);
          if (
            (job.status === 'completed' || job.status === 'cancelled') &&
            job.renderedScenes.length > 0
          ) {
            applyRenderedScenesFromBatchJob(job);
          }
        }
      } catch {
        // Non-fatal on mount
      }
    })();

    return () => {
      cancelled = true;
      clearMotionBatchPolling();
    };
  }, [
    projectSlug,
    applyRenderedScenesFromBatchJob,
    clearMotionBatchPolling,
    startMotionBatchPolling,
    syncMotionBatchProgressUi,
  ]);

  const handleStopAllMotionRender = async () => {
    if (!isRenderingAllMotion || isStoppingAllMotion) return;
    const activeSlug = motionBatchActiveSlugRef.current || projectSlug;
    if (!activeSlug) return;
    setIsStoppingAllMotion(true);
    try {
      const res = await cancelMotionBatchRender(activeSlug);
      if (res.job.status === 'cancelled') {
        finalizeMotionBatchJobUi(res.job, { notify: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Toplu animasyon render iptal edilemedi.';
      setMotionBanner({ kind: 'error', message: msg });
      setIsStoppingAllMotion(false);
    }
  };

  // v4.6.1: Server-side uninterrupted 3x parallel bulk motion graphic render + 1.5s polling
  const handleRenderAllMotionGraphics = async () => {
    if (isRenderingAllMotion || renderingMotionSceneId || motionScenesStats.totalMotion === 0) return;
    setIsRenderingAllMotion(true);
    setIsStoppingAllMotion(false);
    setMotionRenderProgress(null);
    setMotionBanner(null);
    logAction('Animasyon', `Toplu animasyon render başlatıldı (${motionScenesStats.totalMotion} sahne · 3 paralel · sunucu işi)`, {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const timelinePayload = buildCurrentTimelinePayload();
      const kineticSubtitlesAss = buildCurrentKineticAss();

      // 1) Persist latest timeline.json (+ optional ASS & transcript.json) once before checking disk readiness
      await saveProjectTimeline(slug, {
        timeline: timelinePayload,
        kineticSubtitlesAss,
        ...(transcriptSegments.length > 0
          ? {
              transcriptJson: { segments: transcriptSegments },
              subtitlesSrt: segmentsToSrt(transcriptSegments),
            }
          : {}),
      });

      // 2) Quickly sync any already-rendered MP4s on disk via load-timeline
      const syncedReadyById = new Map<
        string,
        { filename: string; videoClips: Array<{ path: string; durationSec?: number }> }
      >();
      const syncedReadyByOrder = new Map<
        number,
        { filename: string; videoClips: Array<{ path: string; durationSec?: number }> }
      >();
      try {
        const loaded = await loadProjectTimeline(slug);
        onProjectAudioDetected?.(loaded.detectedAudioFile, loaded.audioStreamUrl);
        if (loaded.exists && Array.isArray(loaded.syncedScenes)) {
          for (const synced of loaded.syncedScenes) {
            if (
              synced.mediaType === 'motion_graphic' &&
              synced.existsOnDisk &&
              synced.status === 'ready' &&
              synced.filename &&
              synced.filename.startsWith('media/')
            ) {
              const info = {
                filename: synced.filename,
                videoClips:
                  Array.isArray(synced.videoClips) && synced.videoClips.length > 0
                    ? synced.videoClips
                    : [{ path: synced.filename }],
              };
              if (synced.id) syncedReadyById.set(String(synced.id), info);
              syncedReadyByOrder.set(synced.orderNumber, info);
            }
          }
          if (syncedReadyByOrder.size > 0) {
            const syncedNextScenes = latestScenesForMotionRef.current.map((sc) => {
              if (resolveSceneMediaType(sc) !== 'motion_graphic') return sc;
              const match = syncedReadyById.get(sc.id) || syncedReadyByOrder.get(sc.orderNumber);
              if (!match) return sc;
              if (sc.status === 'ready' && sc.motionSpec?.renderedPath === match.filename) return sc;
              return {
                ...sc,
                filename: match.filename,
                videoClips: match.videoClips,
                motionSpec: {
                  template: sc.motionSpec?.template || 'highlighter_doc',
                  ...(sc.motionSpec?.customHtmlPath
                    ? { customHtmlPath: sc.motionSpec.customHtmlPath }
                    : {}),
                  ...(sc.motionSpec?.data ? { data: sc.motionSpec.data } : {}),
                  renderedPath: match.filename,
                },
                status: 'ready' as const,
              };
            });
            latestScenesForMotionRef.current = syncedNextScenes;
            onBatchUpdateScenes(() => syncedNextScenes);
            setMediaCacheBust(Date.now());
          }
        }
      } catch {
        // Non-fatal: server batch manager also checks >10KB MP4s on disk per scene
      }

      const allMotionScenes = latestScenesForMotionRef.current.filter(
        (sc) => resolveSceneMediaType(sc) === 'motion_graphic'
      );
      const pendingMotionScenes = allMotionScenes.filter((sc) => {
        const syncedMatch = syncedReadyById.get(sc.id) || syncedReadyByOrder.get(sc.orderNumber);
        if (syncedMatch) return false;
        const alreadyReady = Boolean(
          sc.status === 'ready' &&
            sc.motionSpec?.renderedPath &&
            sc.motionSpec.renderedPath.startsWith('media/')
        );
        return !alreadyReady;
      });

      const totalMotion = allMotionScenes.length;
      const alreadyReadyCount = totalMotion - pendingMotionScenes.length;
      let forceAll = false;

      if (pendingMotionScenes.length === 0) {
        const confirmed =
          totalMotion > 0 &&
          window.confirm(
            `Tüm ${totalMotion} animasyon zaten render edilmiş. Güncel şablon ve aktörlerle tamamını (3x paralel) yeniden render etmek istiyor musunuz?`
          );
        if (!confirmed) {
          setMotionBanner({
            kind: 'success',
            message: `Tüm animasyon sahneleri (${totalMotion} / ${totalMotion}) zaten hazır ve 16:9 oynatıcıya bağlı.`,
          });
          setIsRenderingAllMotion(false);
          setMotionRenderProgress(null);
          return;
        }
        forceAll = true;
        logAction('Animasyon', `Tüm animasyonlar force:true ile yeniden render ediliyor (${totalMotion})`, {
          projectSlug: slug,
        });
      }

      const initialConcurrency = Math.min(
        DEFAULT_MOTION_RENDER_CONCURRENCY,
        Math.max(1, forceAll ? totalMotion : pendingMotionScenes.length)
      );
      setMotionRenderProgress({
        current: forceAll ? 0 : alreadyReadyCount,
        total: totalMotion,
        sceneTitle: `${initialConcurrency} paralel sunucu işçisi başlatılıyor...`,
        completed: forceAll ? 0 : alreadyReadyCount,
        failed: 0,
        concurrency: initialConcurrency,
        etaSeconds: null,
        counterLabel: formatParallelRenderCounter(
          forceAll ? 0 : alreadyReadyCount,
          totalMotion,
          initialConcurrency
        ),
      });

      const freshPayload = buildCurrentTimelinePayload(latestScenesForMotionRef.current);
      const res = await startMotionBatchRender(
        slug,
        {
          timeline: freshPayload,
          force: forceAll,
        },
        editorSettings
      );

      if (!res.alreadyRunning) {
        appliedMotionBatchKeysRef.current.clear();
        motionBatchFinalizedRunRef.current = null;
      }

      applyRenderedScenesFromBatchJob(res.job);

      if (res.job.status === 'running') {
        syncMotionBatchProgressUi(res.job);
        startMotionBatchPolling(slug);
      } else {
        finalizeMotionBatchJobUi(res.job, { notify: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Animasyonlar render edilirken bir hata oluştu.';
      setMotionBanner({ kind: 'error', message: msg });
      notifyError('Animasyon render hatası', msg);
      clearMotionBatchPolling();
      motionBatchActiveSlugRef.current = null;
      setIsRenderingAllMotion(false);
      setIsStoppingAllMotion(false);
      setMotionRenderProgress(null);
    }
  };

  // Faz 3B: Force-render a single edited motion_graphic scene and attach live to player
  const handleRenderSingleMotionScene = async (
    sceneIdx: number,
    scene: TimelineScene,
    updatedSpec: SceneMotionSpec
  ) => {
    setRenderingMotionSceneId(scene.id);
    setMotionBanner(null);
    logAction('Animasyon', `Tekil animasyon render başlatıldı`, {
      projectSlug: projectSlug || undefined,
      sceneNumber: scene.orderNumber,
      sceneId: scene.id,
      template: updatedSpec.template,
    });

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const nextScenes = scenes.map((sc, idx) =>
        idx === sceneIdx ? { ...sc, motionSpec: updatedSpec } : sc
      );
      const timelinePayload = buildCurrentTimelinePayload(nextScenes);
      const res = await renderProjectMotionGraphics(
        slug,
        {
          timeline: timelinePayload,
          sceneId: scene.orderNumber,
          force: true,
        },
        editorSettings
      );

      const match =
        res.renderedScenes.find((r) => r.id === scene.id || r.orderNumber === scene.orderNumber) ||
        res.renderedScenes[0];

      if (!match) {
        throw new Error('Render tamamlandı ancak çıktı dosyası eşleştirilemedi.');
      }

      onUpdateScene(sceneIdx, {
        filename: match.renderedPath,
        videoClips: match.videoClips,
        motionSpec: {
          ...updatedSpec,
          renderedPath: match.renderedPath,
        },
        status: 'ready',
        staleMotionBackdrop: false,
      });
      setMediaCacheBust(Date.now());
      seekTo(scene.startSec, false);
      void refreshAnimFingerprintStatus();
    } finally {
      setRenderingMotionSceneId(null);
    }
  };

  // v5.0.8: Explicit Force-All Animation Re-render (3x parallel) without window.confirm friction
  const handleForceRefreshAllMotionGraphics = async (
    themeOverrides?: Partial<ThemeAndLookSelection>
  ) => {
    if (isRenderingAllMotion || renderingMotionSceneId || motionScenesStats.totalMotion === 0) return;
    setIsRenderingAllMotion(true);
    setIsStoppingAllMotion(false);
    setMotionRenderProgress(null);
    setMotionBanner(null);
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const freshPayload = buildCurrentTimelinePayload(
        latestScenesForMotionRef.current,
        themeOverrides
      );
      const totalMotion = motionScenesStats.totalMotion;
      const initialConcurrency = Math.min(DEFAULT_MOTION_RENDER_CONCURRENCY, Math.max(1, totalMotion));
      setMotionRenderProgress({
        current: 0,
        total: totalMotion,
        sceneTitle: `${initialConcurrency} paralel sunucu işçisi başlatılıyor...`,
        completed: 0,
        failed: 0,
        concurrency: initialConcurrency,
        etaSeconds: null,
        counterLabel: formatParallelRenderCounter(0, totalMotion, initialConcurrency),
      });
      const res = await startMotionBatchRender(
        slug,
        {
          timeline: freshPayload,
          force: true,
        },
        editorSettings
      );
      setStaleMotionIdsAfterResync([]);
      if (!res.alreadyRunning) {
        appliedMotionBatchKeysRef.current.clear();
        motionBatchFinalizedRunRef.current = null;
      }
      applyRenderedScenesFromBatchJob(res.job);
      if (res.job.status === 'running') {
        syncMotionBatchProgressUi(res.job);
        startMotionBatchPolling(slug);
      } else {
        finalizeMotionBatchJobUi(res.job, { notify: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Tüm animasyonlar yeniden render edilemedi.';
      setMotionBanner({ kind: 'error', message: msg });
      notifyError('Animasyon render hatası', msg);
      clearMotionBatchPolling();
      motionBatchActiveSlugRef.current = null;
      setIsRenderingAllMotion(false);
      setIsStoppingAllMotion(false);
      setMotionRenderProgress(null);
    }
  };

  // Faz 3B: Automatically place documentary SFX track
  const handleAutoPlaceSfx = () => {
    const generated = onAutoGenerateSfx();
    if (generated.length > 0) {
      setSfxBanner({
        kind: 'success',
        message: `${generated.length} adet belgesel ses efekti (SFX) zaman çizelgesine otomatik yerleştirildi (${studioFlow.sfxVolumeDb} dB).`,
      });
    } else {
      setSfxBanner({
        kind: 'warning',
        message:
          'Otomatik SFX eklenecek bölüm başlığı, animasyon veya statik→video geçişi bulunamadı.',
      });
    }
  };

  // Faz 2: Save timeline.json v2 (and optional subtitles.srt / chapters.ass) directly to projects/<slug>/
  const handleSaveTimelineToProject = async () => {
    if (isSavingTimeline || scenes.length === 0) return;
    setIsSavingTimeline(true);
    setSaveTimelineBanner(null);
    logAction('Proje', `timeline.json kaydediliyor (${scenes.length} sahne)`, {
      projectSlug: projectSlug || undefined,
      sceneCount: scenes.length,
    });

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const timelinePayload = buildCurrentTimelinePayload();

      const subtitlesSrt =
        burnSubtitles && activeSubtitleSegments.length > 0
          ? segmentsToSrt(activeSubtitleSegments)
          : selectiveSubtitles.length > 0 && activeSubtitleSegments.length > 0
            ? segmentsToSrt(activeSubtitleSegments)
            : null;
      const chaptersAss =
        burnChapterTitles && chapterTitles.length > 0
          ? generateChaptersAss(chapterTitles, chapterTitleStyle)
          : null;
      const kineticSubtitlesAss = buildCurrentKineticAss();

      const saved = await saveProjectTimeline(slug, {
        timeline: timelinePayload,
        subtitlesSrt,
        chaptersAss,
        kineticSubtitlesAss,
        ...(transcriptSegments.length > 0
          ? { transcriptJson: { segments: transcriptSegments } }
          : {}),
      });

      setSaveTimelineBanner({
        kind: 'success',
        message: `Kaydedildi: projects/${saved.projectSlug}/ (${saved.savedFiles.join(', ')})`,
      });
    } catch (err) {
      setSaveTimelineBanner({
        kind: 'error',
        message:
          err instanceof Error ? err.message : 'timeline.json proje klasörüne kaydedilemedi.',
      });
    } finally {
      setIsSavingTimeline(false);
    }
  };

  // Faz 4B: Sync newly generated ai_image & ai_video media from AIStudioBot / disk (fully automatic)
  const isSyncingAiBotRef = useRef(false);
  const autoSyncedOnMountRef = useRef<string | null>(null);
  const lastLiveSyncedCountRef = useRef<number>(0);

  const handleSyncAiBotMedia = async (options?: {
    silent?: boolean;
    slugOverride?: string;
  }): Promise<number> => {
    const silent = Boolean(options?.silent);
    if (isSyncingAiBotRef.current || scenes.length === 0) return 0;
    // v4.4-D: Never let a background disk read race against an in-flight media replacement save
    if (silent && mediaSaveQueueRef.current.isPending()) return 0;
    isSyncingAiBotRef.current = true;
    setIsSyncingAiBot(true);
    if (!silent) {
      setAiSyncBanner(null);
      logAction('Proje', 'Proje disk medyaları ve timeline senkronize ediliyor', {
        projectSlug: options?.slugOverride || projectSlug || undefined,
        sceneCount: scenes.length,
      });
    }

    try {
      const slug = options?.slugOverride || projectSlug || (await onEnsureProjectSlug());
      const res = await loadProjectTimeline(slug);
      onProjectAudioDetected?.(res.detectedAudioFile, res.audioStreamUrl);

      if (!res.exists) {
        if (!silent) {
          setAiSyncBanner({
            kind: 'warning',
            message: `projects/${slug}/timeline.json henüz yok. Otopilot başlatıldığında otomatik oluşturulacaktır.`,
          });
        }
        return 0;
      }

      const byId = new Map(
        res.syncedScenes.filter((s) => s.id).map((s) => [String(s.id), s])
      );
      const byOrder = new Map(res.syncedScenes.map((s) => [s.orderNumber, s]));

      let newlyImportedCount = 0;
      let totalMatchedOnDisk = 0;

      onBatchUpdateScenes((prev) =>
        prev.map((sc) => {
          const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
          if (!match) return sc;

          const mt = resolveSceneMediaType(sc);
          // Sync AIStudioBot-produced backdrop image & stale status for motion_graphic scenes
          if (mt === 'motion_graphic') {
            let nextScene = sc;
            if (match.motionBackdropImagePath) {
              const prevSpec = sc.motionSpec || { template: 'parallax_stage', data: {} };
              const prevData = (prevSpec.data || {}) as Record<string, unknown>;
              const prevBackdrop = getMotionBackdropImagePath(prevSpec);
              const changed =
                prevBackdrop !== match.motionBackdropImagePath || prevData.needsAiBackdrop === true;
              if (changed) {
                newlyImportedCount += 1;
              }
              totalMatchedOnDisk += 1;
              nextScene = {
                ...nextScene,
                motionSpec: {
                  ...prevSpec,
                  data: {
                    ...prevData,
                    imagePath: match.motionBackdropImagePath,
                    needsAiBackdrop: false,
                  },
                },
              };
            }
            const nextStale = Boolean(match.staleMotionBackdrop);
            if (Boolean(nextScene.staleMotionBackdrop) !== nextStale) {
              nextScene = { ...nextScene, staleMotionBackdrop: nextStale };
            }
            if (match.motionBackdropImagePath || nextScene !== sc) {
              return nextScene;
            }
          }

          if (!match.existsOnDisk) return sc;
          totalMatchedOnDisk += 1;

          if (mt === 'ai_video' || mt === 'stock_video') {
            const nextClips =
              match.videoClips && match.videoClips.length > 0
                ? match.videoClips
                : match.filename
                  ? [{ path: match.filename, trimStartSec: 0, speed: 1.0 }]
                  : sc.videoClips;
            const prevPath = sc.videoClips?.[0]?.path || sc.filename;
            const nextPath = nextClips?.[0]?.path || match.filename;
            if (nextPath && (prevPath !== nextPath || sc.status !== 'ready')) {
              newlyImportedCount += 1;
            }
            return {
              ...sc,
              filename: nextPath || sc.filename,
              videoClips: nextClips,
              status: 'ready',
            };
          }

          if (mt === 'ai_image' || mt === 'stock_image') {
            const nextPath = match.filename || match.imagePath;
            if (nextPath && (sc.filename !== nextPath || sc.status !== 'ready')) {
              newlyImportedCount += 1;
            }
            return {
              ...sc,
              filename: nextPath || sc.filename,
              ...(nextPath ? { imagePath: nextPath } : {}),
              status: 'ready',
            };
          }

          return sc;
        })
      );

      if (newlyImportedCount > 0 || !silent) {
        setMediaCacheBust(Date.now());
      }

      const diskReadyLabel =
        isAiVideoDisabled && res.readyAiVideoCount === 0
          ? `${res.readyAiImageCount} YZ Resim`
          : `${res.readyAiImageCount} YZ Resim, ${res.readyAiVideoCount} YZ Video`;

      if (newlyImportedCount > 0) {
        setAiSyncBanner({
          kind: 'success',
          message: `Otomatik senkronize edildi: ${newlyImportedCount} yeni medya sahnelere bağlandı ve 16:9 önizlemeye aktarıldı (Diskte hazır: ${diskReadyLabel}).`,
        });
      } else if (!silent && totalMatchedOnDisk > 0) {
        setAiSyncBanner({
          kind: 'success',
          message: `Tüm mevcut AIStudioBot medyaları güncel (Diskte hazır: ${diskReadyLabel}).`,
        });
      } else if (!silent) {
        setAiSyncBanner({
          kind: 'warning',
          message: isAiVideoDisabled
            ? `projects/${slug}/media/ klasöründe yeni üretilmiş YZ resim dosyası bulunamadı.`
            : `projects/${slug}/media/ klasöründe yeni üretilmiş YZ resim veya YZ video dosyası bulunamadı.`,
        });
      }

      return newlyImportedCount;
    } catch (err) {
      if (!silent) {
        setAiSyncBanner({
          kind: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'AIStudioBot medyaları senkronize edilirken hata oluştu.',
        });
      }
      return 0;
    } finally {
      isSyncingAiBotRef.current = false;
      setIsSyncingAiBot(false);
    }
  };

  const handleCopyAiBotCommand = async () => {
    try {
      await navigator.clipboard.writeText(aiBotCliCommand);
      setCopiedBotCmd(true);
      window.setTimeout(() => setCopiedBotCmd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  // Cila 3A: One-Click AIStudioBot Autopilot (Auto Chrome CDP launch/close + live log polling + auto sync)
  const [aiBotImagePlatform, setAiBotImagePlatform] =
    useState<AiStudioBotImagePlatform>('aistudio');
  const aiBotVideoModel: AiStudioBotVideoModel = 'omni';
  const [aiBotAutoCloseChrome, setAiBotAutoCloseChrome] = useState<boolean>(true);
  const [aiBotJob, setAiBotJob] = useState<AiStudioBotJobState | null>(null);
  const [aiBotError, setAiBotError] = useState<string | null>(null);
  const [isStartingAiBot, setIsStartingAiBot] = useState(false);
  const [isStoppingAiBot, setIsStoppingAiBot] = useState(false);
  const [activeAiBotSlug, setActiveAiBotSlug] = useState<string>(projectSlug);
  const aiBotPollRef = useRef<number | null>(null);
  const aiBotLogEndRef = useRef<HTMLDivElement | null>(null);
  const lastAutoSyncedFinishRef = useRef<string | null>(null);
  const handleSyncAiBotMediaRef = useRef(handleSyncAiBotMedia);
  handleSyncAiBotMediaRef.current = handleSyncAiBotMedia;

  const isAiBotActive = Boolean(
    isStartingAiBot ||
      aiBotJob?.status === 'launching_chrome' ||
      aiBotJob?.status === 'running'
  );

  const stopAiBotPolling = useCallback(() => {
    if (aiBotPollRef.current !== null) {
      window.clearInterval(aiBotPollRef.current);
      aiBotPollRef.current = null;
    }
  }, []);

  const startAiBotPolling = useCallback(
    (slug: string) => {
      stopAiBotPolling();
      const pollOnce = async () => {
        try {
          const res = await fetchAiStudioBotStatus(slug);
          setAiBotJob(res.job);

          // Otopilot calisirken yeni resim/video uretildikce canli ve sessiz senkronize et
          const producedTotal =
            (res.job.generatedImagesCount || 0) + (res.job.generatedVideosCount || 0);
          if (
            (res.job.status === 'running' || res.job.status === 'launching_chrome') &&
            producedTotal > lastLiveSyncedCountRef.current
          ) {
            lastLiveSyncedCountRef.current = producedTotal;
            void handleSyncAiBotMediaRef.current({ silent: true, slugOverride: slug });
          }

          if (
            res.job.status === 'done' ||
            res.job.status === 'error' ||
            res.job.status === 'stopped'
          ) {
            stopAiBotPolling();
            const finishSig = `${res.job.projectSlug}:${res.job.status}:${res.job.finishedAt || producedTotal}`;
            if (res.job.status === 'error' && res.job.error) {
              setAiBotError(res.job.error);
              notifyError('AIStudioBot Otopilot hatası', res.job.error);
            } else if (res.job.status === 'stopped') {
              notifyWarning('AIStudioBot Otopilot durduruldu', 'İşlem kullanıcı tarafından durduruldu.');
            } else if (res.job.status === 'done') {
              if (typeof res.job.missingCount === 'number' && res.job.missingCount > 0) {
                const readyCount = res.job.readyCount ?? producedTotal;
                const totalCount = res.job.totalCount ?? readyCount + res.job.missingCount;
                notifyWarning(
                  'AIStudioBot kısmen tamamlandı',
                  `${readyCount}/${totalCount} üretildi · ${res.job.missingCount} görsel eksik (tekrar dene veya Gemini Web kontrol et).`
                );
              } else {
                notifySuccess(
                  'AIStudioBot Otopilot tamamlandı',
                  'Üretilen YZ görseller ve videolar zaman çizelgesine otomatik senkronize ediliyor.'
                );
              }
            }

            // Tamamlanma, kismi basariyla hata veya Durdur — HER durumda otomatik senkronize et!
            if (lastAutoSyncedFinishRef.current !== finishSig) {
              lastAutoSyncedFinishRef.current = finishSig;
              void handleSyncAiBotMediaRef.current({
                silent: res.job.status !== 'done' && producedTotal === 0,
                slugOverride: res.job.projectSlug || slug,
              });
            }
          }
        } catch {
          // keep polling on transient hiccup
        }
      };
      aiBotPollRef.current = window.setInterval(() => {
        void pollOnce();
      }, 2000);
    },
    [stopAiBotPolling]
  );

  useEffect(() => {
    if (projectSlug) {
      setActiveAiBotSlug(projectSlug);
    }
  }, [projectSlug]);

  useEffect(() => {
    let mounted = true;
    if (projectSlug) {
      void fetchAiStudioBotStatus(projectSlug)
        .then((res) => {
          if (!mounted) return;
          if (res.job.status !== 'idle') {
            setAiBotJob(res.job);
            if (res.job.status === 'launching_chrome' || res.job.status === 'running') {
              startAiBotPolling(projectSlug);
            }
          }
        })
        .catch(() => undefined);
    }
    return () => {
      mounted = false;
      stopAiBotPolling();
    };
  }, [projectSlug, startAiBotPolling, stopAiBotPolling]);

  // 02 Zaman Cizelgesi acildiginda veya proje yuklendiginde diskteki yeni AIStudioBot medyasini sessizce otomatik senkronize et
  useEffect(() => {
    if (!projectSlug || scenes.length === 0) return;
    const mountSig = `${projectSlug}:${scenes.length}`;
    if (autoSyncedOnMountRef.current === mountSig) return;
    autoSyncedOnMountRef.current = mountSig;
    void handleSyncAiBotMediaRef.current({ silent: true, slugOverride: projectSlug });
  }, [projectSlug, scenes.length]);

  useEffect(() => {
    if (aiBotJob?.logs && aiBotJob.logs.length > 0) {
      aiBotLogEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [aiBotJob?.logs?.length]);

  const handleStartAiBotAutopilot = async (task: AiStudioBotTask) => {
    if (isAiBotActive || scenes.length === 0) return;
    setIsStartingAiBot(true);
    setAiBotError(null);
    setAiSyncBanner(null);

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      setActiveAiBotSlug(slug);
      lastLiveSyncedCountRef.current = 0;
      // Yeniden baslatmadan once diskte halihazirda uretilmis yeni dosyalar varsa sessizce senkronize et
      await handleSyncAiBotMedia({ silent: true, slugOverride: slug });
      const timelinePayload = buildCurrentTimelinePayload();
      const subtitlesSrt =
        burnSubtitles && activeSubtitleSegments.length > 0
          ? segmentsToSrt(activeSubtitleSegments)
          : null;
      const chaptersAss =
        burnChapterTitles && chapterTitles.length > 0
          ? generateChaptersAss(chapterTitles, chapterTitleStyle)
          : null;
      const kineticSubtitlesAss = buildCurrentKineticAss();

      const res = await runProjectAiStudioBot(slug, {
        task,
        imagePlatform: aiBotImagePlatform,
        videoModel: aiBotVideoModel,
        autoCloseChrome: aiBotAutoCloseChrome,
        timeline: timelinePayload,
        subtitlesSrt,
        chaptersAss,
        kineticSubtitlesAss,
      });
      setAiBotJob(res.job);
      startAiBotPolling(slug);
    } catch (err) {
      setAiBotError(
        err instanceof Error ? err.message : 'AIStudioBot otopilot başlatılamadı.'
      );
    } finally {
      setIsStartingAiBot(false);
    }
  };

  // v4.3-F: Omni 1.2 Flash (5-10 Altın Sahne) Video Modu modalı & başlatıcı
  const [omniVideoModalOpen, setOmniVideoModalOpen] = useState(false);

  const handleStartOmniVideoBot = async (videoJobs: OmniVideoJobSpec[]) => {
    if (isAiBotActive || scenes.length === 0) return;
    setIsStartingAiBot(true);
    setAiBotError(null);
    setAiSyncBanner(null);

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      setActiveAiBotSlug(slug);
      lastLiveSyncedCountRef.current = 0;
      const timelinePayload = buildCurrentTimelinePayload();
      const res = await runProjectAiStudioBot(slug, {
        task: 'videos',
        mode: 'video',
        imagePlatform: 'aistudio',
        videoModel: 'omni',
        autoCloseChrome: aiBotAutoCloseChrome,
        videoJobs,
        timeline: timelinePayload,
      });
      setAiBotJob(res.job);
      startAiBotPolling(slug);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'AIStudioBot Omni Video modu başlatılamadı.';
      setAiBotError(msg);
      throw err;
    } finally {
      setIsStartingAiBot(false);
    }
  };

  // Modül 2A: ⭐ Kendi Arşivim Ön-Taraması (Eksik ai_video / ai_image sahnelerini doldur)
  const [isFillingAiFromArchive, setIsFillingAiFromArchive] = useState(false);

  const handleFillMissingAiFromArchive = async () => {
    if (isFillingAiFromArchive || scenes.length === 0) return;
    setIsFillingAiFromArchive(true);
    setAiSyncBanner(null);

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await fillMissingAiScenesFromArchive(slug, scenes, {
        settings: editorSettings,
        aiMediaCuratorEnabled: studioFlow.aiMediaCuratorEnabled !== false,
      });

      if (res.warning && res.filledCount === 0) {
        setAiSyncBanner({ kind: 'warning', message: res.warning });
        return;
      }

      const hasUpdates =
        res.filledCount > 0 || (res.motionBackdropQueuedAiCount || 0) > 0;
      if (hasUpdates) {
        const bySceneId = new Map(res.results.map((r) => [r.sceneId, r]));
        const byOrder = new Map(res.results.map((r) => [r.orderNumber, r]));

        const nextScenes = scenes.map((sc) => {
          const match = bySceneId.get(sc.id) || byOrder.get(sc.orderNumber);
          if (!match) return sc;
          if (match.mediaType === 'motion_graphic') {
            if (!match.motionBackdropImagePath && !match.motionNeedsAiBackdrop) return sc;
            const prevSpec = sc.motionSpec || { template: 'parallax_stage', data: {} };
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
          if (match.mediaType === 'ai_video') {
            return {
              ...sc,
              filename: match.filename || sc.filename,
              videoClips: match.videoClips || sc.videoClips,
              status: 'ready' as const,
            };
          }
          return {
            ...sc,
            filename: match.filename || sc.filename,
            status: 'ready' as const,
          };
        });

        onBatchUpdateScenes(() => nextScenes);
        setMediaCacheBust(Date.now());

        // timeline.json'ı proje klasörüne de güncel kaydet ki AIStudioBot bu sahneleri otomatik atlasın/kuyruğa alsın
        try {
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          const subtitlesSrt =
            burnSubtitles && activeSubtitleSegments.length > 0
              ? segmentsToSrt(activeSubtitleSegments)
              : selectiveSubtitles.length > 0 && activeSubtitleSegments.length > 0
                ? segmentsToSrt(activeSubtitleSegments)
                : null;
          const chaptersAss =
            burnChapterTitles && chapterTitles.length > 0
              ? generateChaptersAss(chapterTitles, chapterTitleStyle)
              : null;
          const kineticSubtitlesAss = buildCurrentKineticAss(nextScenes);
          await saveProjectTimeline(slug, {
            timeline: timelinePayload,
            subtitlesSrt,
            chaptersAss,
            kineticSubtitlesAss,
            ...(transcriptSegments.length > 0
              ? { transcriptJson: { segments: transcriptSegments } }
              : {}),
          });
        } catch {
          // timeline save failure should not block UI update
        }

        const aiQueueNote =
          (res.motionBackdropQueuedAiCount || 0) > 0
            ? ` · ${res.motionBackdropQueuedAiCount} animasyon AI Studio arka plan kuyruğuna alındı`
            : '';
        const modeLabel = res.aiCuratorUsed
          ? '🧠 AI Küratör (KEEP Arşiv · ≥7/10)'
          : '⭐ Kendi Arşivim ön-taraması';
        const msg = `${modeLabel}: ${res.filledCount} eksik sahne yerel arşivden dolduruldu${aiQueueNote} (kalan eşleşmeyen: ${res.unmatchedCount}).`;
        setAiSyncBanner({ kind: 'success', message: msg });
        notifySuccess('Arşiv taraması tamamlandı', msg);
      } else {
        setAiSyncBanner({
          kind: 'warning',
          message: res.aiCuratorUsed
            ? `🧠 AI Küratör (${res.libraryItemCount} KEEP arşiv dosyası) tarandı; eksik YZ sahneleri için ≥7/10 uyumlu eşleşme bulunamadı.`
            : `⭐ Kendi Arşivim (${res.libraryItemCount} KEEP dosya) tarandı; eksik YZ sahneleri için sıkı eşleşme (2+ anlamlı terim) bulunamadı.`,
        });
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Kendi Arşivim YZ sahne ön-taraması başarısız oldu.';
      setAiSyncBanner({ kind: 'error', message: msg });
      notifyError('Arşiv ön-tarama hatası', msg);
    } finally {
      setIsFillingAiFromArchive(false);
    }
  };

  // Modül 2B: 👁️ YZ Görsel Editörü — Doğal Medya Kalite & Uyum Denetçisi
  const [isRunningVisionAudit, setIsRunningVisionAudit] = useState(false);
  const [visionAuditOpen, setVisionAuditOpen] = useState(false);
  const [visionAuditReport, setVisionAuditReport] = useState<VisionAuditResponse | null>(null);
  const [visionAuditError, setVisionAuditError] = useState<string | null>(null);
  const [visionFilterMode, setVisionFilterMode] = useState<'flagged' | 'all'>('flagged');
  const [stockPickerQueryOverride, setStockPickerQueryOverride] = useState<Record<string, string>>(
    {}
  );

  const readyNaturalScenesCount = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        if (mt === 'stock_video') {
          return Boolean(
            (sc.videoClips && sc.videoClips.some((c) => c.path && c.path.startsWith('media/'))) ||
              (sc.filename && sc.filename.startsWith('media/'))
          );
        }
        if (mt === 'stock_image') {
          return Boolean(sc.filename && sc.filename.startsWith('media/') && sc.status === 'ready');
        }
        return false;
      }).length,
    [scenes]
  );

  const handleRunVisionAuditNatural = async () => {
    if (isRunningVisionAudit || scenes.length === 0) return;
    setVisionAuditOpen(true);
    setIsRunningVisionAudit(true);
    setVisionAuditError(null);
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await runVisionAuditNatural(slug, scenes, editorSettings);
      setVisionAuditReport(res);
      setVisionFilterMode(res.flaggedCount > 0 ? 'flagged' : 'all');
      if (res.auditedCount === 0) {
        notifyWarning(
          'Denetlenecek doğal medya yok',
          'Önce Doğal Video veya Doğal Resim sahnelerini indirin.'
        );
      } else if (res.flaggedCount > 0) {
        notifyWarning(
          '👁️ YZ Görsel Editörü tamamlandı',
          `${res.auditedCount} doğal sahne denetlendi, ${res.flaggedCount} sahne 6 puanın altında.`
        );
      } else {
        notifySuccess(
          '👁️ YZ Görsel Editörü tamamlandı',
          `${res.auditedCount} doğal sahnenin tamamı 6+ puan aldı.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'YZ Görsel Editörü denetimi başarısız oldu.';
      setVisionAuditError(msg);
      notifyError('YZ Görsel Editörü hatası', msg);
    } finally {
      setIsRunningVisionAudit(false);
    }
  };

  const handleVisionReSearchScene = (item: VisionAuditItem) => {
    const sceneIdx = scenes.findIndex(
      (s) => s.id === item.sceneId || s.orderNumber === item.orderNumber
    );
    if (sceneIdx < 0) return;
    const sc = scenes[sceneIdx];
    if (item.betterQuery.trim()) {
      setStockPickerQueryOverride((prev) => ({ ...prev, [sc.id]: item.betterQuery.trim() }));
    }
    setOpenStockPickerSceneId(sc.id);
    setVisionAuditOpen(false);
    window.setTimeout(() => {
      document
        .getElementById(`timeline-scene-card-${sc.id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const handleVisionConvertScene = (
    item: VisionAuditItem,
    nextType: 'ai_image' | 'motion_graphic'
  ) => {
    const sceneIdx = scenes.findIndex(
      (s) => s.id === item.sceneId || s.orderNumber === item.orderNumber
    );
    if (sceneIdx < 0) return;
    onChangeSceneMediaType(sceneIdx, nextType);
    onUpdateScene(sceneIdx, {
      status: 'pending',
      filename: '',
      videoClips: [],
    });
    setVisionAuditReport((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.filter((x) => x.sceneId !== item.sceneId),
            flaggedCount: Math.max(0, prev.flaggedCount - (item.score < 6 ? 1 : 0)),
          }
        : prev
    );
    setAiSyncBanner({
      kind: 'success',
      message: `Sahne #${item.orderNumber} (${item.title}) → ${
        nextType === 'ai_image' ? 'YZ Resim' : 'Animasyon'
      } tipine çevrildi.`,
    });
  };

  const handleStopAiBotAutopilot = async () => {
    const slug = activeAiBotSlug || projectSlug;
    if (!slug || isStoppingAiBot) return;
    setIsStoppingAiBot(true);
    try {
      const res = await stopProjectAiStudioBot(slug);
      setAiBotJob(res.job);
      stopAiBotPolling();
      // Kismi basariyla durdurulduysa o ana kadar uretilmis medyalari aninda otomatik senkronize et
      void handleSyncAiBotMedia({ silent: false, slugOverride: slug });
    } catch (err) {
      setAiBotError(
        err instanceof Error ? err.message : 'AIStudioBot durdurulamadı.'
      );
    } finally {
      setIsStoppingAiBot(false);
    }
  };

  const handleStockCandidateSelected = async (
    sceneIdx: number,
    scene: TimelineScene,
    downloaded: StockDownloadResponse,
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ): Promise<void> => {
    const { patch, nextScenes: updatedScenes, resolvedIndex } = applySceneMediaReplacement(
      latestScenesForMotionRef.current,
      sceneIdx,
      scene,
      downloaded,
      candidate,
      mode
    );

    // Sync ref immediately BEFORE React re-renders so rapid consecutive edits never use stale state
    latestScenesForMotionRef.current = updatedScenes;
    onUpdateScene(resolvedIndex, patch);
    setMediaCacheBust(Date.now());

    setSceneSaveStatus((prev) => ({
      ...prev,
      [scene.id]: { state: 'saving', at: Date.now() },
    }));

    logAction(
      'Medya',
      mode === 'append_clip'
        ? `Sahneye ek video klip eklendi (${candidate.source})`
        : `Sahne medyası güncellendi (${candidate.source})`,
      {
        projectSlug: downloaded.projectSlug || projectSlug || undefined,
        sceneNumber: scene.orderNumber,
        sceneId: scene.id,
      }
    );

    // v4.4-D: Immediate, serialized atomic disk write to timeline.json with race-condition protection
    try {
      await mediaSaveQueueRef.current.enqueue(async () => {
        const activeSlug =
          (downloaded.projectSlug || '').trim() ||
          projectSlug.trim() ||
          (await onEnsureProjectSlug());
        if (!activeSlug) {
          throw new Error('Aktif proje klasörü (projectSlug) bulunamadı.');
        }
        const nextScenes = latestScenesForMotionRef.current;
        const timelinePayload = buildCurrentTimelinePayload(nextScenes);
        const transcriptExtras =
          transcriptSegments.length > 0
            ? {
                transcriptJson: { segments: transcriptSegments },
                subtitlesSrt: segmentsToSrt(transcriptSegments),
              }
            : {};
        if (activeSlug === projectSlug) {
          await saveProjectTimeline(projectSlug, { timeline: timelinePayload, ...transcriptExtras });
        } else {
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload, ...transcriptExtras });
        }
      });

      setSceneSaveStatus((prev) => ({
        ...prev,
        [scene.id]: { state: 'saved', at: Date.now() },
      }));
      setSaveTimelineBanner((prev) => (prev?.kind === 'error' ? null : prev));
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : 'Medya değişikliği timeline.json dosyasına yazılamadı.';
      setSceneSaveStatus((prev) => ({
        ...prev,
        [scene.id]: { state: 'error', message: errMsg, at: Date.now() },
      }));
      setSaveTimelineBanner({
        kind: 'error',
        message: `Sahne #${scene.orderNumber} medya değişikliği diske kaydedilemedi: ${errMsg}`,
      });
      notifyError('Medya diske kaydedilemedi', errMsg);
      throw err;
    }
  };

  const handleChangeSceneSfx = useCallback(
    (
      sceneIdx: number,
      scene: TimelineScene,
      patch: {
        muteAutoSfx?: boolean;
        sfxLocked?: boolean;
        customSfx?: SceneCustomSfxConfig | null;
        extraSfx?: SceneCustomSfxConfig[];
        sfxVolumeDb?: number | null;
      }
    ) => {
      const normalizedPatch: Partial<TimelineScene> = { ...patch };
      if ('sfxVolumeDb' in patch) {
        if (typeof patch.sfxVolumeDb === 'number' && Number.isFinite(patch.sfxVolumeDb)) {
          normalizedPatch.sfxVolumeDb = Math.max(-40, Math.min(0, Math.round(patch.sfxVolumeDb)));
        } else {
          normalizedPatch.sfxVolumeDb = null;
        }
      }
      if (normalizedPatch.customSfx && typeof normalizedPatch.customSfx.volumeDb === 'number') {
        normalizedPatch.customSfx = {
          ...normalizedPatch.customSfx,
          volumeDb: Math.max(-40, Math.min(0, Math.round(normalizedPatch.customSfx.volumeDb))),
        };
      }
      if ('extraSfx' in patch) {
        const rawList = Array.isArray(patch.extraSfx) ? patch.extraSfx : [];
        const seen = new Set<string>();
        const cleaned: SceneCustomSfxConfig[] = [];
        for (const item of rawList) {
          if (!item || typeof item.path !== 'string') continue;
          const cleanPath = item.path.trim();
          if (!cleanPath) continue;
          const key = cleanPath.replace(/\\/g, '/').toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          cleaned.push({
            path: cleanPath,
            ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
            ...(typeof item.volumeDb === 'number' && Number.isFinite(item.volumeDb)
              ? { volumeDb: Math.max(-40, Math.min(0, Math.round(item.volumeDb))) }
              : {}),
            ...(typeof item.fadeInSec === 'number' && Number.isFinite(item.fadeInSec) && item.fadeInSec >= 0
              ? { fadeInSec: item.fadeInSec }
              : {}),
            ...(typeof item.fadeOutSec === 'number' && Number.isFinite(item.fadeOutSec) && item.fadeOutSec >= 0
              ? { fadeOutSec: item.fadeOutSec }
              : {}),
          });
          if (cleaned.length >= 3) break;
        }
        normalizedPatch.extraSfx = cleaned.length > 0 ? cleaned : undefined;
      }

      const updatedScenes = latestScenesForMotionRef.current.map((sc, i) =>
        i === sceneIdx || sc.id === scene.id ? { ...sc, ...normalizedPatch } : sc
      );
      latestScenesForMotionRef.current = updatedScenes;
      onUpdateScene(sceneIdx, normalizedPatch);

      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      void mediaSaveQueueRef.current
        .enqueue(async () => {
          const nextScenes = latestScenesForMotionRef.current;
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
        })
        .catch(() => {
          // Silent fallback; timeline state remains updated in memory
        });
    },
    [onUpdateScene, projectSlug, buildCurrentTimelinePayload]
  );

  // v5.0.9 + v5.1.4: Live 16:9 Visual FX (Multi-VFX) & Animation Preview Pop-up State
  const [visualPreviewState, setVisualPreviewState] = useState<{
    isOpen: boolean;
    mode: VisualAndAnimationPreviewMode;
    sceneId: string | null;
    initialVfxProfile?: CinemaVfxPreviewProfile | 'none';
    initialVfxProfiles?: CinemaVfxPreviewProfile[];
    focusActorLabel?: string | null;
  }>({
    isOpen: false,
    mode: 'vfx',
    sceneId: null,
  });

  const handleChangeSceneAtmosphereFx = useCallback(
    (sceneIdx: number, scene: TimelineScene, patch: SceneVfxPatch) => {
      const normalizedPatch = applySceneVfxPatchWithMotionSync(scene, patch);
      const updatedScenes = latestScenesForMotionRef.current.map((sc, i) =>
        i === sceneIdx || sc.id === scene.id ? { ...sc, ...normalizedPatch } : sc
      );
      latestScenesForMotionRef.current = updatedScenes;
      onUpdateScene(sceneIdx, normalizedPatch);

      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      void mediaSaveQueueRef.current
        .enqueue(async () => {
          const nextScenes = latestScenesForMotionRef.current;
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
        })
        .catch(() => {
          // Silent fallback; state remains updated in memory
        });
    },
    [onUpdateScene, projectSlug, buildCurrentTimelinePayload]
  );

  const handleChangeSceneAtmosphereFxOverride = useCallback(
    (sceneIdx: number, scene: TimelineScene, nextOverride: AtmosphereFxOverride) => {
      const patch: SceneVfxPatch =
        nextOverride === 'auto'
          ? { atmosphereFxLayers: undefined, atmosphereFxOverride: 'auto' }
          : nextOverride === 'none'
            ? { atmosphereFxLayers: [], atmosphereFxOverride: 'none' }
            : { atmosphereFxLayers: [nextOverride], atmosphereFxOverride: nextOverride };
      handleChangeSceneAtmosphereFx(sceneIdx, scene, patch);
    },
    [handleChangeSceneAtmosphereFx]
  );

  const handleChangeSceneMotionAtmosphere = useCallback(
    (sceneIdx: number, scene: TimelineScene, nextAtmo: MotionAtmosphereChoice) => {
      const prevSpec = scene.motionSpec || { template: 'parallax_stage', data: {} };
      const prevData: Record<string, unknown> = {
        ...((prevSpec.data || {}) as Record<string, unknown>),
      };
      if (nextAtmo === 'auto') {
        delete prevData.atmosphere;
      } else {
        prevData.atmosphere = nextAtmo;
      }
      const nextSpec: SceneMotionSpec = {
        ...prevSpec,
        data: prevData,
      };
      const normalizedPatch: Partial<TimelineScene> = { motionSpec: nextSpec };
      const updatedScenes = latestScenesForMotionRef.current.map((sc, i) =>
        i === sceneIdx || sc.id === scene.id ? { ...sc, ...normalizedPatch } : sc
      );
      latestScenesForMotionRef.current = updatedScenes;
      onUpdateScene(sceneIdx, normalizedPatch);

      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      void mediaSaveQueueRef.current
        .enqueue(async () => {
          const nextScenes = latestScenesForMotionRef.current;
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
        })
        .catch(() => {
          // Silent fallback
        });
    },
    [onUpdateScene, projectSlug, buildCurrentTimelinePayload]
  );

  // v5.2.20: Atomic full-project batch SFX volume/mute apply across ALL scenes (0..N-1) sharing the same SFX file
  const handleBatchApplySameSfx = useCallback(
    (params: { targetSfxPath: string; volumeDb?: number | null; muteAutoSfx?: boolean }) => {
      const result = applySfxPatchToMatchingScenes({
        scenes: latestScenesForMotionRef.current,
        autoMatchByKey: autoSfxPreviewMap,
        matchedRealSfxBySceneIndex,
        targetSfxPath: params.targetSfxPath,
        volumeDb: params.volumeDb,
        muteAutoSfx: params.muteAutoSfx,
      });
      if (result.matchedCount === 0) return;

      latestScenesForMotionRef.current = result.scenes;
      onBatchUpdateScenes(() => result.scenes);

      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      void mediaSaveQueueRef.current
        .enqueue(async () => {
          const nextScenes = latestScenesForMotionRef.current;
          const timelinePayload = buildCurrentTimelinePayload(nextScenes);
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
        })
        .catch(() => {
          // Silent fallback
        });
    },
    [
      autoSfxPreviewMap,
      matchedRealSfxBySceneIndex,
      onBatchUpdateScenes,
      projectSlug,
      buildCurrentTimelinePayload,
    ]
  );

  // v5.0.1: Persistent per-SFX default dB preference (`sfx-library/user_sfx_defaults.json`)
  const handleSaveUserSfxDefault = useCallback(
    (targetSfxPath: string, volumeDb: number | null) => {
      const cleanPath = String(targetSfxPath || '').trim();
      if (!cleanPath) return;
      setUserSfxDefaults((prev) => {
        const next = { ...prev };
        if (volumeDb === null) {
          delete next[cleanPath];
        } else {
          next[cleanPath] = Math.max(-40, Math.min(0, Math.round(volumeDb)));
        }
        return next;
      });
      void saveUserSfxDefault(cleanPath, volumeDb)
        .then((res) => {
          if (res?.defaults && typeof res.defaults === 'object') {
            setUserSfxDefaults(res.defaults);
            window.dispatchEvent(
              new CustomEvent('belgesel:sfx-defaults-changed', {
                detail: { userDefaults: res.defaults },
              })
            );
          }
        })
        .catch(() => undefined);
    },
    []
  );

  // v5.2.0: Dock batch effects commit + Ctrl+Z Undo handlers (after buildCurrentTimelinePayload)
  const handleCommitDockBatchScenes = useCallback(
    (nextScenes: TimelineScene[], toastMessageTr: string) => {
      liveAudio.stopAllSfx(true);
      const prevSnapshot = latestScenesForMotionRef.current.map((sc) => ({
        ...sc,
        customSfx: sc.customSfx ? { ...sc.customSfx } : sc.customSfx,
        extraSfx: Array.isArray(sc.extraSfx) ? sc.extraSfx.map((item) => ({ ...item })) : sc.extraSfx,
        atmosphereFxLayers: Array.isArray(sc.atmosphereFxLayers)
          ? [...sc.atmosphereFxLayers]
          : sc.atmosphereFxLayers,
      }));
      effectsUndoStackRef.current = [
        ...effectsUndoStackRef.current.slice(-14),
        { scenes: prevSnapshot, labelTr: toastMessageTr },
      ];
      latestScenesForMotionRef.current = nextScenes;
      onBatchUpdateScenes(() => nextScenes);
      setEffectsDockToast({ messageTr: toastMessageTr, canUndo: true });

      const activeSlug = projectSlug.trim();
      if (!activeSlug) return;
      void mediaSaveQueueRef.current
        .enqueue(async () => {
          const timelinePayload = buildCurrentTimelinePayload(latestScenesForMotionRef.current);
          await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
        })
        .catch(() => {
          // Silent fallback; memory state remains updated
        });
    },
    [liveAudio, onBatchUpdateScenes, projectSlug, buildCurrentTimelinePayload]
  );

  const handleUndoLastEffectsAction = useCallback(() => {
    const stack = effectsUndoStackRef.current;
    if (stack.length === 0) return;
    liveAudio.stopAllSfx(true);
    const entry = stack[stack.length - 1];
    effectsUndoStackRef.current = stack.slice(0, -1);

    latestScenesForMotionRef.current = entry.scenes;
    onBatchUpdateScenes(() => entry.scenes);
    setEffectsDockToast({
      messageTr: `Geri alındı: ${entry.labelTr}`,
      canUndo: effectsUndoStackRef.current.length > 0,
    });

    const activeSlug = projectSlug.trim();
    if (!activeSlug) return;
    void mediaSaveQueueRef.current
      .enqueue(async () => {
        const timelinePayload = buildCurrentTimelinePayload(latestScenesForMotionRef.current);
        await saveProjectTimeline(activeSlug, { timeline: timelinePayload });
      })
      .catch(() => undefined);
  }, [liveAudio, onBatchUpdateScenes, projectSlug, buildCurrentTimelinePayload]);

  effectsUndoActionRef.current = handleUndoLastEffectsAction;

  const handleRemoveSubClip = (sceneIdx: number, scene: TimelineScene, clipIdx: number) => {
    const existing = scene.videoClips || [];
    const nextClips = existing.filter((_, idx) => idx !== clipIdx);
    onUpdateScene(sceneIdx, {
      videoClips: nextClips,
      filename: nextClips[0]?.path || scene.filename,
      status: nextClips.length > 0 ? 'ready' : 'pending',
    });
    logAction('Medya', `Sahneden #${clipIdx + 1}. alt klip kaldırıldı`, {
      projectSlug: projectSlug || undefined,
      sceneNumber: scene.orderNumber,
      sceneId: scene.id,
    });
  };

  const parsedTimeShiftFromSec = useMemo(
    () => parseTimeInputToSeconds(timeShiftFromInput),
    [timeShiftFromInput]
  );

  const parsedTimeShiftDeltaSec = useMemo(() => {
    const cleaned = timeShiftDeltaInput.trim().replace(',', '.');
    if (!cleaned || cleaned === '+' || cleaned === '-') return null;
    const val = Number(cleaned);
    if (!Number.isFinite(val)) return null;
    return Math.round(val * 100) / 100;
  }, [timeShiftDeltaInput]);

  const customHtmlScenesCount = useMemo(
    () =>
      scenes.filter(
        (sc) =>
          resolveSceneMediaType(sc) === 'motion_graphic' &&
          Boolean(
            sc.motionSpec?.template === 'custom_html' ||
              sc.motionSpec?.customHtmlPath ||
              sc.motionSpec?.inlineHtml
          )
      ).length,
    [scenes]
  );

  const resolvedAutopilotPlan = useMemo(
    () =>
      externalAutopilotPlan ??
      computeAutopilotPlan(
        {
          projectSlug,
          audioFileName,
          totalAudioDuration,
          transcriptSegments,
          chapterTitles,
          selectiveSubtitles,
          scenes,
          uploadedImageFilenames: images.map((im) => im.filename),
        },
        qualityAudit
      ),
    [
      externalAutopilotPlan,
      projectSlug,
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      scenes,
      images,
      qualityAudit,
    ]
  );

  const autopilotTaskCount = resolvedAutopilotPlan.tasks.length;

  useEffect(() => {
    if (openRetouchRequestNonce > 0) {
      setRetouchInitialTab(customHtmlScenesCount > 0 ? 'custom_html' : 'ai_images');
      setRetouchModalOpen(true);
    }
  }, [openRetouchRequestNonce, customHtmlScenesCount]);

  const totalMissingMediaCount =
    stockScenesStats.missingStock +
    motionScenesStats.missingMotion +
    missingAiImagesCount +
    missingAiVideosCount;

  const isEverythingReadyForExport =
    totalMissingMediaCount === 0 &&
    qualityAudit.counts.critical === 0 &&
    autopilotTaskCount === 0 &&
    scenes.length > 0;

  // v4.0-D: keep the latest callback in a ref so an inline arrow from the parent (new identity every render)
  // can never retrigger this effect and spam GET /api/media/pending-intake while renders are running.
  const onRefreshPendingMediaIntakeRef = useRef(onRefreshPendingMediaIntake);
  onRefreshPendingMediaIntakeRef.current = onRefreshPendingMediaIntake;
  useEffect(() => {
    if (!advancedToolsOpen) return;
    onRefreshPendingMediaIntakeRef.current?.();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAdvancedToolsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [advancedToolsOpen]);

  const timeShiftPreview = useMemo(() => {
    const isShiftVisible =
      advancedToolsOpen && (advancedToolsTab === 'all' || advancedToolsTab === 'timing_audio');
    if (
      !isShiftVisible ||
      parsedTimeShiftFromSec === null ||
      parsedTimeShiftDeltaSec === null ||
      Math.abs(parsedTimeShiftDeltaSec) < 0.005 ||
      scenes.length === 0
    ) {
      return null;
    }
    return shiftTimelineFromSec({
      scenes,
      transcript: transcriptSegments,
      dialogueSubtitles: selectiveSubtitles,
      chapterTitles,
      sfxTrack,
      fromSec: parsedTimeShiftFromSec,
      deltaSec: parsedTimeShiftDeltaSec,
      zoomSpeedPerSec,
      transitionDurationSec: dissolveSec,
    });
  }, [
    advancedToolsOpen,
    advancedToolsTab,
    parsedTimeShiftFromSec,
    parsedTimeShiftDeltaSec,
    scenes,
    transcriptSegments,
    selectiveSubtitles,
    chapterTitles,
    sfxTrack,
    zoomSpeedPerSec,
    dissolveSec,
  ]);

  const handleCapturePlayheadForShift = () => {
    const s = Math.max(0, Math.round(playheadSec * 100) / 100);
    const whole = Math.floor(s);
    const frac = Math.round((s - whole) * 100);
    const base = formatMMSS(whole);
    setTimeShiftFromInput(frac > 0 ? `${base}.${String(frac).padStart(2, '0')}` : base);
  };

  const handleApplyTimeShift = () => {
    if (parsedTimeShiftFromSec === null) {
      setTimeShiftBanner({
        kind: 'error',
        message: 'Geçerli bir başlangıç zamanı girin (örn. 08:41, 00:08:41 veya 521.5).',
      });
      return;
    }
    if (parsedTimeShiftDeltaSec === null || Math.abs(parsedTimeShiftDeltaSec) < 0.01) {
      setTimeShiftBanner({
        kind: 'warning',
        message: 'Kaydırma miktarı 0 olamaz (örn. +1.75, +2.0 veya -2.0).',
      });
      return;
    }

    const res = onShiftTimelineFrom(parsedTimeShiftFromSec, parsedTimeShiftDeltaSec);
    const sign = parsedTimeShiftDeltaSec >= 0 ? '+' : '';
    const parts: string[] = [`${res.affectedCounts.scenes} sahne`];
    if (res.affectedCounts.chapterTitles > 0) parts.push(`${res.affectedCounts.chapterTitles} başlık`);
    if (res.affectedCounts.dialogueSubtitles > 0)
      parts.push(`${res.affectedCounts.dialogueSubtitles} seçme altyazı`);
    if (res.affectedCounts.transcript > 0) parts.push(`${res.affectedCounts.transcript} transkript`);
    if (res.affectedCounts.sfxTrack > 0) parts.push(`${res.affectedCounts.sfxTrack} SFX`);

    setTimeShiftBanner({
      kind: 'success',
      message: `${formatMMSS(parsedTimeShiftFromSec)} sonrası ${sign}${parsedTimeShiftDeltaSec.toFixed(2)} sn kaydırıldı (${parts.join(' · ')} · Yeni toplam: ${formatMMSS(res.newTotalDurationSec)}).`,
    });
  };

  const handleUndoTimeShiftClick = () => {
    onUndoLastTimelineShift();
    setTimeShiftBanner({
      kind: 'success',
      message: 'Son zaman kaydırması geri alındı; tüm sahneler, başlıklar, altyazılar ve SFX önceki konumuna döndürüldü.',
    });
  };

  const handleReplaceAudioFileSelected = async (file: File) => {
    setReplaceAudioBanner(null);
    setStaleMotionIdsAfterResync([]);
    setResyncProgressMsg(null);
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    try {
      const info = await onReplaceAudio(file);
      const diff =
        info.prevDurationSec > 0 && info.durationSec > 0
          ? Number((info.durationSec - info.prevDurationSec).toFixed(2))
          : 0;
      const diffLabel =
        Math.abs(diff) >= 0.05
          ? ` · süre farkı: ${diff > 0 ? '+' : ''}${diff.toFixed(2)} sn`
          : '';
      const diskNote = info.savedToDisk ? ' · ✓ Proje klasörüne kaydedildi' : '';
      setReplaceAudioBanner({
        kind: 'success',
        message: `Yeni ses bağlandı: ${info.fileName} (${formatMMSS(info.durationSec)}${diffLabel}${diskNote}) — tüm medyalarınız korundu. Zamanlamayı yeni sese uyarlamak için aşağıdan seçim yapın:`,
        prevDurationSec: info.prevDurationSec,
        newDurationSec: info.durationSec,
        savedToDisk: Boolean(info.savedToDisk),
        resyncResult: null,
      });
    } catch (err) {
      setReplaceAudioBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Ses dosyası okunamadı.',
      });
    }
  };

  const handleRunProportionalResync = async () => {
    if (!onProportionalResyncAudio || isResyncingAudio) return;
    const prevDur = replaceAudioBanner?.prevDurationSec || totalAudioDuration;
    const newDur = replaceAudioBanner?.newDurationSec || totalAudioDuration;
    setIsResyncingAudio('proportional');
    setResyncProgressMsg(null);
    try {
      const res = await onProportionalResyncAudio(prevDur, newDur);
      setStaleMotionIdsAfterResync(res.staleMotionSceneIds);
      setReplaceAudioBanner((prev) => ({
        kind: 'success',
        message: res.summaryTr,
        prevDurationSec: prev?.prevDurationSec ?? prevDur,
        newDurationSec: res.newTotalDurationSec,
        savedToDisk: prev?.savedToDisk,
        resyncResult: res,
      }));
      notifySuccess('Hızlı orantılı ölçekleme tamamlandı', res.summaryTr);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orantılı ölçekleme başarısız oldu.';
      setReplaceAudioBanner((prev) => ({
        ...prev,
        kind: 'error',
        message: msg,
      }));
      notifyError('Ölçekleme hatası', msg);
    } finally {
      setIsResyncingAudio(null);
    }
  };

  const handleRunSmartResyncWithDeepgram = async () => {
    if (!onSmartResyncAudioWithDeepgram || isResyncingAudio) return;
    const prevDur = replaceAudioBanner?.prevDurationSec || totalAudioDuration;
    const newDur = replaceAudioBanner?.newDurationSec || totalAudioDuration;
    setIsResyncingAudio('deepgram');
    setResyncProgressMsg('Deepgram (nova-3) transkript çıkarılıyor...');
    try {
      const res = await onSmartResyncAudioWithDeepgram(prevDur, newDur, {
        onProgress: (p) => setResyncProgressMsg(p.message),
        onRetryWait: (n) =>
          setResyncProgressMsg(
            n ? `${n.reason} (${n.secondsLeft} sn sonra yeniden denenecek)` : null
          ),
      });
      setStaleMotionIdsAfterResync(res.staleMotionSceneIds);
      setReplaceAudioBanner((prev) => ({
        kind: 'success',
        message: res.summaryTr,
        prevDurationSec: prev?.prevDurationSec ?? prevDur,
        newDurationSec: res.newTotalDurationSec,
        savedToDisk: prev?.savedToDisk,
        resyncResult: res,
      }));
      notifySuccess('Akıllı ses senkronizasyonu tamamlandı', res.summaryTr);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Akıllı Deepgram senkronizasyonu başarısız oldu.';
      setReplaceAudioBanner((prev) => ({
        ...prev,
        kind: 'error',
        message: msg,
      }));
      notifyError('Akıllı senkronizasyon hatası', msg);
    } finally {
      setIsResyncingAudio(null);
      setResyncProgressMsg(null);
    }
  };

  const handleUndoAudioReplaceClick = async () => {
    if (!onUndoAudioReplace || isResyncingAudio) return;
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    await onUndoAudioReplace();
    setStaleMotionIdsAfterResync([]);
    setReplaceAudioBanner({
      kind: 'success',
      message: 'Önceki ses dosyasına ve zamanlamaya eksiksiz geri dönüldü.',
      resyncResult: null,
    });
  };

  const handleRenderStaleMotionScenes = async (sceneIds: string[]) => {
    if (sceneIds.length === 0 || isRenderingAllMotion || renderingMotionSceneId) return;
    setIsRenderingAllMotion(true);
    setIsStoppingAllMotion(false);
    setMotionRenderProgress(null);
    setMotionBanner(null);
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const freshPayload = buildCurrentTimelinePayload(latestScenesForMotionRef.current);
      const res = await startMotionBatchRender(
        slug,
        {
          timeline: freshPayload,
          sceneIds,
          force: true,
        },
        editorSettings
      );
      setStaleMotionIdsAfterResync([]);
      if (!res.alreadyRunning) {
        appliedMotionBatchKeysRef.current.clear();
        motionBatchFinalizedRunRef.current = null;
      }
      applyRenderedScenesFromBatchJob(res.job);
      if (res.job.status === 'running') {
        syncMotionBatchProgressUi(res.job);
        startMotionBatchPolling(slug);
      } else {
        finalizeMotionBatchJobUi(res.job, { notify: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Değişen animasyonlar yeniden render edilemedi.';
      setMotionBanner({ kind: 'error', message: msg });
      setIsRenderingAllMotion(false);
    }
  };

  const handleOpenProjectFolderFromTools = async () => {
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await openProjectOutputFolder(slug);
      setSaveTimelineBanner({
        kind: 'success',
        message: `Proje klasörü açıldı: ${res.openedPath}`,
      });
    } catch (err) {
      setSaveTimelineBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Proje klasörü açılamadı.',
      });
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1680px] space-y-6 px-4 py-6 xl:px-6">
      {/* Always-mounted hidden audio & image inputs */}
      <input
        ref={replaceAudioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,.aac,.flac,.ogg,audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleReplaceAudioFileSelected(file);
          e.target.value = '';
        }}
      />
      <input
        ref={reattachAudioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,.aac,.flac,audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onReattachAudio(file);
          e.target.value = '';
        }}
      />
      <input
        ref={reattachImagesInputRef}
        type="file"
        multiple
        accept="image/*,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          if (list.length > 0) onReattachImages(list);
          e.target.value = '';
        }}
      />

      {/* Hidden native audio element — never modifies or re-encodes the user's audio */}
      {audioObjectUrl && (
        <audio
          ref={audioRef}
          src={audioObjectUrl}
          preload="auto"
          onLoadedMetadata={(e) => {
            const effectiveMuted = isPlayerMuted || playerVolume <= 0.001;
            e.currentTarget.muted = effectiveMuted;
            e.currentTarget.volume = effectiveMuted ? 0 : playerVolume;
          }}
          onEnded={() => setIsPlaying(false)}
          className="hidden"
        />
      )}

      {/* v4.7.0 RADICALLY SIMPLIFIED STUDIO HEADER BAR (4 Hero Actions + Categorized Araçlar Dropdown) */}
      <section className="space-y-3 rounded-xl border border-white/[0.08] bg-[#131924] p-4 sm:p-5">
        {/* Compact Project Meta & Categorized Araçlar Dropdown Strip (v5.2.19 single-row desktop alignment) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3 xl:flex-nowrap">
          <div className="flex min-w-0 flex-wrap items-center gap-2 xl:flex-nowrap">
            <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 text-xs">
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
              <span className="max-w-[210px] truncate font-mono font-medium text-[#F1F5F9]">
                {projectSlug ? `projects/${projectSlug}` : 'Yeni Proje'}
              </span>
            </div>
            {(editorSettings || activeLlmLabel || alignmentModelUsed) && (() => {
              const fullRouteBadge = editorSettings
                ? formatActiveLlmRouteBadge(editorSettings)
                : activeLlmLabel || alignmentModelUsed;
              const compactRouteBadge = editorSettings
                ? formatActiveLlmRouteBadge(editorSettings, { compact: true })
                : `⚡ ${activeLlmLabel || alignmentModelUsed}`;
              return (
                <div
                  data-testid="step2-llm-route-badge"
                  title={`Aktif YZ Rotası: ${fullRouteBadge}`}
                  className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 text-xs md:flex"
                >
                  <span
                    className={`font-mono font-medium ${
                      fullRouteBadge.includes('Colab') ? 'text-sky-300' : 'text-[#CBD5E1]'
                    }`}
                  >
                    {compactRouteBadge}
                  </span>
                </div>
              );
            })()}
            {!projectSlug && (
              <button
                type="button"
                onClick={() => void onEnsureProjectSlug()}
                className="shrink-0 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
              >
                Klasör Oluştur
              </button>
            )}
          </div>

          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs text-[#94A3B8] xl:flex-nowrap">
            <span className="whitespace-nowrap font-mono tabular-nums text-[#CBD5E1]">
              {formatMMSS(totalAudioDuration)}
            </span>
            <span className="text-white/15">·</span>
            <span className="whitespace-nowrap font-mono tabular-nums text-[#CBD5E1]">{scenes.length} sahne</span>
            <span className="hidden text-white/15 2xl:inline">·</span>
            <span className="hidden whitespace-nowrap font-mono tabular-nums text-[#94A3B8] 2xl:inline">
              {dissolveSec.toFixed(1)}s dissolve
            </span>

            {/* v4.9.2: Tek-Tık Proje Bazlı 5-Broadcast Tema Seçici Pill */}
            <div ref={themeMenuRef} className="relative">
              <button
                type="button"
                aria-expanded={themeMenuOpen}
                aria-haspopup="menu"
                aria-label="Broadcast Tema Seçici"
                disabled={isSavingMotionTheme}
                onClick={() => {
                  setToolsMenuOpen(false);
                  setThemeMenuOpen((v) => !v);
                }}
                title={`Proje Broadcast Teması: ${activeMotionTheme.nameTr} (${activeMotionTheme.domainHintTr})`}
                className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-55 ${
                  themeMenuOpen
                    ? 'border-[#D99B26]/65 bg-[#D99B26]/15 text-[#FDE68A]'
                    : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-white/[0.24] hover:bg-[#1A2230]'
                }`}
              >
                {isSavingMotionTheme ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#D99B26]" />
                ) : (
                  <span
                    className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/25"
                    style={{ backgroundColor: activeMotionTheme.accent }}
                  />
                )}
                <span className="max-w-[128px] truncate">{activeMotionTheme.nameTr}</span>
                <ChevronDown
                  className={`h-3 w-3 text-[#94A3B8] transition-transform ${themeMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {themeMenuOpen && (
                <div
                  role="menu"
                  aria-label="5 Broadcast Tema Paleti"
                  className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1522]/98 p-1.5 shadow-2xl shadow-black/60 backdrop-blur-md"
                >
                  <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                      Broadcast Tema Paleti
                    </span>
                    <span className="font-mono text-[10px] text-[#64748B]">Proje İzole</span>
                  </div>

                  {MOTION_THEME_IDS.map((tid) => {
                    const t = MOTION_THEMES[tid];
                    const isActive = tid === effectiveMotionThemeId;
                    const isSuggested = tid === suggestedMotionThemeId;
                    return (
                      <button
                        key={tid}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
                        onClick={() => void handleSelectMotionTheme(tid)}
                        className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          isActive
                            ? 'bg-white/[0.09] text-[#F8FAFC]'
                            : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex shrink-0 items-center -space-x-1">
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-white/20"
                              style={{ backgroundColor: t.bg }}
                            />
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-white/30"
                              style={{ backgroundColor: t.accent }}
                            />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold">{t.nameTr}</span>
                              {isSuggested && (
                                <span className="rounded bg-[#D99B26]/20 px-1.5 py-0.2 text-[9px] font-semibold text-[#FDE68A]">
                                  Önerilen
                                </span>
                              )}
                            </div>
                            <p className="truncate text-[10px] text-[#94A3B8]">
                              {t.domainHintTr}
                            </p>
                          </div>
                        </div>
                        {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* v4.9.6: Proje Bazlı Kompakt "🌓 Atmosfer" Seçici Pill (Apple Sadeliği) */}
            {onChangeVisualMoodPreset && (
              <div ref={moodMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={moodMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Görsel Atmosfer Seçici"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setThemeMenuOpen(false);
                    setMoodMenuOpen((v) => !v);
                  }}
                  title={`Proje Görsel Atmosferi: ${activeVisualMoodMeta.labelTr} — ${activeVisualMoodMeta.hintTr}`}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                    moodMenuOpen || effectiveVisualMoodPreset !== 'neutral'
                      ? 'border-[#D99B26]/65 bg-[#D99B26]/15 text-[#FDE68A]'
                      : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-white/[0.24] hover:bg-[#1A2230]'
                  }`}
                >
                  <span aria-hidden="true">🌓</span>
                  <span className="max-w-[108px] truncate">{activeVisualMoodMeta.shortLabelTr}</span>
                  <ChevronDown
                    className={`h-3 w-3 text-[#94A3B8] transition-transform ${moodMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {moodMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Görsel Ruh Hali Modları"
                    className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1522]/98 p-1.5 shadow-2xl shadow-black/60 backdrop-blur-md"
                  >
                    <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                        Görsel Atmosfer
                      </span>
                      <span className="font-mono text-[10px] text-[#64748B]">Proje İzole</span>
                    </div>
                    {VISUAL_MOOD_PRESET_IDS.map((mid) => {
                      const m = VISUAL_MOOD_PRESETS[mid];
                      const isActive = mid === effectiveVisualMoodPreset;
                      return (
                        <button
                          key={mid}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          onClick={() => {
                            setMoodMenuOpen(false);
                            onChangeVisualMoodPreset(mid);
                          }}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'bg-white/[0.09] text-[#F8FAFC]'
                              : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                              style={{ backgroundColor: m.swatchHex }}
                            />
                            <div className="min-w-0">
                              <span className="block truncate text-xs font-semibold">{m.labelTr}</span>
                              <span className="block truncate text-[10px] text-[#94A3B8]">{m.hintTr}</span>
                            </div>
                          </div>
                          {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* v5.0.1: Proje Bazlı Kompakt "🏛️ Motif" Seçici Pill (Tema / Atmosfer yanında, 0 ekstra araç çubuğu) */}
            {onChangeCulturalMotif && (
              <div ref={motifMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={motifMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Kültürel Mimari Motif Seçici"
                  disabled={isSavingCulturalMotif}
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setThemeMenuOpen(false);
                    setMoodMenuOpen(false);
                    setMotifMenuOpen((v) => !v);
                  }}
                  title={`Proje Kültürel Mimari Motifi: ${activeCulturalMotifMeta.nameTr} — ${activeCulturalMotifMeta.hintTr}`}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-55 ${
                    motifMenuOpen || activeCulturalMotifMeta.id !== 'classic'
                      ? 'border-[#D99B26]/65 bg-[#D99B26]/15 text-[#FDE68A]'
                      : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-white/[0.24] hover:bg-[#1A2230]'
                  }`}
                >
                  {isSavingCulturalMotif ? (
                    <Loader2 className="h-3 w-3 animate-spin text-[#D99B26]" />
                  ) : (
                    <span aria-hidden="true">🏛️</span>
                  )}
                  <span className="max-w-[104px] truncate">{activeCulturalMotifMeta.shortLabelTr}</span>
                  <ChevronDown
                    className={`h-3 w-3 text-[#94A3B8] transition-transform ${motifMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {motifMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Kültürel Mimari Motifler"
                    className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1522]/98 p-1.5 shadow-2xl shadow-black/60 backdrop-blur-md"
                  >
                    <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                        Kültürel Mimari Motif
                      </span>
                      <span className="font-mono text-[10px] text-[#64748B]">Proje İzole</span>
                    </div>
                    {CULTURAL_MOTIF_IDS.map((mid) => {
                      const mf = CULTURAL_MOTIFS[mid];
                      const isActive = mid === activeCulturalMotifMeta.id;
                      return (
                        <button
                          key={mid}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          onClick={() => void handleSelectCulturalMotif(mid)}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'bg-white/[0.09] text-[#F8FAFC]'
                              : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="min-w-0">
                            <span className="block truncate text-xs font-semibold">{mf.nameTr}</span>
                            <span className="block truncate text-[10px] text-[#94A3B8]">{mf.hintTr}</span>
                          </div>
                          {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* v5.2.17: 0.1 Saniyelik Canlı Tema + Color Grading + Kültürel Motif Önizleme Butonu */}
            <button
              type="button"
              onClick={() => {
                setToolsMenuOpen(false);
                setThemeMenuOpen(false);
                setMoodMenuOpen(false);
                setMotifMenuOpen(false);
                setThemeLookPreviewOpen(true);
              }}
              title="0.1 saniyede Animasyon Teması, Sinematik Renk ve Kültürel Mimari Motif canlı önizlemesi"
              className="flex items-center gap-1.5 rounded-full border border-[#D99B26]/45 bg-[#D99B26]/10 px-3 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/75 hover:bg-[#D99B26]/20"
            >
              <span aria-hidden="true">👁️</span>
              <span>Önizle</span>
            </button>

            {/* Single Categorized 🧰 Araçlar ▾ Dropdown Menu */}
            <div ref={toolsMenuRef} className="relative">
              <button
                type="button"
                aria-expanded={toolsMenuOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setThemeMenuOpen(false);
                  setMoodMenuOpen(false);
                  setToolsMenuOpen((v) => !v);
                }}
                className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  toolsMenuOpen
                    ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#FDE68A]'
                    : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-white/[0.24] hover:bg-[#1A2230]'
                }`}
              >
                {isAutoFilling ||
                isFillingMultiClips ||
                isFillingAiFromArchive ||
                isRealigning ||
                isSavingTimeline ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                ) : (
                  <Wrench className="h-3.5 w-3.5 text-[#D99B26]" />
                )}
                <span>Araçlar</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${toolsMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {toolsMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1522]/98 p-1.5 shadow-2xl shadow-black/60 backdrop-blur-md"
                >
                  {/* Category 1: Ses & Zamanlama */}
                  <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                    Ses &amp; Zamanlama
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      replaceAudioInputRef.current?.click();
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <span className="flex items-center gap-2">
                      <Music className="h-3.5 w-3.5 text-indigo-300" />
                      <span>🎵 Sesi Değiştir (0-Kota Senkron)</span>
                    </span>
                  </button>
                  {transcriptSegments.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isRealigning}
                      onClick={() => {
                        setToolsMenuOpen(false);
                        onRealignWithHydrogen();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06] disabled:opacity-45"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 text-[#D99B26] ${isRealigning ? 'animate-spin' : ''}`}
                      />
                      <span>{isRealigning ? 'Yeniden Hizalanıyor...' : '🔄 Yeniden Hizala (Hydrogen)'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      setAdvancedToolsTab('timing_audio');
                      setAdvancedToolsOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <Clock className="h-3.5 w-3.5 text-amber-300" />
                    <span>⏱️ Zaman Kaydır (±sn) &amp; Zoom Hızı</span>
                  </button>
                  {transcriptSegments.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        setShowTranscript((v) => !v);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                    >
                      <span className="flex items-center gap-2">
                        <FileText className="h-3.5 w-3.5 text-[#94A3B8]" />
                        <span>📄 Transkript ({transcriptSegments.length})</span>
                      </span>
                      <span className="text-[10px] text-[#94A3B8]">
                        {showTranscript ? 'Gizle' : 'Göster'}
                      </span>
                    </button>
                  )}

                  <div className="my-1 border-t border-white/[0.07]" />

                  {/* Category 2: Medya & Ses Efektleri */}
                  <div className="px-2.5 pb-1 pt-1 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                    Medya &amp; Ses Efektleri
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      setRetouchInitialTab(customHtmlScenesCount > 0 ? 'custom_html' : 'ai_images');
                      setRetouchModalOpen(true);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <span className="flex items-center gap-2">
                      <Palette className="h-3.5 w-3.5 text-fuchsia-300" />
                      <span>🎨 Görsel &amp; Metin Rötuşları</span>
                    </span>
                    {customHtmlScenesCount > 0 && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200">
                        {customHtmlScenesCount} HTML
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={scenes.length === 0}
                    onClick={() => {
                      setToolsMenuOpen(false);
                      handleAutoPlaceSfx();
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06] disabled:opacity-45"
                  >
                    <span className="flex items-center gap-2">
                      <Volume2 className="h-3.5 w-3.5 text-sky-300" />
                      <span>🔊 SFX Yerleştir</span>
                    </span>
                    {sfxTrack.length > 0 && (
                      <span className="font-mono text-[10px] text-sky-300">{sfxTrack.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      reattachImagesInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-emerald-300" />
                    <span>🖼️ Resimleri Yeniden Bağla</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      setAdvancedToolsTab('all');
                      setAdvancedToolsOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <Bot className="h-3.5 w-3.5 text-cyan-300" />
                    <span>🤖 Stok, YZ Bot &amp; Gelişmiş Panel</span>
                  </button>

                  <div className="my-1 border-t border-white/[0.07]" />

                  {/* Category 3: Kayıt & Dışa Aktarım */}
                  <div className="px-2.5 pb-1 pt-1 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                    Kayıt &amp; Dışa Aktarım
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isSavingTimeline || scenes.length === 0}
                    onClick={() => {
                      setToolsMenuOpen(false);
                      void handleSaveTimelineToProject();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06] disabled:opacity-45"
                  >
                    <Save className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>💾 Kaydet (timeline.json)</span>
                  </button>
                  {transcriptSegments.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        handleDownloadSrt();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                    >
                      <Download className="h-3.5 w-3.5 text-[#94A3B8]" />
                      <span>📥 .SRT İndir</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      void handleOpenProjectFolderFromTools();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>📂 Proje Klasörünü Aç</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 4 Clean Hero Studio Actions — v5.2.1 zero-truncation flex-wrap bar */}
        <div
          data-testid="studio-hero-actions"
          className="flex flex-wrap items-start gap-2.5"
        >
          {/* 1. ✨ Otopilot (or Stop when AIStudioBot is running) */}
          {isAiBotActive ? (
            <button
              type="button"
              disabled={isStoppingAiBot}
              onClick={() => void handleStopAiBotAutopilot()}
              title={aiBotJob?.currentStage || 'YZ Bot çalışıyor — durdurmak için tıklayın'}
              className="flex shrink-0 items-center justify-between gap-2.5 whitespace-nowrap rounded-lg border border-rose-400/50 bg-rose-500/15 px-3.5 py-2.5 text-left text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
            >
              <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-rose-300" />
                <span className="whitespace-nowrap">
                  {isStoppingAiBot ? 'Durduruluyor...' : 'Otopilot · Durdur'}
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-rose-500/25 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                ⏹️ Durdur
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (onOpenAutopilot) {
                  onOpenAutopilot();
                } else if (onOpenWorkflowGuide) {
                  onOpenWorkflowGuide();
                } else {
                  setAdvancedToolsTab('all');
                  setAdvancedToolsOpen(true);
                }
              }}
              title={
                autopilotTaskCount > 0
                  ? resolvedAutopilotPlan.summaryHeadline
                  : 'Otonom Stüdyo Otopilotunu aç'
              }
              className={`flex shrink-0 items-center justify-between gap-2.5 whitespace-nowrap rounded-lg border px-3.5 py-2.5 text-left text-xs font-semibold transition-colors ${
                isEverythingReadyForExport
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-100 hover:bg-emerald-500/20'
                  : 'border-[#D99B26]/50 bg-[#D99B26]/14 text-[#FDE68A] hover:bg-[#D99B26]/22'
              }`}
            >
              <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <Sparkles
                  className={`h-4 w-4 shrink-0 ${
                    isEverythingReadyForExport ? 'text-emerald-300' : 'text-[#D99B26]'
                  }`}
                />
                <span className="whitespace-nowrap">✨ Otopilot</span>
              </span>
              {isEverythingReadyForExport ? (
                <span className="shrink-0 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                  Hazır
                </span>
              ) : autopilotTaskCount > 0 ? (
                <span className="shrink-0 rounded-full bg-[#D99B26]/25 px-2 py-0.5 font-mono text-[10px] font-bold text-[#FDE68A]">
                  {autopilotTaskCount} görev
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-rose-500/25 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                  {qualityAudit.counts.critical} uyarı
                </span>
              )}
            </button>
          )}

          {/* 2. ⚡ Akıllı Animasyon Tazeleme (Kriptografik Değişiklik Tespiti · 2 Net Seçenek) */}
          {(() => {
            const totalMotion = motionScenesStats.totalMotion;
            const fpChangedScenes =
              animFingerprintStatus && animFingerprintStatus.projectSlug === projectSlug.trim()
                ? animFingerprintStatus.scenes.filter((s) => s.needsRefresh)
                : [];
            const changedIdSet = new Set<string>(staleMotionIdsAfterResync);
            for (const s of fpChangedScenes) {
              changedIdSet.add(s.sceneId);
            }
            const changedIds = Array.from(changedIdSet);
            const fallbackMissingCount = motionScenesStats.missingMotion;
            const changedCount =
              changedIds.length > 0
                ? changedIds.length
                : !animFingerprintStatus
                  ? fallbackMissingCount
                  : 0;
            const hasChanges = changedCount > 0;
            const allMotionReady = totalMotion > 0 && !hasChanges;

            const reasonSummary = fpChangedScenes
              .slice(0, 4)
              .map(
                (s) =>
                  `#${s.orderNumber} ${s.reasonsTr[0] || 'Değişti'}`
              )
              .join(' · ');
            const overflowNote =
              fpChangedScenes.length > 4 ? ` (+${fpChangedScenes.length - 4})` : '';
            const hoverTooltip =
              fpChangedScenes.length > 0
                ? `${reasonSummary}${overflowNote}`
                : allMotionReady
                  ? 'Tüm animasyonların SHA-256 parmak izi güncel (SFX/altyazı/BGM değişiklikleri animasyonu gereksiz yere tetiklemez).'
                  : 'Değişen veya eksik animasyonları 3× paralel tazeler.';

            if (isRenderingAllMotion) {
              return (
                <button
                  type="button"
                  onClick={() => void handleStopAllMotionRender()}
                  className="flex shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-lg border border-violet-400/55 bg-violet-500/20 px-3.5 py-2.5 text-left text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/30"
                >
                  <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-violet-300" />
                    <span className="whitespace-nowrap">
                      {motionRenderProgress?.counterLabel || 'Render Ediliyor...'}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-rose-500/25 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                    Durdur
                  </span>
                </button>
              );
            }

            return (
              <div className="flex max-w-full flex-col gap-1">
                <div className="flex flex-wrap items-stretch gap-1.5">
                  <button
                    type="button"
                    disabled={
                      Boolean(renderingMotionSceneId) ||
                      totalMotion === 0
                    }
                    title={hoverTooltip}
                    onClick={() => {
                      if (changedIds.length > 0) {
                        void handleRenderStaleMotionScenes(changedIds);
                      } else if (fallbackMissingCount > 0 && !animFingerprintStatus) {
                        void handleRenderAllMotionGraphics();
                      } else {
                        void refreshAnimFingerprintStatus().then(() => {
                          setMotionBanner({
                            kind: 'success',
                            message: `✅ Animasyonlar güncel (0/${totalMotion}) — değişiklik tespit edilmedi.`,
                          });
                        });
                      }
                    }}
                    className={`flex shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-lg border px-3 py-2.5 text-left text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      hasChanges
                        ? 'border-violet-400/50 bg-violet-500/15 text-violet-100 hover:border-violet-300/70 hover:bg-violet-500/25'
                        : allMotionReady
                          ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-100 hover:border-emerald-400/55 hover:bg-emerald-950/40'
                          : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1]'
                    }`}
                  >
                    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                      {isCheckingAnimFingerprint ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-300" />
                      ) : hasChanges ? (
                        <Zap className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      ) : (
                        <Check
                          className={`h-3.5 w-3.5 shrink-0 ${
                            allMotionReady ? 'text-emerald-400' : 'text-[#64748B]'
                          }`}
                        />
                      )}
                      <span className="whitespace-nowrap">
                        {totalMotion === 0
                          ? 'Animasyon Yok (0)'
                          : hasChanges
                            ? `⚡ Değişenleri Tazele (${changedCount}/${totalMotion})`
                            : `✅ Animasyonlar Güncel (0/${totalMotion})`}
                      </span>
                    </span>
                  </button>

                  {totalMotion > 0 && (
                    <button
                      type="button"
                      disabled={Boolean(renderingMotionSceneId)}
                      onClick={() => void handleForceRefreshAllMotionGraphics()}
                      title={`Tüm ${totalMotion} animasyonu sıfırdan 3× paralel yeniden render et`}
                      className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3 py-2.5 text-xs font-semibold text-[#CBD5E1] transition-colors hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-violet-100 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Wand2 className="h-3.5 w-3.5 shrink-0 text-violet-300" />
                      <span>Tümünü Tazele</span>
                      <span className="font-mono text-[10px] text-[#94A3B8]">
                        ({totalMotion}/{totalMotion})
                      </span>
                    </button>
                  )}
                </div>

                {fpChangedScenes.length > 0 && (
                  <p
                    className="max-w-[420px] truncate px-0.5 text-[10px] text-amber-200/85"
                    title={hoverTooltip}
                  >
                    {reasonSummary}
                    {overflowNote}
                  </p>
                )}
              </div>
            );
          })()}

          {/* 3. 🕵️ YZ Son Kontrol */}
          <button
            type="button"
            onClick={() => setForensicAuditOpen(true)}
            className={`flex shrink-0 items-center justify-between gap-2.5 whitespace-nowrap rounded-lg border px-3.5 py-2.5 text-left text-xs font-semibold transition-colors ${
              forensicCriticalCount > 0
                ? 'border-rose-400/45 bg-rose-950/35 text-rose-100 hover:bg-rose-900/40'
                : forensicAuditReport && forensicCriticalCount === 0
                  ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-100 hover:bg-emerald-950/40'
                  : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-[#D99B26]/45 hover:bg-[#1A2230]'
            }`}
          >
            <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  forensicCriticalCount > 0
                    ? 'text-rose-300'
                    : forensicAuditReport
                      ? 'text-emerald-400'
                      : 'text-[#D99B26]'
                }`}
              />
              <span className="whitespace-nowrap">🕵️ YZ Son Kontrol</span>
            </span>
            {forensicCriticalCount > 0 ? (
              <span className="shrink-0 rounded-full bg-rose-500/25 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                {forensicCriticalCount} kritik
              </span>
            ) : forensicAuditReport ? (
              <span className="shrink-0 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                Temiz
              </span>
            ) : null}
          </button>

          {/* 4. Dışa Aktar → (Primary CTA) */}
          <button
            type="button"
            onClick={onProceedToExport}
            className="flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#D99B26] px-4 py-2.5 text-xs font-bold text-[#0B0F17] shadow-sm transition-colors hover:bg-[#E5AA38]"
          >
            <span className="whitespace-nowrap">Dışa Aktar</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </button>
        </div>

        {/* v4.9.2: Tema Değişikliği Sonrası 1-Tık Animasyon Tazeleme Çubuğu */}
        {themeRefreshBanner && themeRefreshBanner.sceneIds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-400/35 bg-violet-950/25 px-3.5 py-2 text-xs text-violet-100">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/30"
                style={{ backgroundColor: activeMotionTheme.accent }}
              />
              <span className="truncate">
                Tema <strong className="text-white">{themeRefreshBanner.themeName}</strong> olarak
                kaydedildi — {themeRefreshBanner.sceneIds.length} animasyon yeni temayla
                güncellenebilir.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={isRenderingAllMotion}
                onClick={() => {
                  const ids = themeRefreshBanner.sceneIds;
                  setThemeRefreshBanner(null);
                  void handleRenderStaleMotionScenes(ids);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-violet-400/55 bg-violet-500/25 px-3 py-1 text-[11px] font-bold text-violet-50 transition-colors hover:bg-violet-500/35 disabled:opacity-50"
              >
                {isRenderingAllMotion ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : null}
                <span>🎨 Animasyonları Yeni Temayla Tazele (3x Paralel)</span>
              </button>
              <button
                type="button"
                onClick={() => setThemeRefreshBanner(null)}
                aria-label="Bildirimi kapat"
                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-violet-200/80 transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-white active:scale-[0.98]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Compact Live AIStudioBot Activity Strip (visible only while running) */}
        {isAiBotActive && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-400/35 bg-cyan-950/25 px-3 py-2 text-xs text-cyan-100">
            <div className="flex min-w-0 items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
              <span className="truncate font-medium">
                🤖 YZ Bot çalışıyor: {aiBotJob?.currentStage || 'Hazırlanıyor...'}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setAdvancedToolsTab('aibot');
                  setAdvancedToolsOpen(true);
                }}
                className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/25"
              >
                Logları Gör
              </button>
              <button
                type="button"
                disabled={isStoppingAiBot}
                onClick={() => void handleStopAiBotAutopilot()}
                className="rounded border border-rose-400/50 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
              >
                ⏹️ Durdur
              </button>
            </div>
          </div>
        )}

        {/* v4.7.0 Smart 0-Quota Audio Replace & Resync Banner */}
        {replaceAudioBanner && (
          <div
            className={`space-y-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
              replaceAudioBanner.kind === 'success'
                ? 'border-indigo-400/35 bg-indigo-950/25 text-indigo-100'
                : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {replaceAudioBanner.kind === 'success' ? (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
                ) : (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                )}
                <span className="leading-relaxed">{replaceAudioBanner.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setReplaceAudioBanner(null)}
                className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
                aria-label="Bildirimi kapat"
              >
                ✕
              </button>
            </div>

            {isResyncingAudio && resyncProgressMsg && (
              <div className="flex items-center gap-2 rounded-md border border-indigo-400/25 bg-[#0B0F17]/70 px-2.5 py-1.5 text-[11px] text-indigo-200">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-300" />
                <span>{resyncProgressMsg}</span>
              </div>
            )}

            {/* Action Buttons: Deepgram Smart Resync + Instant Proportional + 1-Click Undo */}
            {replaceAudioBanner.kind === 'success' &&
              (replaceAudioBanner.newDurationSec || canUndoAudioReplace) && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {onSmartResyncAudioWithDeepgram && replaceAudioBanner.newDurationSec ? (
                    <button
                      type="button"
                      disabled={Boolean(isResyncingAudio)}
                      onClick={() => void handleRunSmartResyncWithDeepgram()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-indigo-400/50 bg-indigo-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-100 transition-colors hover:bg-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isResyncingAudio === 'deepgram' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Target className="h-3.5 w-3.5 text-indigo-300" />
                      )}
                      <span>🎯 Akıllı Senkronize Et (Deepgram · 0 YZ Kotası)</span>
                    </button>
                  ) : null}

                  {onProportionalResyncAudio && replaceAudioBanner.newDurationSec ? (
                    <button
                      type="button"
                      disabled={Boolean(isResyncingAudio)}
                      onClick={() => void handleRunProportionalResync()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isResyncingAudio === 'proportional' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5 text-emerald-300" />
                      )}
                      <span>⚡ Hızlı Orantılı Ölçekle (Anında)</span>
                    </button>
                  ) : null}

                  {canUndoAudioReplace && onUndoAudioReplace && (
                    <button
                      type="button"
                      disabled={Boolean(isResyncingAudio)}
                      onClick={() => void handleUndoAudioReplaceClick()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/45 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3 text-amber-300" />
                      <span>↩️ Eski Sese / Zamanlamaya Geri Al</span>
                    </button>
                  )}
                </div>
              )}

            {/* Post-resync diagnostic badges & 1-click Stale Motion Re-render link */}
            {replaceAudioBanner.resyncResult && (
              <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-2 text-[11px]">
                <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-indigo-200">
                  Çapa: {replaceAudioBanner.resyncResult.anchorCount}/{replaceAudioBanner.resyncResult.scenes.length}
                </span>
                {replaceAudioBanner.resyncResult.interpolatedCount > 0 && (
                  <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-slate-300">
                    Enterpole: {replaceAudioBanner.resyncResult.interpolatedCount}
                  </span>
                )}
                {replaceAudioBanner.resyncResult.reviewSceneOrders.length > 0 && (
                  <span className="rounded border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                    Kontrol önerilir: #{replaceAudioBanner.resyncResult.reviewSceneOrders.join(', #')}
                  </span>
                )}
                {replaceAudioBanner.resyncResult.staleMotionSceneIds.length > 0 && (
                  <button
                    type="button"
                    disabled={isRenderingAllMotion}
                    onClick={() =>
                      void handleRenderStaleMotionScenes(
                        replaceAudioBanner.resyncResult!.staleMotionSceneIds
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-500/20 px-2.5 py-1 text-xs font-medium text-violet-100 transition-all hover:border-violet-300/65 hover:bg-violet-500/30 active:scale-[0.98] disabled:opacity-50"
                  >
                    <Wand2 className="h-3 w-3 text-violet-300" />
                    <span>
                      Değişen {replaceAudioBanner.resyncResult.staleMotionSceneIds.length} animasyonu yeniden render et
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {timeShiftBanner && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              timeShiftBanner.kind === 'success'
                ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-100'
                : timeShiftBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {timeShiftBanner.kind === 'success' ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span>{timeShiftBanner.message}</span>
            </div>
            <div className="flex items-center gap-2">
              {canUndoTimeShift && (
                <button
                  type="button"
                  onClick={handleUndoTimeShiftClick}
                  className="rounded border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25"
                >
                  ↩️ Geri Al
                </button>
              )}
              <button
                type="button"
                onClick={() => setTimeShiftBanner(null)}
                className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Auto-Fill / Save Feedback Strips */}
        {aiSyncBanner && (
          <div
            className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              aiSyncBanner.kind === 'success'
                ? 'border-cyan-400/35 bg-cyan-950/25 text-cyan-100'
                : aiSyncBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {aiSyncBanner.kind === 'success' ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-300" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span>{aiSyncBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setAiSyncBanner(null)}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              ✕
            </button>
          </div>
        )}

        {isAutoFilling && (
          <div className="space-y-1.5 rounded-md border border-emerald-500/25 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-200">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              <span>
                {studioFlow.preferLocalLibrary !== false
                  ? 'Öncelik sırası: 1. ⭐ Kendi Arşivim → 2. Pexels (Browser · API-siz) → 3. Pixabay → 4. Wikimedia Commons üzerinden yatay HD adaylar eşleştiriliyor...'
                  : 'Pexels (Browser · API-siz) → Pixabay → Wikimedia Commons üzerinden yatay HD adaylar aranıp proje klasörüne indiriliyor...'}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[#0B0F17]">
              <div className="h-full w-2/3 animate-pulse bg-emerald-400" />
            </div>
          </div>
        )}

        {autoFillBanner && (
          <div
            className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              autoFillBanner.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                : autoFillBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {autoFillBanner.kind === 'success' ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span>{autoFillBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setAutoFillBanner(null)}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              ✕
            </button>
          </div>
        )}

        {isRenderingAllMotion && (
          <div className="space-y-1.5 rounded-md border border-violet-500/25 bg-violet-950/20 px-3 py-2 text-xs text-violet-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-400" />
                <span className="truncate font-medium">
                  {motionRenderProgress
                    ? `🎬 ${motionRenderProgress.counterLabel} — ${motionRenderProgress.sceneTitle}`
                    : '🎬 Timeline kaydediliyor ve hazır animasyonlar kontrol ediliyor...'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {motionRenderProgress && (
                  <span className="font-mono text-[11px] tabular-nums text-violet-300">
                    ⏳ {formatEtaLabel(motionRenderProgress.etaSeconds)}
                    {motionRenderProgress.failed > 0 ? ` · ${motionRenderProgress.failed} hata` : ''}
                  </span>
                )}
                <button
                  type="button"
                  disabled={isStoppingAllMotion}
                  onClick={handleStopAllMotionRender}
                  className="rounded border border-rose-400/45 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-200 transition-colors hover:bg-rose-500/30 disabled:opacity-50"
                >
                  {isStoppingAllMotion ? 'Durduruluyor...' : '⏹️ Durdur'}
                </button>
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F17]">
              {motionRenderProgress ? (
                <div
                  className="h-full bg-violet-400 transition-all duration-300"
                  style={{
                    width: `${Math.max(
                      4,
                      Math.min(
                        100,
                        Math.round(
                          (motionRenderProgress.current / Math.max(1, motionRenderProgress.total)) *
                            100
                        )
                      )
                    )}%`,
                  }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse bg-violet-400" />
              )}
            </div>
          </div>
        )}

        {motionBanner && (
          <div
            className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              motionBanner.kind === 'success'
                ? 'border-violet-400/35 bg-violet-950/25 text-violet-100'
                : motionBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {motionBanner.kind === 'success' ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              )}
              <span>{motionBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setMotionBanner(null)}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              ✕
            </button>
          </div>
        )}

        {sfxBanner && (
          <div
            className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              sfxBanner.kind === 'success'
                ? 'border-sky-400/35 bg-sky-950/25 text-sky-100'
                : 'border-amber-500/30 bg-amber-950/25 text-amber-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {sfxBanner.kind === 'success' ? (
                <Volume2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-300" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              )}
              <span>{sfxBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSfxBanner(null)}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              ✕
            </button>
          </div>
        )}

        {saveTimelineBanner && (
          <div
            className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              saveTimelineBanner.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {saveTimelineBanner.kind === 'success' ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              )}
              <span>{saveTimelineBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSaveTimelineBanner(null)}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              ✕
            </button>
          </div>
        )}

        {/* Row 2: 3-Level Quality & Editorial Summary Bar */}
        <EditorialSummaryBar
          report={editorialReport}
          qualityAudit={qualityAudit}
          onJumpToScene={handleQualityIssueJump}
          compact
          hideZeroAiVideo={isAiVideoDisabled}
        />

        {/* Collapsible Transcript & .SRT Drawer */}
        {showTranscript && transcriptSegments.length > 0 && (
          <div className="border-t border-white/[0.07] pt-4">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#CBD5E1]">
                Zaman Damgalı Türkçe Transkript ({transcriptSegments.length} satır · Tıklayarak o ana gidin)
              </span>
              <button
                type="button"
                onClick={handleDownloadSrt}
                className="flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
              >
                <Download className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>.SRT İndir</span>
              </button>
            </div>
            <div className="max-h-56 divide-y divide-white/[0.04] overflow-y-auto rounded-md border border-white/[0.07] bg-[#0B0F17]">
              {transcriptSegments.map((seg, idx) => (
                <button
                  key={`${seg.startSec}_${idx}`}
                  type="button"
                  onClick={() => seekTo(seg.startSec, true)}
                  className="flex w-full items-start gap-3 px-3 py-2 text-left transition-colors hover:bg-white/[0.03]"
                >
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#D99B26]">
                    [{formatMMSS(seg.startSec)} – {formatMMSS(seg.endSec)}]
                  </span>
                  <span className="text-xs leading-relaxed text-[#CBD5E1]">{seg.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Compact Missing-Audio Notice (hidden whenever audio is auto-bound or uploaded) */}
      {!audioObjectUrl && projectAudioStatus !== 'checking' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/25 bg-amber-950/15 px-3 py-2 text-xs text-amber-200/90">
          <span>⚠️ Ses dosyası bulunamadı</span>
          <button
            type="button"
            onClick={() => reattachAudioInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded border border-amber-400/35 bg-[#0B0F17] px-2.5 py-1 text-xs font-medium text-[#F1F5F9] transition-colors hover:border-[#D99B26]/60"
          >
            <Upload className="h-3.5 w-3.5 text-[#D99B26]" />
            <span>Ses Yükle</span>
          </button>
        </div>
      )}

      {/* HYBRID LIVE 16:9 PREVIEW PLAYER */}
      <section
        ref={playerWrapperRef}
        className={
          isFullscreen
            ? 'fixed inset-0 z-50 flex flex-col justify-between bg-black p-3 sm:p-5'
            : 'scroll-mt-16 rounded-lg border border-white/[0.08] bg-[#131924]'
        }
      >
        <div
          className={
            isFullscreen
              ? 'mx-auto flex h-full w-full max-w-[1680px] flex-col justify-between gap-3'
              : 'mx-auto max-w-[1080px] p-4 pb-3 sm:p-5 sm:pb-4'
          }
        >
          {/* 16:9 Stage Container */}
          <div
            className={
              isFullscreen
                ? 'flex min-h-0 flex-1 items-center justify-center'
                : 'w-full'
            }
          >
            <div
              onDoubleClick={toggleFullscreen}
              className={`relative isolate aspect-video overflow-hidden bg-[#05070B] ${
                isFullscreen
                  ? 'max-h-full w-auto max-w-full rounded-sm border border-white/[0.08]'
                  : 'w-full rounded-md border border-white/[0.08]'
              }`}
              style={
                isFullscreen
                  ? { width: 'min(100%, calc((100vh - 128px) * 16 / 9))' }
                  : undefined
              }
            >
              {/* Previous Static Clip underneath during dissolve overlap */}
              {isInDissolve && prevScene && prevImgUrl && (() => {
                const prevMood = resolvePreviewMoodGrade(prevScene);
                return (
                  <img
                    src={prevImgUrl}
                    alt={prevScene.cleanTitle}
                    className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover will-change-transform"
                    style={{
                      transform: prevMotionEval.transform,
                      opacity: 1,
                      ...(prevMood.mediaFilterCss !== 'none' ? { filter: prevMood.mediaFilterCss } : {}),
                    }}
                  />
                );
              })()}

              {/* Active Clip: Real synchronized 0-loop <video> OR 7-motion static <img> OR Sleek Pending Media Card */}
              {(() => {
                const activeMood = resolvePreviewMoodGrade(activeScene);
                const mediaFilterStyle =
                  activeMood.mediaFilterCss !== 'none' ? { filter: activeMood.mediaFilterCss } : undefined;
                return (
                  <>
                    {activeScene && activeVideoTarget ? (
                      <video
                        ref={activeVideoRef}
                        key={activeVideoTarget.url}
                        src={activeVideoTarget.url}
                        muted={true}
                        playsInline
                        preload="auto"
                        onPlay={handleForceMuteVideoEvent}
                        onLoadedMetadata={(e) => {
                          const el = e.currentTarget;
                          forceMuteVideoElement(el);
                          const dur = el.duration;
                          if (Number.isFinite(dur) && dur > 0.2) {
                            const baseKey = activeVideoTarget.baseUrl;
                            setMeasuredClipDurations((prev) =>
                              prev[baseKey] && Math.abs(prev[baseKey] - dur) < 0.05
                                ? prev
                                : { ...prev, [baseKey]: Number(dur.toFixed(2)) }
                            );
                          }
                        }}
                        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover will-change-transform"
                        style={{
                          opacity: isInDissolve ? dissolveProgress : 1,
                          transform: activeVideoTarget.isHoldZoom
                            ? `scale(${activeVideoTarget.holdScale.toFixed(4)})`
                            : 'scale(1)',
                          ...mediaFilterStyle,
                        }}
                      />
                    ) : activeScene && activeImgUrl ? (
                      <img
                        src={activeImgUrl}
                        alt={activeScene.cleanTitle}
                        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover will-change-transform"
                        style={{
                          transform: activeMotionEval.transform,
                          opacity: isInDissolve ? dissolveProgress : 1,
                          ...mediaFilterStyle,
                        }}
                      />
                    ) : null}

                    {/* v4.9.9: 1:1 Cinematic Color Grading Tint, Vignette & Glow Preview Layers (never applied to motion_graphic / custom_html / brand_intro) */}
                    {activeScene && !activeMood.exempt && activeMood.tintOverlayCss && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-[4]"
                        style={{
                          background: activeMood.tintOverlayCss,
                          mixBlendMode: activeMood.tintBlendMode || 'soft-light',
                        }}
                      />
                    )}
                    {activeScene && !activeMood.exempt && activeMood.vignetteOverlayCss && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-[5]"
                        style={{ background: activeMood.vignetteOverlayCss }}
                      />
                    )}
                    {activeScene && !activeMood.exempt && activeMood.glowOverlayCss && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-[6]"
                        style={{ background: activeMood.glowOverlayCss, mixBlendMode: 'screen' }}
                      />
                    )}
                  </>
                );
              })()}
              {activeScene && !activeVideoTarget && !activeImgUrl && (
                <div
                  className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#0B1120] via-[#111827] to-[#0B0F17] p-6 text-center"
                  style={{ opacity: isInDissolve ? dissolveProgress : 1 }}
                >
                  <div className="max-w-lg space-y-3 rounded-lg border border-white/[0.1] bg-black/45 p-5 backdrop-blur-sm">
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-semibold ${SCENE_MEDIA_TYPE_META[activeMediaType].badgeClass}`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${SCENE_MEDIA_TYPE_META[activeMediaType].dotClass}`}
                        />
                        {SCENE_MEDIA_TYPE_META[activeMediaType].label}
                      </span>
                      <span className="font-mono text-xs text-[#94A3B8]">
                        Medya Bekleniyor · Sahne #{activeScene.orderNumber}
                      </span>
                    </div>

                    <h3 className="font-display text-base font-medium text-[#F1F5F9]">
                      {activeScene.cleanTitle}
                    </h3>

                    {activeMediaType === 'motion_graphic' && activeScene.motionSpec && (
                      <div className="rounded border border-violet-400/25 bg-violet-950/25 px-3 py-2 text-left text-xs text-violet-100">
                        <p className="font-semibold text-violet-200">
                          Şablon:{' '}
                          {MOTION_TEMPLATE_LABELS[activeScene.motionSpec.template] ||
                            activeScene.motionSpec.template}
                        </p>
                        {typeof activeScene.motionSpec.data?.title === 'string' && (
                          <p className="mt-1 text-violet-100/90">
                            {activeScene.motionSpec.data.title}
                          </p>
                        )}
                        {typeof activeScene.motionSpec.data?.excerpt === 'string' && (
                          <p className="mt-1 line-clamp-3 italic text-violet-200/80">
                            “{activeScene.motionSpec.data.excerpt}”
                          </p>
                        )}
                      </div>
                    )}

                    {(activeMediaType === 'stock_video' || activeMediaType === 'stock_image') &&
                      activeScene.stockQueries &&
                      activeScene.stockQueries.length > 0 && (
                        <div className="flex flex-wrap items-center justify-center gap-1.5">
                          {activeScene.stockQueries.map((sq, i) => (
                            <span
                              key={i}
                              className="rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-0.5 font-mono text-[10px] text-[#CBD5E1]"
                            >
                              {sq}
                            </span>
                          ))}
                        </div>
                      )}

                    {activeScene.imagePrompt && (
                      <p className="line-clamp-3 text-xs leading-relaxed text-[#94A3B8]">
                        {activeScene.imagePrompt}
                      </p>
                    )}

                    {!activeScene.imagePrompt && activeScene.matchedExcerpt && (
                      <p className="line-clamp-2 text-xs italic text-[#94A3B8]">
                        “{activeScene.matchedExcerpt}”
                      </p>
                    )}
                  </div>
                </div>
              )}
              {!activeScene && (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[#64748B]">
                  <Clapperboard className="h-8 w-8 opacity-40" />
                  <p className="text-xs">Önizlenecek sahne yok</p>
                </div>
              )}

              {/* v5.1.4: 1:1 Cinema Volumetric Multi-VFX Preview Overlay (up to 3 simultaneous profiles) */}
              {activeVfxPreviewProfiles.length > 0 && (
                <CinemaVfxPreviewOverlay
                  profiles={activeVfxPreviewProfiles}
                  elapsedSec={activeElapsedSec}
                  sceneOrder={activeScene?.orderNumber ?? 1}
                  mode={atmosphereFxMode}
                />
              )}

              {/* v5.2.5: Live 1:1 Animated Red-White Positionable YouTube Engagement Preview */}
              {activeYoutubeCtaPlacements.map((placement) => {
                const posStyle = resolveYoutubeCtaPreviewPosition(placement);
                const elapsedInPlacement = Math.max(0, playheadSec - placement.startSec);
                return (
                  <div
                    key={placement.id}
                    data-testid={`live-youtube-cta-${placement.variantId}`}
                    style={posStyle}
                    className="pointer-events-none absolute z-20 transition-all duration-300"
                  >
                    <YoutubeCtaOverlayCard
                      placement={placement}
                      channelName={channelName}
                      logoUrl={brandLogoUrl}
                      elapsedSec={elapsedInPlacement}
                      durationSec={placement.durationSec}
                    />
                  </div>
                );
              })}

              {/* v5.2.1 / v5.2.2: Top-Left Scene HUD (z-20 inside isolate stage -> strictly below sticky TopBar z-40) */}
              {activeScene && (
                <div
                  ref={hudScenePickerRef}
                  data-testid="preview-active-scene-badge"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className="absolute left-3 top-3 z-20 flex max-w-[calc(100%-128px)] items-center gap-1.5 rounded-lg border border-white/[0.12] bg-black/70 px-1.5 py-1 shadow-lg backdrop-blur-md"
                >
                  {/* Tactile Prev / #N/Total Picker / Next */}
                  <div className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-white/[0.06] p-0.5">
                    <button
                      type="button"
                      data-testid="hud-prev-scene-btn"
                      disabled={activeIdx <= 0}
                      title="Önceki sahne"
                      aria-label="Önceki sahne"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHudScenePickerOpen(false);
                        handleStepScene(-1);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[10px] text-[#E2E8F0] transition-colors hover:bg-white/[0.14] hover:text-white active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <span aria-hidden="true">◀</span>
                    </button>

                    <button
                      type="button"
                      data-testid="hud-scene-picker-trigger"
                      title="Sahne seç ve atla"
                      aria-label={`Sahne seçici (${activeScene.orderNumber} / ${scenes.length})`}
                      aria-expanded={hudScenePickerOpen}
                      aria-haspopup="listbox"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHudScenePickerOpen((open) => !open);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded px-1.5 font-mono text-[11px] font-semibold tabular-nums transition-colors hover:bg-white/[0.12] active:scale-[0.97]"
                    >
                      <span className="text-[#D99B26]">#{activeScene.orderNumber}</span>
                      <span className="text-[10px] font-normal text-[#94A3B8]">
                        /{scenes.length}
                      </span>
                      <ChevronDown
                        className={`h-3 w-3 text-[#94A3B8] transition-transform ${
                          hudScenePickerOpen ? 'rotate-180 text-[#D99B26]' : ''
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      data-testid="hud-next-scene-btn"
                      disabled={activeIdx < 0 || activeIdx >= scenes.length - 1}
                      title="Sonraki sahne"
                      aria-label="Sonraki sahne"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHudScenePickerOpen(false);
                        handleStepScene(1);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[10px] text-[#E2E8F0] transition-colors hover:bg-white/[0.14] hover:text-white active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <span aria-hidden="true">▶</span>
                    </button>
                  </div>

                  <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-white/[0.12]" />

                  {/* Clickable Scene Type & Title -> smoothly scrolls to scene card */}
                  <button
                    type="button"
                    data-testid="hud-scroll-to-scene-btn"
                    title="Sahne planında bu sahneye git"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHudScenePickerOpen(false);
                      scrollToTimelineSceneCard(activeScene.id, 1800);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-white/[0.08] focus:outline-none focus:ring-1 focus:ring-[#D99B26]/75"
                  >
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${SCENE_MEDIA_TYPE_META[activeMediaType].badgeClass}`}
                    >
                      {SCENE_MEDIA_TYPE_META[activeMediaType].shortLabel}
                    </span>
                    <span className="max-w-[140px] truncate font-mono text-[11px] text-[#F1F5F9] sm:max-w-[240px]">
                      {activeScene.cleanTitle || activeScene.filename}
                    </span>
                    {isStaticSceneMediaType(activeMediaType) ? (
                      <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-[#94A3B8] md:inline">
                        · {CAMERA_MOTION_LABEL_MAP[activeCameraMotion]} {formatPct(activeMotionEval.scale)}
                      </span>
                    ) : activeVideoTarget ? (
                      <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-emerald-300 md:inline">
                        · Klip {activeVideoTarget.clipIndex + 1}/{activeVideoTarget.clipCount}
                        {activeVideoTarget.isHoldZoom
                          ? ' · Hold Zoom'
                          : activeVideoTarget.playbackRate < 0.98
                            ? ` · ${activeVideoTarget.playbackRate.toFixed(2)}x`
                            : ''}
                      </span>
                    ) : null}
                    {isInDissolve && (
                      <span className="shrink-0 font-mono text-[11px] text-[#D99B26]">· Dissolve</span>
                    )}
                  </button>

                  {/* Quick Scene Jump Selector Popover (v5.2.2: Portalized -> never clipped by 16:9 frame; works in Normal & Fullscreen) */}
                  {hudScenePickerOpen &&
                    hudPickerLayout &&
                    typeof document !== 'undefined' &&
                    createPortal(
                      <div
                        ref={hudScenePickerMenuRef}
                        data-testid="hud-scene-picker-menu"
                        role="listbox"
                        aria-label="Sahneye hızlı atla"
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        style={{
                          position: 'fixed',
                          left: hudPickerLayout.pos.left,
                          width: hudPickerLayout.pos.width,
                          maxHeight: hudPickerLayout.pos.maxHeight,
                          ...(hudPickerLayout.pos.placement === 'top' &&
                          hudPickerLayout.bottomAnchorPx !== null
                            ? { bottom: hudPickerLayout.bottomAnchorPx }
                            : { top: hudPickerLayout.pos.top }),
                        }}
                        className="fixed z-[110] flex flex-col overflow-hidden rounded-xl border border-white/[0.15] bg-[#0B0F17]/95 shadow-2xl backdrop-blur-md"
                      >
                        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-3 py-1.5 text-[10.5px] font-medium text-[#94A3B8]">
                          <span>Sahneye Atla</span>
                          <span className="font-mono tabular-nums text-[#CBD5E1]">
                            {scenes.length} sahne
                          </span>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto p-1">
                          {scenes.map((sc, idx) => {
                            const isCurrent = idx === activeIdx;
                            const scMediaType = resolveSceneMediaType(sc);
                            return (
                              <button
                                key={sc.id}
                                ref={isCurrent ? hudSceneActiveOptionRef : undefined}
                                type="button"
                                role="option"
                                aria-selected={isCurrent}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setHudScenePickerOpen(false);
                                  handleJumpToSceneIndex(idx);
                                }}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition-colors ${
                                  isCurrent
                                    ? 'bg-[#D99B26]/20 text-[#FDE68A] ring-1 ring-[#D99B26]/45'
                                    : 'text-[#E2E8F0] hover:bg-white/[0.08]'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <span className="w-8 shrink-0 font-mono text-[10.5px] font-semibold tabular-nums text-[#D99B26]">
                                    #{sc.orderNumber}
                                  </span>
                                  <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${SCENE_MEDIA_TYPE_META[scMediaType].dotClass}`}
                                    title={SCENE_MEDIA_TYPE_META[scMediaType].shortLabel}
                                  />
                                  <span className="truncate">
                                    {sc.cleanTitle || sc.filename || `Sahne ${sc.orderNumber}`}
                                  </span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#94A3B8]">
                                  {formatMMSS(sc.startSec)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>,
                      (document.fullscreenElement as HTMLElement | null) || document.body
                    )}
                </div>
              )}

              {/* Top-Right Quick Full Screen Button */}
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? 'Tam ekrandan çık (Esc)' : 'Tam ekran izle (Çift tıkla)'}
                className="absolute right-3 top-3 z-20 flex items-center gap-1.5 rounded bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] backdrop-blur-sm transition-colors hover:bg-black/80 hover:text-white"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Küçült</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span className="hidden sm:inline">Tam Ekran</span>
                  </>
                )}
              </button>

              {/* Lower-Left Documentary Chapter Title Overlay */}
              {activeChapterOverlay && activeChapterOverlay.opacity > 0.005 && (
                <div
                  className="pointer-events-none absolute bottom-5 left-5 max-w-[78%] sm:bottom-7 sm:left-7"
                  style={{ opacity: activeChapterOverlay.opacity }}
                >
                  <ChapterTitleVisual
                    style={chapterTitleStyle}
                    eyebrow={activeChapterOverlay.entry.eyebrow}
                    title={activeChapterOverlay.entry.title}
                    scaleFactor={isFullscreen ? 1.4 : 1.0}
                  />
                </div>
              )}

              {/* Live Single-Capsule Compact Kinetic Documentary Subtitles (yields to Selective .SRT on collision seconds) */}
              {liveLayers.subtitles && isKineticActive && activeKineticState && !hasActiveSelectiveSubtitleNow && (
                <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex justify-center sm:inset-x-10 sm:bottom-6">
                  <div
                    className={`inline-flex max-w-[92%] flex-wrap items-center justify-center rounded-xl border border-white/15 bg-black/70 shadow-[0_6px_22px_rgba(0,0,0,0.48)] backdrop-blur-md ${
                      isFullscreen ? 'gap-2 px-4 py-2' : 'gap-1.5 px-3 py-1.5'
                    }`}
                  >
                    {activeKineticState.group.words.map((w, idx) => {
                      const isActiveWord = idx === activeKineticState.activeWordIndex;
                      return (
                        <span
                          key={`${activeKineticState.group.id}_${idx}`}
                          className={`inline-block origin-center font-bold leading-snug tracking-tight transition-all duration-100 ease-out ${
                            isFullscreen
                              ? isActiveWord
                                ? 'scale-[1.03] rounded-md bg-[#F5B82E] px-2.5 py-0.5 text-[20px] md:text-[23px] text-[#111111] shadow-[0_0_14px_rgba(245,184,46,0.45)]'
                                : 'px-1.5 text-[20px] md:text-[23px] text-[#F2F4F7]'
                              : isActiveWord
                                ? 'scale-[1.03] rounded-md bg-[#F5B82E] px-2 py-0.5 text-[14px] md:text-[16px] text-[#111111] shadow-[0_0_12px_rgba(245,184,46,0.42)]'
                                : 'px-1 text-[14px] md:text-[16px] text-[#F2F4F7]'
                          }`}
                        >
                          {w.text}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Live Synchronized Selective / Custom .SRT Subtitles (coexists with Kinetic; takes priority on matching seconds) */}
              {hasActiveSelectiveSubtitleNow && (
                <div
                  className={`pointer-events-none absolute inset-x-4 z-20 sm:inset-x-10 ${subtitlePresentation.containerPositionClass}`}
                >
                  <p
                    className="max-w-[88%] whitespace-pre-line text-center"
                    style={subtitlePresentation.textStyle}
                  >
                    {activeSubtitleText}
                  </p>
                </div>
              )}

              {/* Non-subtitle Bottom Excerpt Hint */}
              {!burnSubtitles &&
                !isKineticActive &&
                !activeChapterOverlay &&
                !isFullscreen &&
                activeScene &&
                (activeImgUrl || activeVideoTarget) && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-4 pb-3 pt-8">
                    <p className="truncate text-xs text-[#CBD5E1]/90">
                      {activeScene.matchedExcerpt}
                    </p>
                  </div>
                )}
            </div>
          </div>

          {/* Transport & Scrub Bar */}
          <div className={`flex flex-col gap-2.5 ${isFullscreen ? 'shrink-0 pt-1' : 'mt-3.5'}`}>
            <div className="flex items-center gap-3">
              <span className="w-12 shrink-0 font-mono text-xs tabular-nums text-[#F1F5F9]">
                {formatMMSS(playheadSec)}
              </span>
              <input
                type="range"
                aria-label="Oynatma konumu"
                min={0}
                max={Math.max(1, totalAudioDuration)}
                step={0.1}
                value={Math.min(playheadSec, totalAudioDuration)}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="studio-slider flex-1"
              />
              <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-[#64748B]">
                {formatMMSS(totalAudioDuration)}
              </span>
            </div>

            {/* v5.1.1: Tek Sade Oynatma Satırı — ⏮ ▶ ⏭ · Ses · 1×/1.25×/1.5× (çift buton yok) */}
            <div
              data-testid="live-transport-bar"
              className="flex flex-wrap items-center justify-between gap-2.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleStepScene(-1)}
                  title="Önceki sahne"
                  className="rounded-md border border-white/[0.08] bg-[#0B0F17] p-2 text-[#CBD5E1] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={togglePlayPause}
                  className="flex items-center gap-2 rounded-md bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5 fill-current" />
                      <span>Duraklat</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Oynat</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleStepScene(1)}
                  title="Sonraki sahne"
                  className="rounded-md border border-white/[0.08] bg-[#0B0F17] p-2 text-[#CBD5E1] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </button>

                {/* Player Mute + Volume Slider (0% - 100%, persisted in localStorage) */}
                <div className="ml-1 flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1.5">
                  <button
                    type="button"
                    onClick={handleTogglePlayerMute}
                    aria-label={isPlayerMuted || playerVolume <= 0.001 ? 'Sesi aç' : 'Sessize al'}
                    title={isPlayerMuted || playerVolume <= 0.001 ? 'Sesi aç' : 'Sessize al'}
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#D99B26] active:scale-[0.98]"
                  >
                    {isPlayerMuted || playerVolume <= 0.001 ? (
                      <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                    ) : playerVolume < 0.5 ? (
                      <Volume1 className="h-3.5 w-3.5 text-[#D99B26]" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-[#D99B26]" />
                    )}
                  </button>
                  <input
                    type="range"
                    aria-label="Oynatıcı ses seviyesi"
                    min={0}
                    max={100}
                    step={1}
                    value={isPlayerMuted ? 0 : Math.round(playerVolume * 100)}
                    onChange={(e) => handleChangePlayerVolumePct(Number(e.target.value))}
                    className="studio-slider w-20 sm:w-24"
                  />
                  <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[#94A3B8]">
                    {isPlayerMuted ? '0%' : `${Math.round(playerVolume * 100)}%`}
                  </span>
                </div>
              </div>

              {/* Hız Seçicisi — oynatma satırının sağında düzenli hizalı */}
              <div
                data-testid="live-playback-rate"
                className="ml-auto inline-flex shrink-0 items-center overflow-hidden rounded-full border border-white/[0.1] bg-[#0B0F17]"
                role="group"
                aria-label="Oynatma hızı"
              >
                {LIVE_PLAYBACK_RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setLiveRate(r)}
                    className={`cursor-pointer px-2.5 py-1.5 font-mono text-[11px] tabular-nums transition-colors ${
                      liveRate === r
                        ? 'bg-[#D99B26]/20 font-semibold text-[#FDE68A]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {r}×
                  </button>
                ))}
              </div>
            </div>

            {/* v5.1.1: Tek Seçmeli Katman Çubuğu (Çift Kontrol YOK — Bölüm Başlığı & Altyazı Modu Birleşik) */}
            <div
              data-testid="live-layer-bar"
              className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5"
            >
              {LIVE_LAYER_CHIPS.map((chip) => {
                if (chip.key === 'subtitles') {
                  const hasAnySubSource =
                    kineticSourceSegments.length > 0 || activeSubtitleSegments.length > 0;
                  const subOn =
                    liveLayers.subtitles && (isKineticActive || burnSubtitles);
                  const compactSubModeLabel =
                    kineticSubtitleMode !== 'off' &&
                    burnSubtitles &&
                    activeSubtitleSegments.length > 0
                      ? `Kinetik + Seçme .SRT (${activeSubtitleSegments.length})`
                      : kineticSubtitleMode === 'highlights'
                        ? 'Sadece Kinetik (Vurgu)'
                        : kineticSubtitleMode === 'all'
                          ? 'Sadece Kinetik (Tümü)'
                          : burnSubtitles
                            ? `Sadece Seçme${activeSubtitleSegments.length > 0 ? ` (${activeSubtitleSegments.length})` : ''}`
                            : 'Kapalı';
                  return (
                    <div
                      key={chip.key}
                      ref={subtitleMenuRef}
                      className={`relative inline-flex items-center rounded-full border transition-colors ${
                        subOn
                          ? 'border-[#D99B26]/55 bg-[#D99B26]/12'
                          : 'border-white/[0.1] bg-[#0B0F17]'
                      } ${!hasAnySubSource ? 'opacity-55' : ''}`}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={subOn}
                        data-testid="live-layer-subtitles"
                        title={chip.hint}
                        onClick={() => handleToggleLiveLayer('subtitles')}
                        className={`inline-flex cursor-pointer items-center gap-2 whitespace-nowrap py-1.5 pl-3 text-xs font-medium transition-all active:scale-[0.98] ${
                          hasAnySubSource ? 'pr-2' : 'pr-3'
                        } ${subOn ? 'text-[#F1F5F9]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                            subOn
                              ? 'border-[#D99B26] bg-[#D99B26] text-[#0B0F17]'
                              : 'border-white/25 bg-transparent'
                          }`}
                        >
                          {subOn && <Check className="h-3 w-3" strokeWidth={3} />}
                        </span>
                        <span>
                          {chip.emoji} {chip.label}
                        </span>
                      </button>

                      {hasAnySubSource && (
                        <button
                          type="button"
                          data-testid="live-subtitle-mode-trigger"
                          onClick={() => setSubtitleMenuOpen((v) => !v)}
                          title="Altyazı modunu seçin (Kinetik + Seçme .SRT / Sadece Seçme / Sadece Kinetik)"
                          className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-r-full border-l py-1.5 pl-2 pr-2.5 text-[11px] font-medium transition-colors ${
                            subOn
                              ? 'border-[#D99B26]/35 text-[#FDE68A] hover:bg-[#D99B26]/15'
                              : 'border-white/[0.1] text-[#94A3B8] hover:bg-white/[0.05] hover:text-[#E2E8F0]'
                          }`}
                        >
                          <span>{compactSubModeLabel}</span>
                          <ChevronUp
                            className={`h-3 w-3 opacity-75 transition-transform ${
                              subtitleMenuOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      )}

                      {subtitleMenuOpen && (
                        <div className="absolute bottom-full left-0 z-40 mb-2 w-72 rounded-lg border border-white/[0.12] bg-[#0F1521]/95 p-1.5 shadow-2xl backdrop-blur-md sm:left-auto sm:right-0">
                          <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                            Altyazı Modu (Canlı + 1080p)
                          </p>

                          <button
                            type="button"
                            onClick={() => {
                              onChangeKineticSubtitleMode?.('off');
                              onToggleSubtitles(false);
                              setLiveLayerExplicit('subtitles', false);
                              setSubtitleMenuOpen(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                              kineticSubtitleMode === 'off' && !burnSubtitles
                                ? 'bg-white/[0.08] font-semibold text-[#F1F5F9]'
                                : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                            }`}
                          >
                            <span>Altyazı: Kapalı</span>
                            {kineticSubtitleMode === 'off' && !burnSubtitles && (
                              <Check className="h-3.5 w-3.5 text-[#D99B26]" />
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={kineticSourceSegments.length === 0}
                            onClick={() => {
                              const nextMode =
                                kineticSubtitleMode === 'highlights' ? 'off' : 'highlights';
                              onChangeKineticSubtitleMode?.(nextMode);
                              if (nextMode !== 'off') setLiveLayerExplicit('subtitles', true);
                              setSubtitleMenuOpen(false);
                            }}
                            className={`mt-0.5 flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors disabled:opacity-40 ${
                              kineticSubtitleMode === 'highlights'
                                ? 'bg-[#F5C451]/15 font-semibold text-[#FEF3C7]'
                                : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                            }`}
                          >
                            <div>
                              <div className="flex items-center gap-1.5">
                                <span>✨ Kinetik: Vurgu Anları</span>
                                <span className="rounded bg-[#F5C451]/20 px-1.5 py-0.2 text-[9px] font-bold uppercase text-[#F5C451]">
                                  Önerilen
                                </span>
                              </div>
                              <p className="mt-0.5 text-[10px] font-normal text-[#94A3B8]">
                                Alıntı, soru, tarih ve vurucu anlarda altın kelime vurgusu
                              </p>
                            </div>
                            {kineticSubtitleMode === 'highlights' && (
                              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5C451]" />
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={kineticSourceSegments.length === 0}
                            onClick={() => {
                              const nextMode = kineticSubtitleMode === 'all' ? 'off' : 'all';
                              onChangeKineticSubtitleMode?.(nextMode);
                              if (nextMode !== 'off') setLiveLayerExplicit('subtitles', true);
                              setSubtitleMenuOpen(false);
                            }}
                            className={`mt-0.5 flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors disabled:opacity-40 ${
                              kineticSubtitleMode === 'all'
                                ? 'bg-[#F5C451]/15 font-semibold text-[#FEF3C7]'
                                : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                            }`}
                          >
                            <div>
                              <div>🎬 Kinetik: Tüm Video</div>
                              <p className="mt-0.5 text-[10px] font-normal text-[#94A3B8]">
                                Belgesel boyunca 3–6 kelimelik akıcı kelime vurgusu
                              </p>
                            </div>
                            {kineticSubtitleMode === 'all' && (
                              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5C451]" />
                            )}
                          </button>

                          {activeSubtitleSegments.length > 0 && (
                            <>
                              <div className="my-1 border-t border-white/[0.07]" />
                              <button
                                type="button"
                                role="switch"
                                aria-checked={burnSubtitles}
                                onClick={() => {
                                  const nextBurn = !burnSubtitles;
                                  onToggleSubtitles(nextBurn);
                                  if (nextBurn) setLiveLayerExplicit('subtitles', true);
                                }}
                                className={`flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                                  burnSubtitles
                                    ? 'bg-[#D99B26]/15 font-semibold text-[#F1F5F9]'
                                    : 'text-[#CBD5E1] hover:bg-white/[0.05]'
                                }`}
                              >
                                <div>
                                  <div className="flex items-center gap-1.5">
                                    <span>
                                      📄 Seçme Altyazılar (.SRT){' '}
                                      {subtitleSourceLabel
                                        ? `(${subtitleSourceLabel})`
                                        : `(${activeSubtitleSegments.length})`}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[10px] font-normal text-[#94A3B8]">
                                    Kinetik ile çakışmasız birlikte çalışır (ayet/yazıt anında öncelikli)
                                  </p>
                                </div>
                                {burnSubtitles && (
                                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                }

                const isChapters = chip.key === 'chapters';
                const chaptersMissing = isChapters && chapterTitles.length === 0;
                const musicMissing = chip.key === 'music' && !liveAudio.bgmTrack;
                const on = isChapters
                  ? chapterTitles.length > 0
                    ? liveLayers.chapters && burnChapterTitles
                    : liveLayers.chapters
                  : liveLayers[chip.key];
                const chipTitle =
                  chip.key === 'music'
                    ? liveAudio.bgmTrack
                      ? `${chip.hint} — ${liveAudio.bgmTrack.filename}${liveAudio.bgmStatus === 'error' ? ' (dosya yüklenemedi)' : ''}`
                      : 'Bu projede aktif fon müziği yok — 03 Dışa Aktar → Fon Müziği alanına gitmek için tıklayın'
                    : isChapters
                      ? chapterTitles.length > 0
                        ? `Sol alt köşedeki ${chapterTitles.length} bölüm başlığını önizleme ve dışa aktarımda aç/kapat`
                        : 'Bu projede tanımlı bölüm başlığı yok'
                      : chip.hint;
                const chipLabel =
                  isChapters && chapterTitles.length > 0
                    ? `${chip.label} (${chapterTitles.length})`
                    : chip.label;

                return (
                  <button
                    key={chip.key}
                    type="button"
                    role="checkbox"
                    aria-checked={musicMissing ? false : on}
                    data-testid={`live-layer-${chip.key}`}
                    title={chipTitle}
                    onClick={() => {
                      if (musicMissing) {
                        notifyWarning(
                          'Fon müziği ekleyin',
                          '03 Dışa Aktar → Fon Müziği bölümünden .mp3 / .wav parçanızı ekleyip açabilirsiniz.'
                        );
                        onProceedToExport();
                        return;
                      }
                      handleToggleLiveLayer(chip.key);
                    }}
                    className={`inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-all active:scale-[0.97] ${
                      on
                        ? 'border-[#D99B26]/55 bg-[#D99B26]/12 text-[#F1F5F9]'
                        : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.22] hover:text-[#E2E8F0]'
                    } ${musicMissing || chaptersMissing ? 'opacity-55' : ''}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                        on ? 'border-[#D99B26] bg-[#D99B26] text-[#0B0F17]' : 'border-white/25 bg-transparent'
                      }`}
                    >
                      {on && <Check className="h-3 w-3" strokeWidth={3} />}
                    </span>
                    <span>
                      {chip.emoji} {chipLabel}
                    </span>
                  </button>
                );
              })}

              {/* v5.2.3: Diversified & Positionable YouTube Engagement Animations Trigger */}
              {onOpenYoutubeCtaModal && (
                <button
                  type="button"
                  data-testid="step2-youtube-cta-btn"
                  onClick={onOpenYoutubeCtaModal}
                  title="YouTube Etkileşim Animasyonlarını (6 şablon, dakika ve 9 bölge / özel koordinat) yönet"
                  className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-all active:scale-[0.97] ${
                    youtubeCtaPlacements.length > 0
                      ? 'border-amber-400/55 bg-amber-500/14 text-[#FDE68A] hover:bg-amber-500/22'
                      : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/45 hover:text-[#FDE68A]'
                  }`}
                >
                  <span aria-hidden="true">📺</span>
                  <span>YouTube Etkileşimleri ({youtubeCtaPlacements.length})</span>
                </button>
              )}
            </div>

            {activeScene && (
              <ActiveSceneEffectsDock
                scenes={scenes}
                activeScene={activeScene}
                activeIdx={activeIdx}
                atmosphereFxMode={atmosphereFxMode}
                autoSfxPreviewMap={autoSfxPreviewMap}
                matchedRealSfxBySceneIndex={matchedRealSfxBySceneIndex}
                sfxLibraryItems={sfxLibraryItems}
                isLoadingSfxLibrary={isLoadingSfxLibrary}
                userSfxDefaults={userSfxDefaults}
                onEnsureSfxLibraryLoaded={ensureSfxLibraryLoaded}
                onChangeSceneSfx={handleChangeSceneSfx}
                onBatchApplySameSfx={handleBatchApplySameSfx}
                onSaveUserSfxDefault={handleSaveUserSfxDefault}
                onChangeSceneAtmosphereFx={handleChangeSceneAtmosphereFx}
                onChangeSceneAtmosphereFxOverride={handleChangeSceneAtmosphereFxOverride}
                onChangeSceneMotionAtmosphere={handleChangeSceneMotionAtmosphere}
                onPreviewVfx={(sceneId, profile, previewProfiles) =>
                  setVisualPreviewState({
                    isOpen: true,
                    mode: 'vfx',
                    sceneId,
                    initialVfxProfile: profile,
                    initialVfxProfiles: previewProfiles,
                    focusActorLabel: null,
                  })
                }
                onPreviewAnimation={(sceneId, focusActorLabel) =>
                  setVisualPreviewState({
                    isOpen: true,
                    mode: 'animation',
                    sceneId,
                    focusActorLabel: focusActorLabel ?? null,
                  })
                }
                onCommitBatchScenes={handleCommitDockBatchScenes}
                onScrollToSceneCard={(sceneId) => scrollToTimelineSceneCard(sceneId)}
                onStepScene={(dir) => handleStepScene(dir === 'prev' ? -1 : 1)}
                canUndoEffects={effectsUndoStackRef.current.length > 0}
                lastUndoMessageTr={effectsUndoStackRef.current[effectsUndoStackRef.current.length - 1]?.labelTr ?? null}
                onUndoLastEffectsAction={handleUndoLastEffectsAction}
              />
            )}

            {effectsDockToast && (
              <div
                data-testid="dock-effects-toast"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-3 py-1.5 text-[11px] text-emerald-100"
              >
                <span>✓ {effectsDockToast.messageTr}</span>
                {effectsDockToast.canUndo && (
                  <button
                    type="button"
                    onClick={handleUndoLastEffectsAction}
                    className="cursor-pointer rounded border border-emerald-300/45 bg-emerald-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-50 transition-colors hover:bg-emerald-500/35"
                  >
                    ↩️ Geri Al (Ctrl+Z)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* HYBRID SCENE TIMELINE LIST */}
      <section className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#131924]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-sm font-medium text-[#F1F5F9]">
                Hibrit Sahne Zaman Çizelgesi
              </h2>
              {alignmentModelUsed && (
                <span className="font-mono text-[11px] text-[#64748B]">
                  · Kaynak:{' '}
                  <span className="text-[#CBD5E1]">{alignmentModelUsed}</span>
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[#64748B]">
              Her sahnenin görsel tipini, kamera hareketini veya doğal video/resim adaylarını doğrudan düzenleyebilirsiniz.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="scene-sfx-filter-btn"
              aria-pressed={onlySfxScenes}
              onClick={() => setOnlySfxScenes((prev) => !prev)}
              title="Otomatik, özel veya susturulmuş SFX içeren sahneleri tek tıkla süz"
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                onlySfxScenes
                  ? 'border-[#D99B26]/60 bg-[#D99B26]/18 text-[#FDE68A]'
                  : 'border-white/[0.09] bg-[#0B0F17] text-[#CBD5E1] hover:border-sky-400/45 hover:text-sky-200'
              }`}
            >
              <span>🔊 SFX&apos;li</span>
              <span className="font-mono text-[10px] opacity-80">({sfxRelatedScenesCount})</span>
            </button>
          </div>
        </div>

        {/* Optional Re-alignment Status / Error Strip */}
        {(realignRetryNotice || realignError) && (
          <div className="border-b border-white/[0.06] bg-[#0B0F17]/80 px-5 py-2.5 text-xs">
            {realignRetryNotice && (
              <p className="font-mono tabular-nums text-[#D99B26]">
                {realignRetryNotice.reason} — {realignRetryNotice.secondsLeft} saniye sonra yeniden denenecek...
              </p>
            )}
            {realignError && (
              <div className="flex items-start gap-2 text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{realignError}</span>
              </div>
            )}
          </div>
        )}

        <div className="divide-y divide-white/[0.06]">
          {onlySfxScenes && displayedSceneEntries.length === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-6 text-xs text-[#94A3B8]">
              <span>Şu anda otomatik, özel veya susturulmuş SFX içeren sahne bulunmuyor.</span>
              <button
                type="button"
                onClick={() => setOnlySfxScenes(false)}
                className="rounded border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] hover:border-[#D99B26]/50"
              >
                Tüm Sahneleri Göster
              </button>
            </div>
          )}
          {displayedSceneEntries.map(({ scene, idx }) => {
            const isLast = idx === scenes.length - 1;
            const isActive = idx === activeIdx;
            const mediaType = resolveSceneMediaType(scene);
            const typeMeta = SCENE_MEDIA_TYPE_META[mediaType];
            const isStatic = isStaticSceneMediaType(mediaType);
            const cameraMotion = resolveSceneCameraMotion(scene);
            const isStockScene = mediaType === 'stock_video' || mediaType === 'stock_image';
            const canOpenMediaPicker =
              isStockScene || mediaType === 'ai_image' || mediaType === 'ai_video';
            const isMotionScene = mediaType === 'motion_graphic';
            const isPickerOpen = openStockPickerSceneId === scene.id;
            const isMotionEditorOpen = openMotionEditorSceneId === scene.id;

            const thumbImgUrl = resolveSceneImageUrl(
              scene,
              projectSlug,
              imageUrlByFilename,
              imageUrlByOrderNumber,
              mediaCacheBust
            );
            const videoTarget = resolveSceneVideoTarget(scene, 0, projectSlug, mediaCacheBust);

            const draftVal =
              editingDraft[scene.id] !== undefined
                ? editingDraft[scene.id]
                : String(Math.round(scene.durationSec * 10) / 10);

            return (
              <div
                key={scene.id}
                id={`timeline-scene-card-${scene.id}`}
                data-scene-id={scene.id}
                onClick={() => seekTo(scene.startSec)}
                className={`group px-4 py-3.5 transition-all duration-300 sm:px-5 ${
                  highlightedSceneId === scene.id
                    ? 'bg-[#D99B26]/15 ring-2 ring-inset ring-[#D99B26]/80 shadow-[0_0_0_1px_rgba(217,155,38,0.45)]'
                    : isActive
                      ? 'bg-[#1A2230]/80'
                      : 'hover:bg-white/[0.02]'
                }`}
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
                  {/* Left: Play Jump + Thumbnail + Title/Badge/Meta */}
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        seekTo(scene.startSec, true);
                        scrollToPreviewPlayer();
                      }}
                      title="Bu sahneden oynat ve önizlemeye çık"
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        isActive
                          ? 'border-[#D99B26]/50 bg-[#D99B26]/15 text-[#D99B26]'
                          : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-[#D99B26]/40 hover:text-[#D99B26]'
                      }`}
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                    </button>

                    {/* Media Thumbnail (v5.2.4: Desktop enlarged 16:9 scene preview) */}
                    {thumbImgUrl ? (
                      <div className="relative h-[108px] w-48 shrink-0 overflow-hidden rounded-lg border border-white/[0.14] bg-black shadow-sm transition-all duration-200 group-hover:border-[#D99B26]/55 lg:h-[126px] lg:w-56">
                        <img
                          src={thumbImgUrl}
                          alt={scene.cleanTitle}
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                        />
                      </div>
                    ) : videoTarget ? (
                      <div className="relative h-[108px] w-48 shrink-0 overflow-hidden rounded-lg border border-emerald-500/45 bg-black shadow-sm transition-all duration-200 group-hover:border-emerald-400/75 lg:h-[126px] lg:w-56">
                        <video
                          src={videoTarget.url}
                          muted={true}
                          preload="metadata"
                          onLoadedMetadata={handleForceMuteVideoEvent}
                          onPlay={handleForceMuteVideoEvent}
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                        />
                        <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                          {videoTarget.clipCount > 1 ? `${videoTarget.clipCount}x` : 'MP4'}
                        </span>
                      </div>
                    ) : (
                      <div className="flex h-[108px] w-48 shrink-0 flex-col items-center justify-center rounded-lg border border-white/[0.12] bg-[#0B0F17] font-mono text-xs text-[#64748B] transition-colors group-hover:border-white/[0.22] lg:h-[126px] lg:w-56">
                        <span className="font-semibold text-[#94A3B8]">#{scene.orderNumber}</span>
                        <span className="mt-0.5 text-[10px] opacity-75">Bekliyor</span>
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-xs font-semibold tabular-nums text-[#D99B26]">
                          #{scene.orderNumber}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${typeMeta.badgeClass}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${typeMeta.dotClass}`} />
                          {typeMeta.label}
                        </span>
                        <span
                          className="truncate text-sm font-medium text-[#F1F5F9]"
                          title={scene.cleanTitle || scene.filename}
                        >
                          {scene.cleanTitle || scene.filename}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                          {formatMMSS(scene.startSec)} — {formatMMSS(scene.endSec)}
                        </span>
                        {sceneSaveStatus[scene.id]?.state === 'saving' && (
                          <span className="inline-flex items-center gap-1 rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                            Kaydediliyor...
                          </span>
                        )}
                        {sceneSaveStatus[scene.id]?.state === 'saved' && (
                          <span
                            data-testid={`scene-saved-badge-${scene.id}`}
                            className="inline-flex items-center gap-1 rounded border border-emerald-400/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300"
                          >
                            ✓ Kaydedildi
                          </span>
                        )}
                        {sceneSaveStatus[scene.id]?.state === 'error' && (
                          <span
                            title={sceneSaveStatus[scene.id]?.message || 'Diske kaydedilemedi'}
                            className="inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200"
                          >
                            ! Kayıt Hatası
                          </span>
                        )}
                      </div>

                      <p
                        className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#CBD5E1]/90"
                        title={
                          typeof scene.startSegIdx === 'number'
                            ? `SEG #${scene.startSegIdx}${typeof scene.endSegIdx === 'number' ? `–#${scene.endSegIdx}` : ''}: ${scene.transcriptSnippet || scene.matchedExcerpt}`
                            : scene.transcriptSnippet || scene.matchedExcerpt
                        }
                      >
                        <span className="mr-1 text-[11px] not-italic">🎙️</span>
                        &ldquo;{scene.transcriptSnippet || scene.matchedExcerpt}&rdquo;
                      </p>

                      {/* Media status & sub-clips summary */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] tabular-nums text-[#64748B]">
                        {isStatic ? (
                          <span>
                            {CAMERA_MOTION_LABEL_MAP[cameraMotion]} ({Math.round(scene.durationSec)} sn)
                          </span>
                        ) : (
                          <span>{Math.round(scene.durationSec)} sn</span>
                        )}

                        {scene.filename && scene.filename.startsWith('media/') && (
                          <span className="text-emerald-300/90">· {scene.filename}</span>
                        )}

                        <div
                          className="inline-flex flex-wrap items-center gap-1.5"
                          data-testid={`scene-fx-badges-${scene.id}`}
                        >
                          {(() => {
                            const sceneAutoMatch =
                              autoSfxPreviewMap[scene.id] ||
                              autoSfxPreviewMap[`order:${scene.orderNumber}`] ||
                              null;
                            const sceneMatchedRealSfx = matchedRealSfxBySceneIndex.get(idx) ?? null;
                            const effSfxPath =
                              resolveEffectiveSceneSfxPath(scene, sceneAutoMatch) ||
                              sceneMatchedRealSfx?.relPath ||
                              null;
                            const matchingCount = effSfxPath
                              ? countScenesSharingSfx(
                                  scenes,
                                  autoSfxPreviewMap,
                                  effSfxPath,
                                  matchedRealSfxBySceneIndex
                                )
                              : 0;
                            const savedDefaultDb = effSfxPath
                              ? (resolveUserDefaultDbForSfxFile(userSfxDefaults, effSfxPath) ?? null)
                              : null;
                            return (
                              <SceneSfxPopover
                                scene={scene}
                                autoMatch={sceneAutoMatch}
                                matchedRealSfx={sceneMatchedRealSfx}
                                libraryItems={sfxLibraryItems}
                                isLoadingLibrary={isLoadingSfxLibrary}
                                onEnsureLibraryLoaded={ensureSfxLibraryLoaded}
                                matchingSceneCount={matchingCount}
                                getMatchingSceneCount={(sfxPath) =>
                                  countScenesSharingSfx(
                                    scenes,
                                    autoSfxPreviewMap,
                                    sfxPath,
                                    matchedRealSfxBySceneIndex
                                  )
                                }
                                savedUserDefaultDb={savedDefaultDb}
                                userSfxDefaults={userSfxDefaults}
                                onBatchApplySameSfx={handleBatchApplySameSfx}
                                onSaveUserSfxDefault={handleSaveUserSfxDefault}
                                onChangeSceneSfx={(patch) => handleChangeSceneSfx(idx, scene, patch)}
                              />
                            );
                          })()}

                          {/* v5.0.9 + v5.1.4: Per-scene WYSIWYG Multi-VFX (Atmosfer VFX) Control + 16:9 Live Preview */}
                          <SceneVisualFxPopover
                            scene={scene}
                            atmosphereFxMode={atmosphereFxMode}
                            onChangeAtmosphereFx={(patch) =>
                              handleChangeSceneAtmosphereFx(idx, scene, patch)
                            }
                            onChangeAtmosphereFxOverride={(nextOverride) =>
                              handleChangeSceneAtmosphereFxOverride(idx, scene, nextOverride)
                            }
                            onChangeMotionAtmosphere={(nextAtmo) =>
                              handleChangeSceneMotionAtmosphere(idx, scene, nextAtmo)
                            }
                            onPreviewVfx={(profile, previewProfiles) =>
                              setVisualPreviewState({
                                isOpen: true,
                                mode: 'vfx',
                                sceneId: scene.id,
                                initialVfxProfile: profile,
                                initialVfxProfiles: previewProfiles,
                                focusActorLabel: null,
                              })
                            }
                            onPreviewAnimation={
                              isMotionScene
                                ? () =>
                                    setVisualPreviewState({
                                      isOpen: true,
                                      mode: 'animation',
                                      sceneId: scene.id,
                                      focusActorLabel: null,
                                    })
                                : undefined
                            }
                          />
                        </div>

                        {/* v5.0.9: Inline Living Photo Active Actors Summary */}
                        {isMotionScene &&
                          scene.motionSpec?.template === 'living_photo' &&
                          Array.isArray((scene.motionSpec?.data as Record<string, unknown> | undefined)?.actors) &&
                          ((scene.motionSpec?.data as Record<string, unknown>).actors as Array<{ type?: string; mode?: string }>).length > 0 && (
                            <span
                              title="Aktif Sinematik Aktör Katmanları — düzenlemek veya önizlemek için tıklayın"
                              onClick={(e) => {
                                e.stopPropagation();
                                setVisualPreviewState({
                                  isOpen: true,
                                  mode: 'animation',
                                  sceneId: scene.id,
                                  focusActorLabel: 'Sinematik Aktörler',
                                });
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20"
                            >
                              <span>🎬</span>
                              <span>
                                {(
                                  (scene.motionSpec.data as Record<string, unknown>).actors as Array<{
                                    type?: string;
                                    mode?: string;
                                  }>
                                )
                                  .map((a) =>
                                    a.type === 'bird_flock'
                                      ? 'Kuş'
                                      : a.type === 'walking_caravan'
                                        ? 'Kervan'
                                        : a.type === 'sailing_ship'
                                          ? 'Gemi'
                                          : a.type === 'torch_fire'
                                            ? 'Ateş'
                                            : a.type === 'running_animals'
                                              ? 'Hayvan'
                                              : a.type === 'monument_rise'
                                                ? 'Yapı'
                                                : a.type === 'aircraft_route'
                                                  ? 'Uçak'
                                                  : a.type === 'atmosphere'
                                                    ? `Atmosfer(${a.mode || 'god_rays'})`
                                                    : a.type || 'Aktör'
                                  )
                                  .slice(0, 3)
                                  .join(' · ')}
                              </span>
                            </span>
                          )}

                        {scene.videoClips && scene.videoClips.length > 0 && (
                          <div
                            className="flex flex-wrap items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {scene.videoClips.map((cl, clIdx) => (
                              <span
                                key={`${cl.path}_${clIdx}`}
                                className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-950/30 px-1.5 py-0.5 text-[10px] text-emerald-200"
                              >
                                <Film className="h-2.5 w-2.5" />
                                <span>
                                  Klip {clIdx + 1}: {cl.path.split('/').pop()}
                                  {cl.durationSec ? ` (${Math.round(cl.durationSec)}s)` : ''}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSubClip(idx, scene, clIdx)}
                                  title="Alt-klibi kaldır"
                                  className="inline-flex cursor-pointer items-center justify-center rounded border border-emerald-400/25 bg-emerald-500/10 p-0.5 text-emerald-300/80 transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                                >
                                  <Trash2 className="h-2.5 w-2.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Media Type Select + Camera Motion / Stock Picker + Duration Editor */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-2.5 lg:justify-end lg:border-t-0 lg:pt-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* 5-Type Media Selector */}
                    <select
                      aria-label={`Sahne #${scene.orderNumber} medya tipi`}
                      value={mediaType}
                      onChange={(e) => {
                        const nextMt = e.target.value as SceneMediaType;
                        onChangeSceneMediaType(idx, nextMt);
                        if (
                          openStockPickerSceneId === scene.id &&
                          nextMt !== 'stock_video' &&
                          nextMt !== 'stock_image' &&
                          nextMt !== 'ai_image' &&
                          nextMt !== 'ai_video'
                        ) {
                          setOpenStockPickerSceneId(null);
                        }
                        if (openMotionEditorSceneId === scene.id && nextMt !== 'motion_graphic') {
                          setOpenMotionEditorSceneId(null);
                        }
                      }}
                      className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2 py-1.5 text-xs text-[#E2E8F0] focus:border-[#D99B26]/60 focus:outline-none"
                    >
                      {ALL_SCENE_MEDIA_TYPES.map((mt) => (
                        <option key={mt} value={mt}>
                          {SCENE_MEDIA_TYPE_META[mt].label}
                        </option>
                      ))}
                    </select>

                    {/* 7 Camera Motion Selector (for static scenes) */}
                    {isStatic && (
                      <select
                        aria-label={`Sahne #${scene.orderNumber} kamera hareketi`}
                        value={cameraMotion}
                        onChange={(e) =>
                          onChangeSceneCameraMotion(idx, e.target.value as CameraMotionType)
                        }
                        className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2 py-1.5 text-xs text-[#E2E8F0] focus:border-[#D99B26]/60 focus:outline-none"
                      >
                        {ALL_CAMERA_MOTIONS.map((cm) => (
                          <option key={cm.value} value={cm.value}>
                            {cm.shortLabel}
                          </option>
                        ))}
                      </select>
                    )}

                    {/* v4.9.6: Per-Scene Duygu Işığı (lightingMood) — compact single-line selector for non-motion scenes */}
                    {!isMotionScene && (
                      <select
                        aria-label={`Sahne #${scene.orderNumber} duygu ışığı`}
                        title={
                          SCENE_LIGHTING_MOODS[scene.lightingMood || 'auto']?.hintTr ||
                          'Sahne duygu ışığı'
                        }
                        value={scene.lightingMood || 'auto'}
                        onChange={(e) =>
                          onUpdateScene(idx, {
                            lightingMood: e.target.value as SceneLightingMood,
                          })
                        }
                        className={`rounded-md border px-2 py-1.5 text-xs focus:border-[#D99B26]/60 focus:outline-none ${
                          scene.lightingMood && scene.lightingMood !== 'auto' && scene.lightingMood !== 'none'
                            ? 'border-[#D99B26]/45 bg-[#D99B26]/10 text-[#FDE68A]'
                            : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1]'
                        }`}
                      >
                        {SCENE_LIGHTING_MOOD_IDS.map((lm) => (
                          <option key={lm} value={lm}>
                            {SCENE_LIGHTING_MOODS[lm].shortLabelTr}
                          </option>
                        ))}
                      </select>
                    )}

                    {/* Stock, AI Image & AI Video Candidate Picker / Local Upload Drawer Toggle */}
                    {canOpenMediaPicker && (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenStockPickerSceneId((prev) =>
                            prev === scene.id ? null : scene.id
                          )
                        }
                        title={
                          mediaType === 'ai_video'
                            ? 'YZ videosunu arşivden, stoktan veya bilgisayardan değiştir'
                            : mediaType === 'ai_image'
                              ? 'YZ görselini arşivden veya bilgisayardan değiştir'
                              : 'Stok / arşiv adaylarını gör veya bilgisayardan değiştir'
                        }
                        className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          isPickerOpen
                            ? 'border-[#D99B26]/70 bg-[#D99B26]/20 text-[#FDE68A]'
                            : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#F1F5F9]'
                        }`}
                      >
                        <Search className="h-3.5 w-3.5 text-[#D99B26]" />
                        <span>Adayları Gör / Değiştir</span>
                      </button>
                    )}

                    {/* Motion Graphic Quick Backdrop Badge + Editor & Render Drawer Toggle */}
                    {isMotionScene && (() => {
                      const backdropImg = getMotionBackdropImagePath(scene.motionSpec);
                      const queuedAi = scene.motionSpec?.data?.needsAiBackdrop === true && !backdropImg;
                      return (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const prevSpec = scene.motionSpec || { template: 'parallax_stage', data: {} };
                              const prevData = (prevSpec.data || {}) as Record<string, unknown>;
                              onUpdateScene(idx, {
                                motionSpec: {
                                  ...prevSpec,
                                  data: {
                                    ...prevData,
                                    needsAiBackdrop: !queuedAi,
                                  },
                                },
                              });
                            }}
                            title={
                              backdropImg
                                ? `Animasyon görseli hazır (${backdropImg}). AI Studio kuyruğunu değiştirmek için tıklayın.`
                                : queuedAi
                                  ? 'AI Studio (Nano Banana 2.1) arka plan kuyruğunda — çıkarmak için tıklayın'
                                  : 'Bu animasyon sahnesinin arka plan görselini AI Studio kuyruğuna ekle'
                            }
                            className={`flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                              backdropImg
                                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                                : queuedAi
                                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                                  : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-amber-400/40 hover:text-[#FDE68A]'
                            }`}
                          >
                            <span>
                              {backdropImg
                                ? '🖼️ Görsel Hazır'
                                : queuedAi
                                  ? '✨ AI Arka Plan Kuyrukta'
                                  : '🖼️ Animasyon Görseli'}
                            </span>
                          </button>

                          {scene.staleMotionBackdrop === true && (
                            <span
                              title="Bu animasyonun arka plan görseli MP4'ten daha yeni; Otopilot yalnızca bayat animasyonları otomatik tazeler."
                              className="inline-flex items-center gap-1 rounded-md border border-amber-400/45 bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-200"
                            >
                              <span>🔄 Arka plan yenilendi — animasyon tazelenecek</span>
                            </span>
                          )}

                          <button
                            type="button"
                            data-testid={`scene-motion-preview-btn-${scene.id}`}
                            onClick={() =>
                              setVisualPreviewState({
                                isOpen: true,
                                mode: 'animation',
                                sceneId: scene.id,
                                focusActorLabel: null,
                              })
                            }
                            title="Bu animasyonu 16:9 canlı önizleme penceresinde izle"
                            className="flex cursor-pointer items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-500/12 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition-all hover:border-emerald-400/70 hover:bg-emerald-500/22 hover:text-white active:scale-[0.98]"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            <span>Önizle</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setOpenStockPickerSceneId(null);
                              setOpenMotionEditorSceneId((prev) =>
                                prev === scene.id ? null : scene.id
                              );
                            }}
                            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                              isMotionEditorOpen
                                ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                                : 'border-violet-400/30 bg-[#0B0F17] text-violet-200 hover:border-violet-400/60 hover:text-white'
                            }`}
                          >
                            {renderingMotionSceneId === scene.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300" />
                            ) : (
                              <Wand2 className="h-3.5 w-3.5 text-violet-400" />
                            )}
                            <span>Animasyonu Düzenle / Render Et</span>
                          </button>
                        </div>
                      );
                    })()}

                    {/* Editable Duration Control (Adjacent-Only) */}
                    {isLast ? (
                      <div
                        title="Son sahnenin bitişi orijinal ses dosyasının sonuna kilitlidir."
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.06] bg-[#0B0F17]/70 px-3 py-1.5 font-mono text-xs tabular-nums text-[#64748B]"
                      >
                        <Lock className="h-3 w-3 shrink-0" />
                        <span>{scene.durationSec.toFixed(1)} sn</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onAdjustSceneDuration(idx, scene.durationSec - 5)}
                          className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#94A3B8] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                        >
                          -5s
                        </button>
                        <button
                          type="button"
                          onClick={() => onAdjustSceneDuration(idx, scene.durationSec - 1)}
                          className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#94A3B8] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                        >
                          -1s
                        </button>

                        <div className="relative flex items-center">
                          <input
                            type="number"
                            aria-label={`${scene.filename} süresi (saniye)`}
                            min={2}
                            step={0.5}
                            value={draftVal}
                            onChange={(e) =>
                              setEditingDraft((prev) => ({ ...prev, [scene.id]: e.target.value }))
                            }
                            onBlur={() => commitDurationDraft(idx, scene.id, scene.durationSec)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                (e.currentTarget as HTMLInputElement).blur();
                              }
                            }}
                            className="w-20 min-w-[4.75rem] rounded border border-white/[0.12] bg-[#0B0F17] py-1.5 pl-2 pr-6 text-right font-mono text-xs tabular-nums text-[#F1F5F9] [appearance:textfield] focus:border-[#D99B26]/60 focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                          />
                          <span className="pointer-events-none absolute right-2 font-mono text-[10px] text-[#64748B]">
                            sn
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onAdjustSceneDuration(idx, scene.durationSec + 1)}
                          className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#94A3B8] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                        >
                          +1s
                        </button>
                        <button
                          type="button"
                          onClick={() => onAdjustSceneDuration(idx, scene.durationSec + 5)}
                          className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#94A3B8] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                        >
                          +5s
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Expandable Stock / AI Image / AI Video Media Picker & Local Upload Drawer */}
                {canOpenMediaPicker && isPickerOpen && (
                  <StockMediaPickerDrawer
                    scene={scene}
                    mediaKind={
                      mediaType === 'stock_video' || mediaType === 'ai_video' ? 'video' : 'image'
                    }
                    projectSlug={projectSlug}
                    studioFlow={studioFlow}
                    initialQueryOverride={stockPickerQueryOverride[scene.id]}
                    projectUsedMediaKeys={scenes
                      .filter((other) => other.id !== scene.id)
                      .flatMap((other) => {
                        const keys: string[] = [];
                        for (const cu of other.candidatesUsed || []) {
                          if (cu.id) keys.push(cu.id);
                          if (cu.filename) keys.push(cu.filename);
                          if (cu.downloadUrl) keys.push(cu.downloadUrl);
                        }
                        for (const cl of other.videoClips || []) {
                          if (cl.sourceId) keys.push(cl.sourceId);
                          if (cl.sourceFile) keys.push(cl.sourceFile);
                          if (cl.downloadUrl) keys.push(cl.downloadUrl);
                        }
                        return keys;
                      })}
                    onEnsureProjectSlug={() => onEnsureProjectSlug()}
                    onSelectDownloaded={(downloaded, candidate, mode) =>
                      handleStockCandidateSelected(idx, scene, downloaded, candidate, mode)
                    }
                    onClose={() => setOpenStockPickerSceneId(null)}
                  />
                )}

                {/* Expandable Motion Graphic Editor & Render Drawer */}
                {isMotionScene && isMotionEditorOpen && (
                  <MotionEditorDrawer
                    scene={scene}
                    projectSlug={projectSlug}
                    studioFlow={studioFlow}
                    settings={editorSettings}
                    isRendering={isRenderingAllMotion || renderingMotionSceneId === scene.id}
                    onEnsureProjectSlug={() => onEnsureProjectSlug()}
                    onSaveSpec={(nextSpec) => onUpdateScene(idx, { motionSpec: nextSpec })}
                    onBackdropAutoSave={(nextSpec, changedPath) =>
                      void handleMotionBackdropAutoSave(idx, scene, nextSpec, changedPath)
                    }
                    onRenderScene={(nextSpec) =>
                      handleRenderSingleMotionScene(idx, scene, nextSpec)
                    }
                    onOpenAnimationPreview={(focusActorLabel) =>
                      setVisualPreviewState({
                        isOpen: true,
                        mode: 'animation',
                        sceneId: scene.id,
                        focusActorLabel: focusActorLabel || null,
                      })
                    }
                    onClose={() => setOpenMotionEditorSceneId(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 🎨 Görsel & Metin Rötuşları Modalı (2 Sekme: YZ Görselleri + custom_html Animasyon Metinleri) */}
      <VisualTextRetouchModal
        open={retouchModalOpen}
        initialTab={retouchInitialTab}
        projectSlug={projectSlug}
        scenes={scenes}
        imageUrlByFilename={imageUrlByFilename}
        imageUrlByOrderNumber={imageUrlByOrderNumber}
        mediaCacheBust={mediaCacheBust}
        readyNaturalScenesCount={readyNaturalScenesCount}
        isRunningVisionAudit={isRunningVisionAudit}
        visionAuditReport={visionAuditReport}
        onClose={() => setRetouchModalOpen(false)}
        onOpenVisionAudit={() => setVisionAuditOpen(true)}
        onRunVisionAudit={() => void handleRunVisionAuditNatural()}
        onJumpToScene={(scene) =>
          jumpToTimelineScene({ sceneId: scene.id, orderNumber: scene.orderNumber })
        }
        onEditMotionSceneText={(scene) => {
          setOpenStockPickerSceneId(null);
          setOpenMotionEditorSceneId(scene.id);
          jumpToTimelineScene({ sceneId: scene.id, orderNumber: scene.orderNumber });
        }}
        onSaveMotionSpec={(targetScene, nextSpec) => {
          const targetIdx = scenes.findIndex((s) => s.id === targetScene.id);
          if (targetIdx >= 0) {
            onUpdateScene(targetIdx, { motionSpec: nextSpec });
          }
        }}
        onOpenAiBotTools={() => {
          setAdvancedToolsTab('aibot');
          setAdvancedToolsOpen(true);
        }}
        onReattachLocalImages={() => reattachImagesInputRef.current?.click()}
      />

      {/* 🕵️ YZ Adli Son Kontrol Denetimi Modalı (v4.2-D) */}
      <QualityAuditModal
        open={forensicAuditOpen}
        projectSlug={projectSlug}
        scenes={scenes}
        editorSettings={editorSettings}
        onClose={() => setForensicAuditOpen(false)}
        onJumpToScene={(sceneIndex, orderNumber) => {
          const target = scenes[sceneIndex];
          jumpToTimelineScene({
            sceneId: target?.id,
            orderNumber: orderNumber ?? target?.orderNumber ?? sceneIndex + 1,
          });
        }}
        onReportChange={setForensicAuditReport}
        onSceneUpdated={(sceneIndex, updatedScene) => {
          const nextPatch: Partial<TimelineScene> = {};
          if (typeof updatedScene.filename === 'string') nextPatch.filename = updatedScene.filename;
          if (typeof updatedScene.mediaType === 'string') {
            nextPatch.mediaType = updatedScene.mediaType as TimelineScene['mediaType'];
          }
          if (typeof updatedScene.status === 'string') {
            nextPatch.status = updatedScene.status as TimelineScene['status'];
          }
          if (Array.isArray(updatedScene.candidatesUsed)) {
            nextPatch.candidatesUsed = updatedScene.candidatesUsed as TimelineScene['candidatesUsed'];
          }
          if (Array.isArray(updatedScene.videoClips)) {
            nextPatch.videoClips = updatedScene.videoClips as TimelineScene['videoClips'];
          } else if (updatedScene.videoClips === undefined && updatedScene.mediaType !== 'stock_video') {
            nextPatch.videoClips = undefined;
          }
          if (updatedScene.motionSpec && typeof updatedScene.motionSpec === 'object') {
            nextPatch.motionSpec = updatedScene.motionSpec as TimelineScene['motionSpec'];
          }
          onUpdateScene(sceneIndex, nextPatch);
        }}
        onChapterCutAligned={({ chapterTitles: nextChapters, updatedScenes }) => {
          if (Array.isArray(nextChapters) && nextChapters.length > 0) {
            onChangeChapterTitles?.(nextChapters);
          }
          if (Array.isArray(updatedScenes) && updatedScenes.length > 0) {
            const byId = new Map<string, Record<string, unknown>>();
            const byOrder = new Map<number, Record<string, unknown>>();
            for (const u of updatedScenes) {
              if (typeof u.id === 'string' && u.id) byId.set(u.id, u);
              if (typeof u.orderNumber === 'number') byOrder.set(u.orderNumber, u);
            }
            onBatchUpdateScenes((prev) =>
              prev.map((sc) => {
                const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
                if (!match) return sc;
                const nextStart =
                  typeof match.startSec === 'number' ? match.startSec : sc.startSec;
                const nextEnd = typeof match.endSec === 'number' ? match.endSec : sc.endSec;
                const nextDur =
                  typeof match.durationSec === 'number'
                    ? match.durationSec
                    : Math.max(0.5, Number((nextEnd - nextStart).toFixed(2)));
                return {
                  ...sc,
                  startSec: nextStart,
                  endSec: nextEnd,
                  durationSec: nextDur,
                };
              })
            );
          }
        }}
      />

      {/* 🧰 Gelişmiş Araçlar Modalı (Kategorili Teknik Araçlar) */}
      {advancedToolsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Gelişmiş Araçlar"
          onClick={() => setAdvancedToolsOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#D99B26]/35 bg-[#D99B26]/10 text-[#D99B26]">
                  <Wrench className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="truncate font-display text-base font-semibold text-[#F1F5F9]">
                    🧰 Gelişmiş Araçlar
                  </h2>
                  <p className="truncate text-xs text-[#94A3B8]">
                    Stok indirme, YZ bot otopilotu, animasyon render, SFX, zaman kaydırma ve kamera hızı.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAdvancedToolsOpen(false)}
                aria-label="Gelişmiş Araçları kapat"
                className="shrink-0 rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Category Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] bg-[#0B0F17]/75 px-5 py-2.5">
              {(
                [
                  { id: 'all', label: 'Tümü' },
                  { id: 'media', label: '📦 Medya & Stok' },
                  { id: 'aibot', label: '🤖 YZ Görsel Botu' },
                  { id: 'motion_sfx', label: '🎬 Animasyon & SFX' },
                  { id: 'timing_audio', label: '⏱️ Zamanlama & Ses' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAdvancedToolsTab(tab.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    advancedToolsTab === tab.id
                      ? 'border-[#D99B26]/50 bg-[#D99B26]/15 text-[#FDE68A]'
                      : 'border-white/[0.07] bg-[#131924] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Modal Body */}
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {/* GROUP 1: 📦 Medya & Stok */}
              {(advancedToolsTab === 'all' || advancedToolsTab === 'media') && (
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#131924] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-200">
                        📦 Medya &amp; Stok
                      </h3>
                      <p className="text-[11px] text-[#94A3B8]">
                        Kendi Arşivim → Pexels → Pixabay → Wikimedia otomatik medya doldurma, 2. klip ve kalite denetimi.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isAutoFilling || stockScenesStats.totalStock === 0}
                      onClick={() => void handleAutoFillAllStock()}
                      className="flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isAutoFilling ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                          <span>Doğal Medyalar İndiriliyor...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                          <span>
                            Tüm Doğal Video &amp; Resimleri Bul
                            {stockScenesStats.missingStock > 0
                              ? ` (${stockScenesStats.missingStock})`
                              : ''}
                          </span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={
                        isFillingMultiClips ||
                        isAutoFilling ||
                        stockScenesStats.readyStockVideo === 0
                      }
                      onClick={() => void handleFillShortVideoMultiClips()}
                      className="flex items-center gap-1.5 rounded-md border border-teal-500/40 bg-teal-500/15 px-3 py-2 text-xs font-semibold text-teal-100 transition-colors hover:bg-teal-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isFillingMultiClips ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-300" />
                          <span>2. Klipler Aranıyor...</span>
                        </>
                      ) : (
                        <span>🔗 Kısa Videolara 2. Klip Ekle</span>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={
                        isFillingAiFromArchive ||
                        isAiBotActive ||
                        missingAiImagesCount + missingAiVideosCount === 0
                      }
                      onClick={() => void handleFillMissingAiFromArchive()}
                      className="flex items-center gap-1.5 rounded-md border border-amber-400/45 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isFillingAiFromArchive ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                          <span>Arşiv Taranıyor...</span>
                        </>
                      ) : (
                        <>
                          <FolderSearch className="h-3.5 w-3.5 text-amber-300" />
                          <span>
                            Arşivden Doldur
                            {missingAiImagesCount + missingAiVideosCount > 0
                              ? ` (${missingAiImagesCount + missingAiVideosCount})`
                              : ''}
                          </span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={isSyncingAiBot || scenes.length === 0}
                      onClick={() => void handleSyncAiBotMedia({ silent: false })}
                      className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-cyan-400/45 hover:text-cyan-200 disabled:opacity-45"
                    >
                      {isSyncingAiBot ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5 text-cyan-300/80" />
                      )}
                      <span>{isSyncingAiBot ? 'Senkronize...' : 'Oto-Senkron'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningVisionAudit || readyNaturalScenesCount === 0}
                      onClick={() => {
                        setAdvancedToolsOpen(false);
                        void handleRunVisionAuditNatural();
                      }}
                      className="flex items-center gap-1.5 rounded-md border border-fuchsia-400/45 bg-fuchsia-500/15 px-3 py-2 text-xs font-semibold text-fuchsia-100 transition-colors hover:bg-fuchsia-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Eye className="h-3.5 w-3.5 text-fuchsia-300" />
                      <span>
                        YZ Görsel Editörü
                        {readyNaturalScenesCount > 0 ? ` (${readyNaturalScenesCount})` : ''}
                      </span>
                    </button>
                  </div>

                  {/* Otonom Medya Tasnifçisi (yeni_kategoriler/ & _yz_arsiv/) */}
                  {onAutoClassifyMediaIntake && (
                    <div className="rounded-lg border border-amber-400/25 bg-[#0B0F17]/80 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-amber-200">
                              🗂️ Otonom Medya Tasnifçisi
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                                (pendingMediaIntake?.pendingCount ?? 0) > 0
                                  ? 'border border-amber-400/45 bg-amber-500/20 text-amber-200'
                                  : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              }`}
                            >
                              {(pendingMediaIntake?.pendingCount ?? 0) > 0
                                ? `📦 Bekleyen: ${pendingMediaIntake?.pendingCount ?? 0} dosya`
                                : '✅ Bekleyen dosya yok'}
                            </span>
                            {pendingMediaIntake && pendingMediaIntake.pendingCount > 0 && (
                              <span className="text-[10px] text-[#94A3B8]">
                                ({pendingMediaIntake.aiArchiveCount} YZ arşivi, {pendingMediaIntake.manualCount} manuel)
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                            <code className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[10px]">yeni_kategoriler/</code> ve{' '}
                            <code className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[10px]">_yz_arsiv/</code> içindeki dosyaları Hydrogen / Colab (qwen4) ile kategorilendirir, temiz adlandırır ve kataloğa işler.
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {onRefreshPendingMediaIntake && (
                            <button
                              type="button"
                              disabled={isClassifyingMediaIntake}
                              onClick={onRefreshPendingMediaIntake}
                              title="Bekleyen dosya sayısını yenile"
                              className="rounded-md border border-white/[0.1] bg-[#131924] p-2 text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:text-white disabled:opacity-45"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={
                              isClassifyingMediaIntake ||
                              (pendingMediaIntake?.pendingCount ?? 0) === 0
                            }
                            onClick={onAutoClassifyMediaIntake}
                            className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/45 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            {isClassifyingMediaIntake ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-200" />
                                <span>Tasnif Ediliyor...</span>
                              </>
                            ) : (
                              <span>
                                🗂️ Yeni Medyaları Otomatik Tasnif Et
                                {(pendingMediaIntake?.pendingCount ?? 0) > 0
                                  ? ` (${pendingMediaIntake?.pendingCount})`
                                  : ''}
                              </span>
                            )}
                          </button>
                        </div>
                      </div>

                      {lastMediaIntakeResult && (
                        <div
                          className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
                            lastMediaIntakeResult.deferredLlmOffline
                              ? 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                              : lastMediaIntakeResult.manualReviewNeeded > 0
                                ? 'border-sky-400/30 bg-sky-500/10 text-sky-100'
                                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          }`}
                        >
                          {lastMediaIntakeResult.deferredLlmOffline ? (
                            <span>
                              ⚠️ {lastMediaIntakeResult.warningMessage || 'Hydrogen/Colab şu an kapalı; dosyalar güvenle beklemede bırakıldı.'}
                            </span>
                          ) : (
                            <span>
                              ✅ Taşınan: <strong>{lastMediaIntakeResult.moved}</strong> · Duplikat elenen:{' '}
                              <strong>{lastMediaIntakeResult.deduplicated}</strong> · Manuel inceleme:{' '}
                              <strong>{lastMediaIntakeResult.manualReviewNeeded}</strong>
                              {lastMediaIntakeResult.modelUsed ? ` (${lastMediaIntakeResult.modelUsed})` : ''}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* GROUP 2: 🤖 YZ Görsel Botu (AIStudioBot Autopilot) */}
              {(advancedToolsTab === 'all' || advancedToolsTab === 'aibot') && (
                <div className="space-y-3 rounded-xl border border-cyan-400/30 bg-gradient-to-br from-[#0F1B2B] via-[#0E1624] to-[#0B0F17] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
                        <Bot className="h-3.5 w-3.5 text-cyan-300" />
                        Tek-Tık YZ Medya Otopilotu
                      </span>
                      <span className="text-[11px] text-[#94A3B8]">
                        Eksik:{' '}
                        <span className="font-mono font-semibold text-[#FDE68A]">
                          {missingAiImagesCount} Resim
                        </span>
                        {!isAiVideoDisabled && (
                          <>
                            {' '}
                            ·{' '}
                            <span className="font-mono font-semibold text-violet-300">
                              {missingAiVideosCount} Video
                            </span>
                          </>
                        )}
                      </span>
                      {aiBotJob && aiBotJob.status !== 'idle' && (
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            aiBotJob.status === 'done'
                              ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                              : aiBotJob.status === 'error'
                                ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                                : aiBotJob.status === 'stopped'
                                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                                  : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                          }`}
                        >
                          {aiBotJob.status === 'launching_chrome'
                            ? 'Chrome Açılıyor...'
                            : aiBotJob.status === 'running'
                              ? 'Çalışıyor'
                              : aiBotJob.status === 'done'
                                ? 'Tamamlandı'
                                : aiBotJob.status === 'stopped'
                                  ? 'Durduruldu'
                                  : 'Hata'}
                        </span>
                      )}
                    </div>

                    {/* Autopilot Platform Settings */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <label className="flex items-center gap-1 text-[#94A3B8]">
                        <span>Görsel:</span>
                        <select
                          disabled={isAiBotActive}
                          value={aiBotImagePlatform}
                          onChange={(e) =>
                            setAiBotImagePlatform(
                              e.target.value === 'gemini' ? 'gemini' : 'aistudio'
                            )
                          }
                          className="rounded border border-white/[0.12] bg-[#131924] px-2 py-0.5 text-[11px] text-[#F1F5F9] focus:border-cyan-400/60 focus:outline-none disabled:opacity-50"
                        >
                          <option value="aistudio">AI Studio</option>
                          <option value="gemini">Gemini Web</option>
                        </select>
                      </label>

                      <label className="flex cursor-pointer items-center gap-1.5 rounded border border-white/[0.08] bg-[#131924]/80 px-2 py-0.5 text-[11px] text-[#CBD5E1]">
                        <input
                          type="checkbox"
                          disabled={isAiBotActive}
                          checked={aiBotAutoCloseChrome}
                          onChange={(e) => setAiBotAutoCloseChrome(e.target.checked)}
                          className="accent-cyan-400"
                        />
                        <span>İşi bitince Chrome&apos;u kapat</span>
                      </label>
                    </div>
                  </div>

                  {totalAiScenesCount === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-[#94A3B8]">
                        Bu projede YZ Resim / YZ Video tipinde sahne bulunmuyor.
                      </p>
                      <button
                        type="button"
                        disabled={scenes.length === 0}
                        onClick={() => setOmniVideoModalOpen(true)}
                        title="Gemini Omni 1.2 Flash (5–10 Altın Sahne)"
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-violet-400/35 bg-violet-500/12 px-2.5 py-1 text-xs font-medium text-violet-200 transition-all hover:border-violet-300/55 hover:bg-violet-500/22 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Film className="h-3.5 w-3.5" />
                        <span>Omni Video (Omni 1.2 Flash)</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={isAiBotActive || scenes.length === 0}
                          onClick={() =>
                            void handleStartAiBotAutopilot(isAiVideoDisabled ? 'images' : 'all')
                          }
                          className="flex items-center gap-1.5 rounded-md bg-cyan-500 px-3.5 py-1.5 text-xs font-bold text-[#071019] shadow-sm shadow-cyan-500/20 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {isAiBotActive ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Rocket className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {isAiVideoDisabled
                              ? 'YZ Resimleri Üret'
                              : 'Hepsini Otomatik Üret'}
                          </span>
                        </button>

                        {!isAiVideoDisabled && (
                          <button
                            type="button"
                            disabled={isAiBotActive || scenes.length === 0}
                            onClick={() => void handleStartAiBotAutopilot('images')}
                            className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#131924] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/45 hover:text-[#FDE68A] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <ImageIcon className="h-3.5 w-3.5 text-[#D99B26]" />
                            <span>Sadece YZ Resimleri Üret</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={scenes.length === 0}
                          onClick={() => setOmniVideoModalOpen(true)}
                          title="Gemini Omni 1.2 Flash (5–10 Altın Sahne)"
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-violet-400/35 bg-violet-500/12 px-2.5 py-1 text-xs font-medium text-violet-200 transition-all hover:border-violet-300/55 hover:bg-violet-500/22 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Film className="h-3.5 w-3.5" />
                          <span>Omni Video (Omni 1.2 Flash)</span>
                        </button>

                        {isAiBotActive && (
                          <button
                            type="button"
                            disabled={isStoppingAiBot}
                            onClick={() => void handleStopAiBotAutopilot()}
                            className="ml-auto flex items-center gap-1.5 rounded-md border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 disabled:opacity-50"
                          >
                            {isStoppingAiBot ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Square className="h-3 w-3 fill-current" />
                            )}
                            <span>Durdur</span>
                          </button>
                        )}
                      </div>

                      {aiBotError && (
                        <div className="flex items-start gap-2 rounded border border-rose-500/35 bg-rose-950/30 px-2.5 py-1.5 text-xs text-rose-200">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                          <span className="break-words">{aiBotError}</span>
                        </div>
                      )}

                      {aiBotJob && aiBotJob.status !== 'idle' && (
                        <div className="space-y-2 rounded-md border border-white/[0.08] bg-[#070B12] p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-2 text-[#E2E8F0]">
                              {isAiBotActive ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                              ) : (
                                <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                              )}
                              <span className="font-medium">{aiBotJob.currentStage}</span>
                            </div>
                            <div className="flex items-center gap-2.5 font-mono text-[10px] text-[#94A3B8]">
                              <span>
                                Resim:{' '}
                                <strong className="text-[#FDE68A]">
                                  {aiBotJob.generatedImagesCount}
                                </strong>
                              </span>
                              {!isAiVideoDisabled && (
                                <span>
                                  Video:{' '}
                                  <strong className="text-violet-300">
                                    {aiBotJob.generatedVideosCount}
                                  </strong>
                                </span>
                              )}
                            </div>
                          </div>

                          {aiBotJob.logs.length > 0 && (
                            <div className="max-h-40 overflow-y-auto rounded border border-white/[0.06] bg-black/55 p-2.5 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
                              {aiBotJob.logs.map((line, i) => (
                                <div
                                  key={`${i}-${line.slice(0, 14)}`}
                                  className={
                                    /HATA|Error|Traceback|KOTA/i.test(line)
                                      ? 'text-rose-300'
                                      : /BASARILI|tamamlandi|kaydedildi|indirildi/i.test(line)
                                        ? 'text-emerald-300'
                                        : /\[Otopilot\]|Sahne/i.test(line)
                                          ? 'text-cyan-200'
                                          : 'text-[#94A3B8]'
                                  }
                                >
                                  {line}
                                </div>
                              ))}
                              <div ref={aiBotLogEndRef} />
                            </div>
                          )}
                        </div>
                      )}

                      {(missingAiImagesCount > 0 || missingAiVideosCount > 0) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-cyan-500/20 bg-[#0B0F17]/80 px-3 py-2 text-[11px] text-[#94A3B8]">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <Terminal className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                            <code className="min-w-0 flex-1 truncate rounded border border-white/[0.08] bg-[#131924] px-2 py-0.5 font-mono text-[11px] text-[#FDE68A]">
                              {aiBotCliCommand}
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopyAiBotCommand()}
                            className="flex shrink-0 items-center gap-1 rounded border border-cyan-400/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20"
                          >
                            {copiedBotCmd ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-400" />
                                <span className="text-emerald-300">Kopyalandı</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>CLI Komutu Kopyala</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* GROUP 3: 🎬 Animasyon Render (Toplu 3x Paralel) */}
              {(advancedToolsTab === 'all' || advancedToolsTab === 'motion_sfx') && (
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#131924] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-violet-200">
                        🎬 Toplu Animasyon Render (3x Paralel)
                      </h3>
                      <p className="text-[11px] text-[#94A3B8]">
                        Eksik veya tema değişen motion graphic sahnelerini MP4 olarak yeniden üretir. (SFX ve timeline.json kaydı üstteki Araçlar menüsündedir.)
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={
                        isRenderingAllMotion ||
                        Boolean(renderingMotionSceneId) ||
                        motionScenesStats.totalMotion === 0
                      }
                      onClick={() => void handleRenderAllMotionGraphics()}
                      className="flex items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-500/15 px-3 py-2 text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isRenderingAllMotion ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-300" />
                          <span>
                            {motionRenderProgress
                              ? motionRenderProgress.counterLabel
                              : 'Animasyonlar Hazırlanıyor...'}
                          </span>
                        </>
                      ) : (
                        <>
                          <Wand2 className="h-3.5 w-3.5 text-violet-300" />
                          <span>
                            {motionScenesStats.missingMotion > 0
                              ? `Tüm Eksik Animasyonları Render Et (${motionScenesStats.missingMotion})`
                              : `Tüm Animasyonları Yeniden Render Et (${motionScenesStats.totalMotion} · 3x Paralel)`}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* GROUP 4: ⏱️ Zamanlama & Kamera Hızı */}
              {(advancedToolsTab === 'all' || advancedToolsTab === 'timing_audio') && (
                <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#131924] p-4">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#FDE68A]">
                      ⏱️ Zamanlama &amp; Kamera Hızı
                    </h3>
                    <p className="text-[11px] text-[#94A3B8]">
                      Genel zoom hızı ve zincirleme zaman kaydırma (Ses değiştirme ve yeniden hizalama üstteki Araçlar menüsündedir).
                    </p>
                  </div>

                  {/* Global Camera / Zoom Speed Slider + 5 Presets */}
                  <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0B0F17]/75 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#CBD5E1]">
                          Genel Kamera / Zoom Hızı
                        </span>
                        <span className="font-mono text-sm font-semibold tabular-nums text-[#D99B26]">
                          {formatZoomSpeedPct(zoomSpeedPerSec)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ZOOM_SPEED_PRESETS.map((preset) => {
                          const selected = Math.abs(zoomSpeedPerSec - preset.speedPerSec) < 0.0001;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => onChangeZoomSpeed(preset.speedPerSec)}
                              className={`rounded border px-2 py-1 text-[11px] transition-colors ${
                                selected
                                  ? 'border-[#D99B26]/60 bg-[#D99B26]/15 font-medium text-[#F1F5F9]'
                                  : 'border-white/[0.07] bg-[#131924] text-[#94A3B8] hover:border-white/[0.18] hover:text-[#F1F5F9]'
                              }`}
                            >
                              <span>{preset.label}</span>{' '}
                              <span className="font-mono tabular-nums text-[#64748B]">
                                {preset.pctLabel}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-[11px] tabular-nums text-[#64748B]">%0.60</span>
                      <input
                        type="range"
                        aria-label="Genel Zoom Hızı (%/sn)"
                        min={0.006}
                        max={0.012}
                        step={0.0005}
                        value={Math.max(0.006, Math.min(0.012, zoomSpeedPerSec))}
                        onChange={(e) => onChangeZoomSpeed(Number(e.target.value))}
                        className="studio-slider flex-1"
                      />
                      <span className="font-mono text-[11px] tabular-nums text-[#64748B]">%1.20</span>
                    </div>
                  </div>

                  {/* Ripple Time Shift (±sn) */}
                  <div className="space-y-3 rounded-lg border border-[#D99B26]/25 bg-[#0B0F17]/85 p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-[#FDE68A]">
                          ⏱️ Zaman Kaydır (Ripple Time Shift · ±sn)
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          Seçilen andan sonraki tüm sahne, başlık, altyazı, transkript ve SFX kayıtlarını kaydırır.
                        </p>
                      </div>
                      {canUndoTimeShift && (
                        <button
                          type="button"
                          onClick={handleUndoTimeShiftClick}
                          title={
                            lastTimeShiftLabel
                              ? `Geri alınacak: ${lastTimeShiftLabel}`
                              : 'Son kaydırmayı geri al'
                          }
                          className="flex items-center gap-1.5 rounded-md border border-amber-400/45 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100 transition-colors hover:bg-amber-500/25"
                        >
                          <span>↩️ Son Kaydırmayı Geri Al</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
                      <div className="space-y-1 md:col-span-5">
                        <label
                          htmlFor="ripple-from-sec"
                          className="block text-[11px] font-medium text-[#CBD5E1]"
                        >
                          Başlangıç Zamanı (mm:ss veya sn)
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            id="ripple-from-sec"
                            type="text"
                            value={timeShiftFromInput}
                            onChange={(e) => setTimeShiftFromInput(e.target.value)}
                            placeholder="08:41 veya 521.5"
                            className="w-28 rounded-md border border-white/[0.12] bg-[#131924] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleCapturePlayheadForShift}
                            className="flex items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.12] bg-[#131924] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                          >
                            <span>📍 Oynatıcı ({formatMMSS(playheadSec)})</span>
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1 md:col-span-4">
                        <label
                          htmlFor="ripple-delta-sec"
                          className="block text-[11px] font-medium text-[#CBD5E1]"
                        >
                          Kaydırma Miktarı (± sn)
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            id="ripple-delta-sec"
                            type="text"
                            value={timeShiftDeltaInput}
                            onChange={(e) => setTimeShiftDeltaInput(e.target.value)}
                            placeholder="+1.75 veya -2.0"
                            className="w-20 rounded-md border border-white/[0.12] bg-[#131924] px-2 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                          />
                          {(['+1.75', '+2.0', '-2.0'] as const).map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              onClick={() => setTimeShiftDeltaInput(chip)}
                              className={`rounded border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                                timeShiftDeltaInput.trim() === chip
                                  ? 'border-[#D99B26]/60 bg-[#D99B26]/20 font-semibold text-[#FDE68A]'
                                  : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                              }`}
                            >
                              {chip}s
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-end md:col-span-3">
                        <button
                          type="button"
                          disabled={
                            parsedTimeShiftFromSec === null ||
                            parsedTimeShiftDeltaSec === null ||
                            Math.abs(parsedTimeShiftDeltaSec) < 0.01 ||
                            scenes.length === 0
                          }
                          onClick={handleApplyTimeShift}
                          className="w-full rounded-md bg-[#D99B26] px-3 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Kaydırmayı Uygula
                        </button>
                      </div>
                    </div>

                    <div className="rounded border border-white/[0.07] bg-[#131924]/80 px-3 py-2 text-[11px]">
                      {parsedTimeShiftFromSec === null ? (
                        <span className="text-rose-300">
                          Geçersiz başlangıç zamanı formatı. Örnek: 08:41, 00:08:41 veya 521.5
                        </span>
                      ) : parsedTimeShiftDeltaSec === null ||
                        Math.abs(parsedTimeShiftDeltaSec) < 0.01 ? (
                        <span className="text-[#94A3B8]">
                          Canlı önizleme için sıfırdan farklı bir ± saniye kaydırma değeri girin.
                        </span>
                      ) : timeShiftPreview ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[#CBD5E1]">
                          <span>
                            <strong className="font-mono text-[#FDE68A]">
                              {formatMMSS(parsedTimeShiftFromSec)}
                            </strong>{' '}
                            sonrası{' '}
                            <strong className="font-mono text-[#FDE68A]">
                              {parsedTimeShiftDeltaSec >= 0 ? '+' : ''}
                              {parsedTimeShiftDeltaSec.toFixed(2)} sn
                            </strong>{' '}
                            → {timeShiftPreview.affectedCounts.scenes} sahne ·{' '}
                            {timeShiftPreview.affectedCounts.chapterTitles} başlık ·{' '}
                            {timeShiftPreview.affectedCounts.dialogueSubtitles} seçme altyazı ·{' '}
                            {timeShiftPreview.affectedCounts.sfxTrack} SFX
                          </span>
                          <span className="font-mono text-[#94A3B8]">
                            Yeni toplam: {formatMMSS(timeShiftPreview.newTotalDurationSec)}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-end border-t border-white/[0.08] bg-[#131924] px-5 py-3">
              <button
                type="button"
                onClick={() => setAdvancedToolsOpen(false)}
                className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-4 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.22] hover:text-white"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modül 2B: 👁️ YZ Görsel Editörü — Doğal Medya Kalite & Tarihsel Uyum Modal/Drawer */}
      {visionAuditOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/70 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-2xl flex-col border-l border-white/[0.1] bg-[#0B0F17] shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#111726] px-5 py-4">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Eye className="h-4 w-4 text-fuchsia-300" />
                  <h2 className="text-sm font-semibold text-[#F1F5F9]">
                    👁️ YZ Görsel Editörü — Doğal Medya Kalite &amp; Uyum Denetçisi
                  </h2>
                </div>
                {visionAuditReport && (
                  <p className="text-[11px] text-[#94A3B8]">
                    {visionAuditReport.auditedCount} sahne denetlendi ·{' '}
                    <span
                      className={
                        visionAuditReport.flaggedCount > 0
                          ? 'font-semibold text-rose-300'
                          : 'font-semibold text-emerald-300'
                      }
                    >
                      {visionAuditReport.flaggedCount} sorunlu (&lt;6 puan)
                    </span>{' '}
                    · Model:{' '}
                    <span className="font-mono text-[#CBD5E1]">
                      {visionAuditReport.modelUsed || 'Vision LLM'}
                    </span>
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isRunningVisionAudit || readyNaturalScenesCount === 0}
                  onClick={() => void handleRunVisionAuditNatural()}
                  className="flex items-center gap-1 rounded-md border border-fuchsia-400/40 bg-fuchsia-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-fuchsia-100 hover:bg-fuchsia-500/25 disabled:opacity-45"
                >
                  {isRunningVisionAudit ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Yeniden Denetle</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVisionAuditOpen(false)}
                  aria-label="YZ Görsel Editörünü kapat"
                  className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1.5 text-[#94A3B8] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {visionAuditReport && visionAuditReport.items.length > 0 && (
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-2.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setVisionFilterMode('flagged')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      visionFilterMode === 'flagged'
                        ? 'border border-rose-400/40 bg-rose-500/25 text-rose-100'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    Sorunlu (&lt;6 puan: {visionAuditReport.items.filter((i) => i.score < 6).length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisionFilterMode('all')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      visionFilterMode === 'all'
                        ? 'border border-fuchsia-400/40 bg-fuchsia-500/25 text-fuchsia-100'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    Tümü ({visionAuditReport.items.length})
                  </button>
                </div>
                <span className="text-[11px] text-[#64748B]">
                  6&apos;lı Vision paketleriyle puanlanır
                </span>
              </div>
            )}

            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {isRunningVisionAudit && (
                <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-fuchsia-400/25 bg-fuchsia-950/15 py-12 text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-fuchsia-300" />
                  <p className="text-sm font-medium text-[#F1F5F9]">
                    Doğal video/fotoğraf kareleri çıkarılıp Vision LLM ile denetleniyor...
                  </p>
                  <p className="text-xs text-[#94A3B8]">
                    Her doğal videonun orta karesi (512px JPEG) 6&apos;lı paketler halinde tarihsel
                    uyum açısından incelenir.
                  </p>
                </div>
              )}

              {visionAuditError && !isRunningVisionAudit && (
                <div className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/25 p-3 text-xs text-rose-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <span>{visionAuditError}</span>
                </div>
              )}

              {!isRunningVisionAudit &&
                visionAuditReport &&
                visionAuditReport.items.length === 0 && (
                  <div className="rounded-lg border border-emerald-400/25 bg-emerald-950/15 p-6 text-center text-xs text-emerald-200">
                    Denetlenecek hazır Doğal Video veya Doğal Resim sahnesi bulunamadı.
                  </div>
                )}

              {!isRunningVisionAudit &&
                visionAuditReport &&
                visionAuditReport.items.length > 0 && (() => {
                  const displayed =
                    visionFilterMode === 'flagged'
                      ? visionAuditReport.items.filter((i) => i.score < 6)
                      : visionAuditReport.items;
                  if (displayed.length === 0) {
                    return (
                      <div className="rounded-lg border border-emerald-400/30 bg-emerald-950/20 p-6 text-center text-xs text-emerald-200">
                        ✅ 6 puanın altında sorunlu doğal sahne yok! Tüm görseller döneme ve
                        anlatıma uyumlu görünüyor.
                      </div>
                    );
                  }
                  return displayed.map((item) => {
                    const isLow = item.score < 6;
                    const scoreClass =
                      item.score >= 8
                        ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                        : item.score >= 6
                          ? 'border-amber-400/45 bg-amber-500/20 text-amber-200'
                          : 'border-rose-400/50 bg-rose-500/25 text-rose-100';
                    const previewSrc =
                      mediaCacheBust > 0
                        ? `${item.previewUrl}?v=${mediaCacheBust}`
                        : item.previewUrl;

                    return (
                      <div
                        key={`va-${item.sceneId}-${item.orderNumber}`}
                        className={`rounded-lg border p-3.5 ${
                          isLow
                            ? 'border-rose-500/40 bg-rose-950/15'
                            : 'border-white/[0.08] bg-[#131924]'
                        }`}
                      >
                        <div className="flex flex-col gap-3 sm:flex-row">
                          <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded border border-white/[0.08] bg-black sm:w-44">
                            {item.mediaType === 'stock_video' ? (
                              <video
                                src={previewSrc}
                                muted={true}
                                playsInline
                                preload="metadata"
                                onLoadedMetadata={handleForceMuteVideoEvent}
                                onPlay={handleForceMuteVideoEvent}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <img
                                src={previewSrc}
                                alt={item.title}
                                className="h-full w-full object-cover"
                              />
                            )}
                            <span
                              className={`absolute left-1.5 top-1.5 rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold ${scoreClass}`}
                            >
                              {item.score}/10
                            </span>
                          </div>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="truncate text-xs font-semibold text-[#F1F5F9]">
                                #{item.orderNumber} · {item.title}
                              </p>
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#94A3B8]">
                                {item.mediaType === 'stock_video' ? 'Doğal Video' : 'Doğal Resim'} ·{' '}
                                {item.era}
                              </span>
                            </div>

                            <p
                              className={`text-xs leading-relaxed ${
                                isLow ? 'text-rose-200' : 'text-[#CBD5E1]'
                              }`}
                            >
                              {item.reason}
                            </p>

                            {item.betterQuery && (
                              <p className="text-[11px] text-[#94A3B8]">
                                Önerilen sorgu:{' '}
                                <span className="font-mono text-cyan-200">{item.betterQuery}</span>
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() => handleVisionReSearchScene(item)}
                                className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                                  isLow
                                    ? 'border border-cyan-400/50 bg-cyan-500/20 text-cyan-100 hover:bg-cyan-500/30'
                                    : 'border border-white/[0.1] bg-white/[0.04] text-[#CBD5E1] hover:bg-white/[0.08]'
                                }`}
                              >
                                <FolderSearch className="h-3 w-3" />
                                <span>Arşiv/Pexels&apos;te Yeniden Ara</span>
                              </button>

                              {isLow && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleVisionConvertScene(item, 'ai_image')}
                                    className="flex items-center gap-1 rounded border border-[#D99B26]/50 bg-[#D99B26]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25"
                                  >
                                    <ImageIcon className="h-3 w-3" />
                                    <span>YZ Resim&apos;e Çevir</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleVisionConvertScene(item, 'motion_graphic')}
                                    className="flex items-center gap-1 rounded border border-violet-400/50 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-100 transition-colors hover:bg-violet-500/25"
                                  >
                                    <Wand2 className="h-3 w-3" />
                                    <span>Animasyon&apos;a Çevir</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  });
                })()}
            </div>
          </div>
        </div>
      )}

      <OmniVideoDirectorModal
        open={omniVideoModalOpen}
        onClose={() => setOmniVideoModalOpen(false)}
        projectSlug={projectSlug}
        projectTitle={
          projectSlug || audioFileName.replace(/\.[^.]+$/, '') || 'Belgesel Projesi'
        }
        scenes={scenes}
        editorSettings={editorSettings ?? ({} as EditorSettings)}
        isAiBotActive={isAiBotActive}
        onEnsureProjectSlug={onEnsureProjectSlug}
        onStartOmniVideoBot={handleStartOmniVideoBot}
      />

      {/* v5.0.9: Canlı 16:9 Görsel Efekt & Animasyon Önizleme Pop-up'ı */}
      {(() => {
        const targetIdx = visualPreviewState.sceneId
          ? scenes.findIndex((s) => s.id === visualPreviewState.sceneId)
          : -1;
        const targetScene = targetIdx >= 0 ? scenes[targetIdx] : null;
        const targetVideo = targetScene
          ? resolveSceneVideoTarget(targetScene, 0, projectSlug, mediaCacheBust)
          : null;
        const targetImg = targetScene
          ? resolveSceneImageUrl(
              targetScene,
              projectSlug,
              imageUrlByFilename,
              imageUrlByOrderNumber,
              mediaCacheBust
            )
          : null;
        const targetMatchedRealSfx =
          targetIdx >= 0 ? matchedRealSfxBySceneIndex.get(targetIdx) ?? null : null;
        const targetSfxSummary = targetScene?.customSfx?.path
          ? `Özel SFX: ${targetScene.customSfx.label || targetScene.customSfx.path.split('/').pop()}`
          : targetScene?.muteAutoSfx
            ? 'SFX Susturuldu'
            : targetMatchedRealSfx
              ? `Oto SFX: ${targetMatchedRealSfx.fileName || targetMatchedRealSfx.categoryLabelTr}`
              : null;

        return (
          <VisualAndAnimationPreviewModal
            isOpen={visualPreviewState.isOpen && Boolean(targetScene)}
            mode={visualPreviewState.mode}
            scene={targetScene}
            projectSlug={projectSlug || null}
            mediaUrl={targetImg || targetVideo?.url || null}
            mediaIsVideo={!targetImg && Boolean(targetVideo?.url)}
            initialVfxProfile={visualPreviewState.initialVfxProfile}
            initialVfxProfiles={visualPreviewState.initialVfxProfiles}
            atmosphereFxMode={atmosphereFxMode}
            sceneSfxSummary={targetSfxSummary}
            focusActorLabel={visualPreviewState.focusActorLabel}
            isRenderingMotion={
              Boolean(targetScene) &&
              (isRenderingAllMotion || renderingMotionSceneId === targetScene?.id)
            }
            onApplyVfxPatch={(sceneId, patch) => {
              const sIdx = scenes.findIndex((s) => s.id === sceneId);
              if (sIdx >= 0) {
                handleChangeSceneAtmosphereFx(sIdx, scenes[sIdx], patch);
              }
            }}
            onApplyVfxOverride={(sceneId, override) => {
              const sIdx = scenes.findIndex((s) => s.id === sceneId);
              if (sIdx >= 0) {
                handleChangeSceneAtmosphereFxOverride(sIdx, scenes[sIdx], override);
              }
            }}
            onApplyMotionAtmosphere={(sceneId, nextAtmo) => {
              const sIdx = scenes.findIndex((s) => s.id === sceneId);
              if (sIdx >= 0) {
                handleChangeSceneMotionAtmosphere(sIdx, scenes[sIdx], nextAtmo);
              }
            }}
            onReRenderMotion={
              targetScene && targetIdx >= 0
                ? async (sc) => {
                    const spec = sc.motionSpec || { template: 'parallax_stage', data: {} };
                    await handleRenderSingleMotionScene(targetIdx, sc, spec);
                  }
                : undefined
            }
            onClose={() =>
              setVisualPreviewState((prev) => ({ ...prev, isOpen: false }))
            }
          />
        );
      })()}

      <ThemeAndLookPreviewModal
        open={themeLookPreviewOpen}
        onClose={() => setThemeLookPreviewOpen(false)}
        projectSlug={projectSlug}
        scenes={scenes}
        mediaCacheBust={mediaCacheBust}
        initialMotionThemeId={effectiveMotionThemeId}
        initialVisualMoodPreset={effectiveVisualMoodPreset}
        initialCulturalMotif={activeCulturalMotifMeta.id}
        suggestedMotionThemeId={suggestedMotionThemeId}
        isRenderingMotionBatch={isRenderingAllMotion || Boolean(renderingMotionSceneId)}
        hasMotionScenes={motionScenesStats.totalMotion > 0}
        onApplySettings={(next) =>
          handleApplyThemeAndLookFromPreview(next, { refreshAnimations: false })
        }
        onApplyAndRefreshAnimations={(next) =>
          handleApplyThemeAndLookFromPreview(next, { refreshAnimations: true })
        }
      />
    </div>
  );
};
