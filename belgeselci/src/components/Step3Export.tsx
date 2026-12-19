import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { logAction } from '../utils/clientLogger';
import {
  Download,
  ArrowLeft,
  Check,
  Subtitles,
  Palette,
  Upload,
  ChevronDown,
  ChevronUp,
  Bookmark,
  Plus,
  Pencil,
  Trash2,
  Volume2,
  Play,
  Pause,
  Square,
  Sparkles,
  FolderOpen,
  Terminal,
  Loader2,
  AlertCircle,
  CheckCircle2,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Music,
  Image as ImageIcon,
  Film,
  ThumbsUp,
  SlidersHorizontal,
  Copy,
  X,
} from 'lucide-react';
import {
  AmbienceStatusResponse,
  AtmosphereFxMode,
  BrandMusicTrackInfo,
  BrandPackagingConfig,
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  clampSubtitleSyncOffsetSec,
  DEFAULT_BRAND_PACKAGING,
  DEFAULT_EDITOR_SETTINGS,
  DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  DialogueSubtitleEntry,
  EditorSettings,
  FIXED_DISSOLVE_SEC,
  KineticHighlightSelectionMap,
  KineticSubtitleMode,
  MAX_SUBTITLE_SYNC_OFFSET_SEC,
  MIN_SUBTITLE_SYNC_OFFSET_SEC,
  MotionThemeId,
  PacingRadarReport,
  QualityAuditReport,
  RealSfxConfig,
  SfxEvent,
  SfxLibraryStatusResponse,
  StudioDefaults,
  StudioFlowSettings,
  SUBTITLE_SYNC_OFFSET_STEP_SEC,
  SubtitleSourceMode,
  SubtitleStyleConfig,
  TimelineScene,
  TrailerPlan,
  TrailerPlanItem,
  TrailerRenderJobStatus,
  TranscriptSegment,
  CulturalMotifId,
  VideoEncoderMode,
  VisualMoodPreset,
  YoutubeCtaPlacement,
} from '../types/editor';
import {
  buildTimelineJson,
  downloadTextFile,
  generateChaptersAss,
} from '../utils/exportBundle';
import {
  applySubtitleSyncOffsetSec,
  buildKineticCueGroups,
  extractTimedWordsFromSegments,
  generateKineticAss,
  getKineticHighlightCandidates,
  hasKineticAssDialogueEvents,
} from '../utils/kineticSubtitles';
import { chaptersToTxt, segmentsToSrt } from '../utils/mediaUtils';
import {
  formatMMSS,
  moveChapterInList,
  renumberChapterEyebrows,
  sortChaptersByStartSec,
} from '../utils/timelineMath';
import {
  detectSceneSfxVisualMismatch,
  matchRealSfxForScenes,
  summarizeRealSfxEvents,
} from '../utils/sfxMatcher';
import {
  isValidRealCtaChannelName,
  pickFirstRealCtaChannelName,
} from '../utils/youtubeCtaCatalog';
import { formatYouTubeChapters } from '../utils/youtubeChapters';
import {
  analyzePacingRadarApi,
  buildProjectAudioUrl,
  cancelFinalProjectRender,
  deleteBrandMusic,
  fetchAmbienceStatus,
  fetchBrandStatus,
  fetchFinalRenderStatus,
  fetchQualityAuditState,
  fetchSfxLibraryStatus,
  fetchUserSfxDefaults,
  FinalRenderJobStatus,
  getSfxPreviewUrl,
  loadProjectTimeline,
  openProjectOutputFolder,
  pauseFinalProjectRender,
  renderBrandClips,
  saveBrandConfig,
  saveProjectAudio,
  saveProjectTimeline,
  startFinalProjectRender,
  uploadBrandLogo,
  uploadBrandMusic,
  compileMusicDirectorPromptApi,
  generateMusicPromptApi,
  fetchSelectiveSubtitles,
  saveSelectiveSubtitles,
  type SelectiveSubtitleItem,
  fetchTrailerPlanApi,
  generateTrailerPlanApi,
  saveTrailerPlanApi,
  startTrailerRenderApi,
  fetchTrailerRenderStatusApi,
  buildTrailerVideoUrl,
} from '../services/editorApi';
import { SubtitleStyleEditor } from './SubtitleStyleEditor';
import {
  ChapterTitleStyleEditor,
  getChapterFadeTiming,
} from './ChapterTitleStyleEditor';
import { SfxLibraryModal } from './SfxLibraryModal';
import { QualityAuditModal } from './QualityAuditModal';
import { getQualityAuditStatusSummary } from '../utils/qualityAuditFormat';
import { notifyError, notifySuccess } from '../utils/soundNotifier';

interface Step3ExportProps {
  projectSlug?: string;
  audioFile?: File | null;
  audioFileName: string;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  kineticSubtitleMode?: KineticSubtitleMode;
  kineticHighlightSelection?: KineticHighlightSelectionMap;
  subtitleSyncOffsetSec?: number;
  transcriptSegments: TranscriptSegment[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  subtitleSourceMode: SubtitleSourceMode;
  subtitleStyle: SubtitleStyleConfig;
  activeSubtitleSegments: TranscriptSegment[];
  burnChapterTitles: boolean;
  chapterTitles: ChapterTitleEntry[];
  chapterTitleStyle: ChapterTitleStyleConfig;
  scenes: TimelineScene[];
  sfxTrack?: SfxEvent[];
  studioFlow?: StudioFlowSettings;
  studioDefaults?: StudioDefaults;
  onPatchStudioDefaults?: (patch: Partial<StudioDefaults>) => void;
  onEnsureProjectSlug?: (preferredName?: string) => Promise<string>;
  onReattachAudio?: (file: File) => void;
  onChangeAudioFileName: (name: string) => void;
  onToggleSubtitles: (enabled: boolean) => void;
  onChangeKineticSubtitleMode?: (mode: KineticSubtitleMode) => void;
  onChangeKineticHighlightSelection?: (next: KineticHighlightSelectionMap) => void;
  onChangeSubtitleSyncOffsetSec?: (offsetSec: number) => void;
  onChangeSubtitleSourceMode: (mode: SubtitleSourceMode) => void;
  onChangeSubtitleStyle: (style: SubtitleStyleConfig) => void;
  onToggleChapterTitles: (enabled: boolean) => void;
  onChangeChapterTitleStyle: (style: ChapterTitleStyleConfig) => void;
  onChangeChapterTitles: (next: ChapterTitleEntry[]) => void;
  onChangeSfxTrack?: (next: SfxEvent[]) => void;
  onAutoGenerateSfx?: () => SfxEvent[];
  onToggleEnableSfx?: (enabled: boolean) => void;
  onChangeSfxVolumeDb?: (volumeDb: number) => void;
  onToggleEnableAiVideoAudio?: (enabled: boolean) => void;
  onChangeAiVideoAudioVolumeDb?: (volumeDb: number) => void;
  onToggleEnableRealSfx?: (enabled: boolean) => void;
  onChangeRealSfxMasterDb?: (volumeDb: number) => void;
  onUploadCustomSelectiveSrt: (file: File) => void;
  onChangeSelectiveSubtitles?: (next: DialogueSubtitleEntry[]) => void;
  onBackToTimeline: () => void;
  editorSettings?: EditorSettings;
  onJumpToScene?: (sceneIndex: number, orderNumber?: number) => void;
  onSceneUpdated?: (sceneIndex: number, updatedScene: Record<string, unknown>) => void;
  onOpenYoutubePackager?: () => void;
  youtubeCtaPlacements?: YoutubeCtaPlacement[];
  onOpenYoutubeCtaModal?: () => void;
  onRenderJobStateChange?: (job: FinalRenderJobStatus | null) => void;
  qaAuditRefreshNonce?: number;
  onProjectBrandConfigChange?: (config: BrandPackagingConfig) => void;
  onProjectBrandLogoUrlChange?: (logoUrl: string | null) => void;
  projectChannelName?: string | null;
  motionThemeId?: MotionThemeId;
  visualMoodPreset?: VisualMoodPreset;
  culturalMotif?: CulturalMotifId;
}

export const Step3Export: React.FC<Step3ExportProps> = ({
  projectSlug = '',
  audioFile = null,
  audioFileName,
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  kineticSubtitleMode = 'highlights',
  kineticHighlightSelection = {},
  subtitleSyncOffsetSec = DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  transcriptSegments,
  selectiveSubtitles,
  subtitleSourceMode,
  subtitleStyle,
  activeSubtitleSegments,
  burnChapterTitles,
  chapterTitles,
  chapterTitleStyle,
  scenes,
  studioFlow,
  studioDefaults,
  onPatchStudioDefaults,
  onEnsureProjectSlug,
  onReattachAudio,
  onChangeAudioFileName,
  onToggleSubtitles,
  onChangeKineticSubtitleMode,
  onChangeKineticHighlightSelection,
  onChangeSubtitleSyncOffsetSec,
  onChangeSubtitleSourceMode,
  onChangeSubtitleStyle,
  onToggleChapterTitles,
  onChangeChapterTitleStyle,
  onChangeChapterTitles,
  onToggleEnableRealSfx,
  onChangeRealSfxMasterDb,
  onUploadCustomSelectiveSrt,
  onChangeSelectiveSubtitles,
  onBackToTimeline,
  editorSettings = DEFAULT_EDITOR_SETTINGS,
  onJumpToScene,
  onSceneUpdated,
  onOpenYoutubePackager,
  youtubeCtaPlacements = [],
  onOpenYoutubeCtaModal,
  onRenderJobStateChange,
  qaAuditRefreshNonce = 0,
  onProjectBrandConfigChange,
  onProjectBrandLogoUrlChange,
  projectChannelName = null,
  motionThemeId,
  visualMoodPreset,
  culturalMotif,
}) => {
  const customSrtInputRef = useRef<HTMLInputElement>(null);
  const localAudioReattachRef = useRef<HTMLInputElement>(null);
  const brandLogoInputRef = useRef<HTMLInputElement>(null);
  const brandMusicInputRef = useRef<HTMLInputElement>(null);
  const brandMusicAudioRef = useRef<HTMLAudioElement | null>(null);
  const realSfxAudioRef = useRef<HTMLAudioElement | null>(null);
  const renderPollRef = useRef<number | null>(null);
  const renderLogEndRef = useRef<HTMLDivElement | null>(null);
  const uploadedAudioSigRef = useRef<{ sig: string; savedFilename: string } | null>(null);
  const lastNotifiedRenderSigRef = useRef<string>('');
  const brandAutoInitDoneRef = useRef<boolean>(false);

  // Compact panel expansion toggles (Card 2 & Card 3)
  const [brandSectionOpen, setBrandSectionOpen] = useState(false);
  const [showMusicFineTrim, setShowMusicFineTrim] = useState(false);
  const [showSubtitlePanel, setShowSubtitlePanel] = useState(false);
  const [showStyleEditor, setShowStyleEditor] = useState(false);
  const [showKineticHighlightEditor, setShowKineticHighlightEditor] = useState(false);
  const [showAllShortCompleteSentences, setShowAllShortCompleteSentences] = useState(false);
  const [showSelectiveSrtEditor, setShowSelectiveSrtEditor] = useState(false);
  const [selectiveDrafts, setSelectiveDrafts] = useState<SelectiveSubtitleItem[]>([]);
  const [selectiveLoading, setSelectiveLoading] = useState(false);
  const [selectiveSaving, setSelectiveSaving] = useState(false);
  const [selectiveDirty, setSelectiveDirty] = useState(false);
  const [selectiveNotice, setSelectiveNotice] = useState<string | null>(null);
  const [selectiveError, setSelectiveError] = useState<string | null>(null);
  const selectiveLoadedSlugRef = useRef<string>('');
  const [showChapterPanel, setShowChapterPanel] = useState(false);
  const [showChapterListEditor, setShowChapterListEditor] = useState(false);
  const [showChapterStyleEditor, setShowChapterStyleEditor] = useState(false);
  const [chapterTimeDrafts, setChapterTimeDrafts] = useState<Record<string, string>>({});
  const [draggedChapterId, setDraggedChapterId] = useState<string | null>(null);
  const [dragOverChapterId, setDragOverChapterId] = useState<string | null>(null);

  // Local Final Render states (always Auto GPU: Intel h264_qsv -> libx264 fallback)
  const [isPreparingFinalRender, setIsPreparingFinalRender] = useState(false);
  const [finalRenderPrepStep, setFinalRenderPrepStep] = useState<string>('');
  const [finalRenderJob, setFinalRenderJob] = useState<FinalRenderJobStatus | null>(null);
  const [isPausingRender, setIsPausingRender] = useState(false);
  const [isCancellingRender, setIsCancellingRender] = useState(false);
  const [renderClockNowMs, setRenderClockNowMs] = useState<number>(() => Date.now());
  const [finalRenderError, setFinalRenderError] = useState<string | null>(null);
  const [activeRenderSlug, setActiveRenderSlug] = useState<string>(projectSlug);
  const [openingFolderMsg, setOpeningFolderMsg] = useState<string | null>(null);
  const [audioFileObjectUrl, setAudioFileObjectUrl] = useState<string | null>(null);

  // v5.2.10: Post-Project 60-Second Cinematic Trailer Generator states
  const [trailerPlan, setTrailerPlan] = useState<TrailerPlan | null>(null);
  const [isGeneratingTrailerPlan, setIsGeneratingTrailerPlan] = useState(false);
  const [isSavingTrailerPlan, setIsSavingTrailerPlan] = useState(false);
  const [trailerPlanError, setTrailerPlanError] = useState<string | null>(null);
  const [trailerJob, setTrailerJob] = useState<TrailerRenderJobStatus | null>(null);
  const [isStartingTrailerRender, setIsStartingTrailerRender] = useState(false);
  const [trailerRenderError, setTrailerRenderError] = useState<string | null>(null);
  const [trailerSectionOpen, setTrailerSectionOpen] = useState(false);
  const trailerPollRef = useRef<number | null>(null);
  const lastNotifiedTrailerSigRef = useRef<string>('');

  useEffect(() => {
    if (!audioFile) {
      setAudioFileObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(audioFile);
    setAudioFileObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [audioFile]);

  // v5.0.8: Hardware Encoder Mode ('auto' QSV/NVENC/AMF -> libx264 fallback | 'cpu' force libx264)
  const [localVideoEncoderMode, setLocalVideoEncoderMode] = useState<VideoEncoderMode>(
    studioDefaults?.videoEncoderMode === 'cpu' ? 'cpu' : 'auto'
  );
  const videoEncoderMode: VideoEncoderMode =
    studioDefaults?.videoEncoderMode === 'cpu'
      ? 'cpu'
      : studioDefaults?.videoEncoderMode === 'auto'
        ? 'auto'
        : localVideoEncoderMode;

  const handleChangeVideoEncoderMode = (nextMode: VideoEncoderMode) => {
    setLocalVideoEncoderMode(nextMode);
    onPatchStudioDefaults?.({ videoEncoderMode: nextMode });
  };

  useEffect(() => {
    if (finalRenderJob?.status !== 'running') return;
    setRenderClockNowMs(Date.now());
    const id = window.setInterval(() => {
      setRenderClockNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [finalRenderJob?.status]);

  const liveRenderEtaText = useMemo(() => {
    if (!finalRenderJob) return '';
    if (finalRenderJob.status !== 'running') {
      return finalRenderJob.etaText || '';
    }
    const nowMs = renderClockNowMs;
    const startedMs = finalRenderJob.startedAt ? Date.parse(finalRenderJob.startedAt) : nowMs;
    const safeStartedMs = Number.isFinite(startedMs) ? startedMs : nowMs;
    const elapsedSec = Math.max(0, Math.floor((nowMs - safeStartedMs) / 1000));
    const fmtMmSs = (sec: number) => {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    };
    const lastLogMs =
      typeof finalRenderJob.lastLogAt === 'number' && Number.isFinite(finalRenderJob.lastLogAt)
        ? finalRenderJob.lastLogAt
        : null;
    const staleSec = lastLogMs !== null ? Math.max(0, (nowMs - lastLogMs) / 1000) : 0;

    if (staleSec > 20) {
      return `Aktif aşama işleniyor · Geçen ${fmtMmSs(elapsedSec)}`;
    }

    if (
      typeof finalRenderJob.etaSec === 'number' &&
      Number.isFinite(finalRenderJob.etaSec) &&
      finalRenderJob.etaSec >= 0
    ) {
      const remainingSec = Math.max(
        finalRenderJob.etaSec === 0 ? 0 : 1,
        Math.round(finalRenderJob.etaSec - Math.min(finalRenderJob.etaSec, staleSec))
      );
      if (remainingSec <= 0) {
        return 'Son doğrulama yapılıyor...';
      }
      const finishDate = new Date(nowMs + remainingSec * 1000);
      const hh = String(finishDate.getHours()).padStart(2, '0');
      const mm = String(finishDate.getMinutes()).padStart(2, '0');
      return `Kalan ~${fmtMmSs(remainingSec)} · Tahmini bitiş ${hh}:${mm}`;
    }

    return `Süre hesaplanıyor · Geçen ${fmtMmSs(elapsedSec)}`;
  }, [finalRenderJob, renderClockNowMs]);
  const [diskAudioProbe, setDiskAudioProbe] = useState<{
    checked: boolean;
    exists: boolean;
    filename: string | null;
    sizeBytes: number;
  }>({ checked: false, exists: false, filename: null, sizeBytes: 0 });
  const [qaAuditReport, setQaAuditReport] = useState<QualityAuditReport | null>(null);
  const [qaAuditModalOpen, setQaAuditModalOpen] = useState(false);

  // v4.4-B Compact Documentary Music Prompt Modal (Card 2)
  const [musicPromptModalOpen, setMusicPromptModalOpen] = useState(false);
  const [musicTopicInput, setMusicTopicInput] = useState('');
  const [musicEraNoteInput, setMusicEraNoteInput] = useState('');
  const [musicPromptCopying, setMusicPromptCopying] = useState(false);
  const [musicPromptCopiedMsg, setMusicPromptCopiedMsg] = useState<string | null>(null);
  const [musicPromptGenerating, setMusicPromptGenerating] = useState(false);
  const [musicPromptResult, setMusicPromptResult] = useState('');
  const [musicPromptModelUsed, setMusicPromptModelUsed] = useState<string | null>(null);
  const [musicPromptError, setMusicPromptError] = useState<string | null>(null);
  const [musicResultCopied, setMusicResultCopied] = useState(false);
  const [copiedYouTubeChapters, setCopiedYouTubeChapters] = useState(false);
  const musicPromptAbortRef = useRef<AbortController | null>(null);

  // v5.2.21: 0-Quota 1-click YouTube Chapter Timestamps (`00:00 Giriş`, `01:42 ...`)
  const youtubeChaptersResult = useMemo(
    () =>
      formatYouTubeChapters(scenes, {
        chapterTitles,
        totalDurationSec: totalAudioDuration,
      }),
    [scenes, chapterTitles, totalAudioDuration]
  );
  const hasYouTubeChaptersToCopy =
    chapterTitles.length > 0 || youtubeChaptersResult.chapters.length >= 2;

  const handleCopyYouTubeChapters = async () => {
    if (!hasYouTubeChaptersToCopy || !youtubeChaptersResult.text) return;
    const copied = await copyMusicText(youtubeChaptersResult.text);
    if (copied) {
      setCopiedYouTubeChapters(true);
      window.setTimeout(() => setCopiedYouTubeChapters(false), 2000);
      notifySuccess(
        'YouTube Bölümleri Kopyalandı',
        `${youtubeChaptersResult.chapters.length} bölüm zaman damgası panoya kopyalandı.`
      );
      logAction('youtube_chapters_copied', `count=${youtubeChaptersResult.chapters.length}`);
    } else {
      notifyError('Kopyalama Hatası', 'Panoya erişilemedi; tarayıcı iznini kontrol edin.');
    }
  };

  const defaultMusicTopic = useMemo(() => {
    const cleanedSlug = String(projectSlug || '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanedSlug) {
      return cleanedSlug
        .split(' ')
        .map((w) => (w ? w[0].toLocaleUpperCase('tr-TR') + w.slice(1) : ''))
        .join(' ');
    }
    if (chapterTitles.length > 0 && chapterTitles[0]?.title) {
      return chapterTitles[0].title;
    }
    return '';
  }, [projectSlug, chapterTitles]);

  const openMusicPromptModal = () => {
    setMusicTopicInput((prev) => (prev.trim() ? prev : defaultMusicTopic));
    setMusicPromptError(null);
    setMusicPromptCopiedMsg(null);
    setMusicPromptModalOpen(true);
  };

  const closeMusicPromptModal = () => {
    musicPromptAbortRef.current?.abort();
    musicPromptAbortRef.current = null;
    setMusicPromptGenerating(false);
    setMusicPromptModalOpen(false);
  };

  const copyMusicText = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall back to textarea copy
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  };

  const buildMusicDirectorPayload = () => {
    const topic = (musicTopicInput.trim() || defaultMusicTopic).trim();
    const coldOpenSummary = scenes
      .slice(0, 3)
      .map((s) => s.matchedExcerpt || s.transcriptSnippet || s.cleanTitle || '')
      .filter(Boolean)
      .join(' ')
      .slice(0, 420);
    return {
      ...(projectSlug ? { projectSlug } : {}),
      projectTitle: topic,
      ...(musicEraNoteInput.trim() ? { eraEthnicityNote: musicEraNoteInput.trim() } : {}),
      ...(coldOpenSummary ? { coldOpenSummary } : {}),
      ...(chapterTitles.length > 0
        ? { chapterTitles: chapterTitles.slice(0, 10).map((c) => c.title).filter(Boolean) }
        : {}),
    };
  };

  const handleCopyMusicMasterPrompt = async () => {
    const payload = buildMusicDirectorPayload();
    if (!payload.projectTitle) {
      setMusicPromptError('Lütfen belgesel başlığını / konusunu girin.');
      return;
    }
    setMusicPromptCopying(true);
    setMusicPromptError(null);
    setMusicPromptCopiedMsg(null);
    try {
      const res = await compileMusicDirectorPromptApi(payload);
      const copied = await copyMusicText(res.prompt);
      if (copied) {
        setMusicPromptCopiedMsg(`Kopyalandı (~${res.estimatedPromptTokens} token · 0 Kota)`);
        notifySuccess('Müzik Promptu Kopyalandı', `~${res.estimatedPromptTokens} token · 0 Kota`);
        logAction('music_director_prompt_copied', `tokens=${res.estimatedPromptTokens}`);
      } else {
        setMusicPromptResult(res.prompt);
        setMusicPromptError('Panoya erişilemedi; prompt aşağıdaki alana yerleştirildi.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Müzik promptu derlenemedi.';
      setMusicPromptError(msg);
      notifyError('Müzik Promptu Hatası', msg);
    } finally {
      setMusicPromptCopying(false);
    }
  };

  const handleGenerateMusicPromptInStudio = async () => {
    const payload = buildMusicDirectorPayload();
    if (!payload.projectTitle) {
      setMusicPromptError('Lütfen belgesel başlığını / konusunu girin.');
      return;
    }
    musicPromptAbortRef.current?.abort();
    const ctrl = new AbortController();
    musicPromptAbortRef.current = ctrl;
    setMusicPromptGenerating(true);
    setMusicPromptError(null);
    setMusicPromptCopiedMsg(null);
    setMusicResultCopied(false);
    try {
      const res = await generateMusicPromptApi(payload, editorSettings, ctrl.signal);
      setMusicPromptResult(res.musicPromptText);
      setMusicPromptModelUsed(res.modelUsed);
      notifySuccess('Müzik Promptu Üretildi', res.modelUsed);
      logAction('music_director_generated', `model=${res.modelUsed}`);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Stüdyo içi müzik promptu üretilemedi.';
      setMusicPromptError(msg);
      notifyError('Müzik Promptu Üretim Hatası', msg);
    } finally {
      if (musicPromptAbortRef.current === ctrl) {
        musicPromptAbortRef.current = null;
      }
      setMusicPromptGenerating(false);
    }
  };

  // Project-Isolated Brand Config & Music + Shared Channel Logo (v4.9.1)
  const [brandHasLogo, setBrandHasLogo] = useState(false);
  const [brandLogoUrl, setBrandLogoUrl] = useState<string | null>(null);
  const [brandMusicPool, setBrandMusicPool] = useState<BrandMusicTrackInfo[]>([]);
  const [brandConfig, setBrandConfig] = useState<BrandPackagingConfig>({
    ...DEFAULT_BRAND_PACKAGING,
    musicEnabled: false,
    musicTracks: [],
  });
  const [isUploadingBrandLogo, setIsUploadingBrandLogo] = useState(false);
  const [isUploadingBrandMusic, setIsUploadingBrandMusic] = useState(false);
  const [brandActionError, setBrandActionError] = useState<string | null>(null);
  const [playingBrandMusicName, setPlayingBrandMusicName] = useState<string | null>(null);

  // v5.2.20: Keep Step3Export brandConfig.channelName synchronized with live projectChannelName edits
  useEffect(() => {
    const validLiveName = pickFirstRealCtaChannelName(projectChannelName);
    if (!validLiveName) return;
    setBrandConfig((prev) =>
      prev.channelName === validLiveName ? prev : { ...prev, channelName: validLiveName }
    );
  }, [projectChannelName]);

  // YouTube Engagement CTA Animations (default ON)
  const [localYoutubeCtaEnabled, setLocalYoutubeCtaEnabled] = useState<boolean>(
    studioDefaults?.youtubeCtaEnabled !== false
  );
  const youtubeCtaEnabled =
    typeof studioDefaults?.youtubeCtaEnabled === 'boolean'
      ? studioDefaults.youtubeCtaEnabled
      : localYoutubeCtaEnabled;

  const handleToggleYoutubeCta = () => {
    const next = !youtubeCtaEnabled;
    setLocalYoutubeCtaEnabled(next);
    onPatchStudioDefaults?.({ youtubeCtaEnabled: next });
  };

  // v4.2-E: Subtle Atmosphere FX & Local Dynamic Ambience Audio (UI defaults: subtle + true)
  const [localAtmosphereFxMode, setLocalAtmosphereFxMode] = useState<AtmosphereFxMode>(
    studioDefaults?.atmosphereFxMode ?? 'subtle'
  );
  const atmosphereFxMode: AtmosphereFxMode =
    studioDefaults?.atmosphereFxMode === 'off' ||
    studioDefaults?.atmosphereFxMode === 'subtle' ||
    studioDefaults?.atmosphereFxMode === 'vivid'
      ? studioDefaults.atmosphereFxMode
      : localAtmosphereFxMode;

  const handleChangeAtmosphereFxMode = (next: AtmosphereFxMode) => {
    setLocalAtmosphereFxMode(next);
    onPatchStudioDefaults?.({ atmosphereFxMode: next });
  };

  const [localAmbienceAudioEnabled, setLocalAmbienceAudioEnabled] = useState<boolean>(
    studioDefaults?.ambienceAudioEnabled !== false
  );
  const ambienceAudioEnabled =
    typeof studioDefaults?.ambienceAudioEnabled === 'boolean'
      ? studioDefaults.ambienceAudioEnabled
      : localAmbienceAudioEnabled;

  const handleToggleAmbienceAudio = () => {
    const next = !ambienceAudioEnabled;
    setLocalAmbienceAudioEnabled(next);
    onPatchStudioDefaults?.({ ambienceAudioEnabled: next });
  };

  const [ambienceStatus, setAmbienceStatus] = useState<AmbienceStatusResponse | null>(null);
  const ambienceReadyCount = ambienceStatus?.readyCount ?? 0;
  const ambienceTotalProfiles = ambienceStatus?.totalProfiles ?? 7;
  const ambienceReadyLabels = useMemo(
    () =>
      (ambienceStatus?.profiles || [])
        .filter((p) => p.ready)
        .map((p) => p.labelTr),
    [ambienceStatus]
  );

  // v4.3-D: Micro-SFX Transition Sounds (0 synthesis, real local files X/4)
  const [localMicroSfxEnabled, setLocalMicroSfxEnabled] = useState<boolean>(
    studioDefaults?.enableMicroSfx !== false
  );
  const enableMicroSfx =
    typeof studioDefaults?.enableMicroSfx === 'boolean'
      ? studioDefaults.enableMicroSfx
      : localMicroSfxEnabled;

  const handleToggleMicroSfx = () => {
    const next = !enableMicroSfx;
    setLocalMicroSfxEnabled(next);
    onPatchStudioDefaults?.({ enableMicroSfx: next });
  };

  const microSfxStatus = ambienceStatus?.microSfx ?? null;
  const microSfxReadyCount = microSfxStatus?.readyCount ?? 0;
  const microSfxTotalCategories = microSfxStatus?.totalCategories ?? 4;

  // v4.3-D: 2026 YouTube Visual Pacing / Monotony Radar (0 quota, read-only)
  const [pacingReport, setPacingReport] = useState<PacingRadarReport | null>(null);
  const [pacingAlertsOpen, setPacingAlertsOpen] = useState(false);

  useEffect(() => {
    if (!scenes || scenes.length === 0) {
      setPacingReport(null);
      return;
    }
    let cancelled = false;
    void analyzePacingRadarApi(scenes)
      .then((report) => {
        if (!cancelled) {
          setPacingReport(report);
        }
      })
      .catch(() => {
        // Non-blocking proactive radar
      });
    return () => {
      cancelled = true;
    };
  }, [scenes]);

  // Real Local Cinematic SFX Library (sfx-library/)
  const [sfxLibraryStatus, setSfxLibraryStatus] = useState<SfxLibraryStatusResponse | null>(null);
  const [sfxLibraryModalOpen, setSfxLibraryModalOpen] = useState(false);
  const [showRealSfxDetails, setShowRealSfxDetails] = useState(false);
  const [isRefreshingRealSfx, setIsRefreshingRealSfx] = useState(false);
  const [localRealSfxEnabled, setLocalRealSfxEnabled] = useState<boolean>(
    studioFlow?.enableRealSfx !== false
  );
  const [localRealSfxMasterDb, setLocalRealSfxMasterDb] = useState<number>(
    typeof studioFlow?.realSfxMasterDb === 'number' ? studioFlow.realSfxMasterDb : -14
  );
  const [playingRealSfxKey, setPlayingRealSfxKey] = useState<string | null>(null);

  const realSfxEnabled =
    typeof studioFlow?.enableRealSfx === 'boolean'
      ? studioFlow.enableRealSfx
      : localRealSfxEnabled;
  const realSfxMasterDb =
    typeof studioFlow?.realSfxMasterDb === 'number' &&
    Number.isFinite(studioFlow.realSfxMasterDb)
      ? studioFlow.realSfxMasterDb
      : localRealSfxMasterDb;

  const handleToggleRealSfx = (next: boolean) => {
    setLocalRealSfxEnabled(next);
    onToggleEnableRealSfx?.(next);
  };

  const handleChangeRealSfxDb = (nextDb: number) => {
    const clamped = Math.max(-24, Math.min(-6, Math.round(nextDb)));
    setLocalRealSfxMasterDb(clamped);
    onChangeRealSfxMasterDb?.(clamped);
  };

  const matchedRealSfxEvents = useMemo(
    () =>
      matchRealSfxForScenes(scenes, sfxLibraryStatus?.categories || [], {
        userDefaults: sfxLibraryStatus?.userDefaults,
        strictPlannedOnly: true,
      }),
    [scenes, sfxLibraryStatus]
  );

  // v5.1.2: Collect per-scene multi-SFX extra layers (`extraSfx`) for the Active SFX drawer
  const activeExtraSfxEntries = useMemo(() => {
    const out: Array<{
      key: string;
      sceneIndex: number;
      orderNumber: number;
      sceneTitle: string;
      startSec: number;
      extraIndex: number;
      relPath: string;
      label: string;
      volumeDb: number;
    }> = [];
    scenes.forEach((sc, sceneIndex) => {
      if (!Array.isArray(sc.extraSfx) || sc.extraSfx.length === 0) return;
      const orderNumber = sc.orderNumber ?? sceneIndex + 1;
      const sceneTitle = sc.cleanTitle || `Sahne #${orderNumber}`;
      const startSec = Number.isFinite(sc.startSec) ? sc.startSec : 0;
      sc.extraSfx.forEach((item, extraIndex) => {
        const cleanPath = String(item?.path || '').trim();
        if (!cleanPath) return;
        const baseName = cleanPath.split(/[\\/]/).pop() || cleanPath;
        const volDb =
          typeof item.volumeDb === 'number' && Number.isFinite(item.volumeDb)
            ? Math.max(-40, Math.min(0, Math.round(item.volumeDb)))
            : -18;
        out.push({
          key: `extra-${sceneIndex}-${extraIndex}-${cleanPath}`,
          sceneIndex,
          orderNumber,
          sceneTitle,
          startSec,
          extraIndex,
          relPath: cleanPath,
          label: (item.label && item.label.trim()) || baseName,
          volumeDb: volDb,
        });
      });
    });
    return out;
  }, [scenes]);

  const realSfxSummary = useMemo(
    () => summarizeRealSfxEvents(matchedRealSfxEvents, sfxLibraryStatus?.categories),
    [matchedRealSfxEvents, sfxLibraryStatus]
  );

  const realSfxReadyCats = sfxLibraryStatus?.readyCategories ?? 0;
  const realSfxTotalCats = sfxLibraryStatus?.totalCategories ?? 16;

  // v4.9.7: 0-Quota Pre-Render "4'lü Yeşil Işık" Health Summary (zero new buttons)
  const preRenderHealth = useMemo(() => {
    const activeIssues = (qaAuditReport?.issues || []).filter((it) => !it.dismissed);

    // 1. HTML Taşma
    const htmlOverflowCount = activeIssues.filter((it) => {
      const code = String((it as unknown as { issueCode?: string }).issueCode || '').toLowerCase();
      const src = String((it as unknown as { source?: string }).source || '').toLowerCase();
      const text = `${it.sceneTitle || ''} ${it.evidence || ''} ${it.visualObservation || ''} ${it.fixHint || ''}`.toLowerCase();
      return (
        src === 'local_html' ||
        code.includes('html') ||
        code.includes('overflow') ||
        /\b(overflow|safe-box|taşma|kırpıl|çarpış)/i.test(text)
      );
    }).length;

    // 2. Altyazı Senkron
    const subList =
      activeSubtitleSegments.length > 0 ? activeSubtitleSegments : transcriptSegments;
    let subtitleSyncIssues = 0;
    let prevStart = -1;
    for (const seg of subList) {
      const s = Number(seg.startSec);
      const e = Number(seg.endSec);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        subtitleSyncIssues += 1;
      } else if (prevStart >= 0 && s < prevStart - 0.15) {
        subtitleSyncIssues += 1;
      } else if (totalAudioDuration > 0 && e > totalAudioDuration + 2.5) {
        subtitleSyncIssues += 1;
      }
      if (Number.isFinite(s)) prevStart = Math.max(prevStart, s);
    }
    const subtitleSyncOk =
      !burnSubtitles
        ? true
        : subList.length > 0 && subtitleSyncIssues === 0;
    const subtitleSyncLabel = !burnSubtitles
      ? 'OK (Kapalı)'
      : subList.length === 0
        ? 'Uyarı (0 satır)'
        : subtitleSyncIssues === 0
          ? 'OK'
          : `${subtitleSyncIssues} uyarı`;

    // 3. SFX-Görsel (v5.2.4: Kullanıcı onaylı `sfxLocked: true` veya elle atanan `customSfx` çelişki sayılmaz)
    const approvedSfxOrderSet = new Set<number>();
    const sfxMismatchOrderSet = new Set<number>();
    for (const sc of scenes) {
      const hasUserCustomSfx = Boolean(sc.customSfx?.path && String(sc.customSfx.path).trim());
      if (sc.sfxLocked === true || hasUserCustomSfx) {
        approvedSfxOrderSet.add(sc.orderNumber);
        continue;
      }
      const check = detectSceneSfxVisualMismatch(sc, null, { ignoreUserCustomSfx: true });
      if (check.hasMismatch) {
        sfxMismatchOrderSet.add(sc.orderNumber);
      }
    }
    for (const it of activeIssues) {
      const code = String((it as unknown as { issueCode?: string }).issueCode || '').toLowerCase();
      if (code === 'local_sfx_visual_mismatch') {
        const orderNum = Number(it.orderNumber) || 0;
        if (approvedSfxOrderSet.has(orderNum)) continue;
        sfxMismatchOrderSet.add(orderNum);
      }
    }
    const sfxVisualMismatchCount = sfxMismatchOrderSet.size;

    // 4. Eksik Medya
    const missingMediaOrderSet = new Set<number>();
    for (const sc of scenes) {
      const hasFile = Boolean(sc.filename && sc.filename.trim());
      const hasClips = Array.isArray(sc.videoClips) && sc.videoClips.length > 0;
      const ms = sc.motionSpec as
        | { renderedPath?: string; customHtmlPath?: string; inlineHtml?: string; template?: string }
        | undefined;
      const hasMotion = Boolean(
        ms && (ms.renderedPath || ms.customHtmlPath || ms.inlineHtml || ms.template)
      );
      if (sc.mediaType === 'motion_graphic') {
        if (!hasMotion && !hasFile) missingMediaOrderSet.add(sc.orderNumber);
      } else if (sc.mediaType === 'stock_video' || sc.mediaType === 'ai_video') {
        if (!hasFile && !hasClips) missingMediaOrderSet.add(sc.orderNumber);
      } else {
        if (!hasFile && !hasClips) missingMediaOrderSet.add(sc.orderNumber);
      }
    }
    for (const it of activeIssues) {
      if (String(it.category || '').toLowerCase() === 'missing_media') {
        missingMediaOrderSet.add(Number(it.orderNumber) || 0);
      }
    }
    const missingMediaCount = missingMediaOrderSet.size;

    return {
      htmlOverflowCount,
      subtitleSyncOk,
      subtitleSyncLabel,
      sfxVisualMismatchCount,
      missingMediaCount,
    };
  }, [qaAuditReport, activeSubtitleSegments, transcriptSegments, totalAudioDuration, burnSubtitles, scenes]);

  const handleRefreshAndAutoPlaceRealSfx = async () => {
    setIsRefreshingRealSfx(true);
    try {
      const [latest, latestAmbience] = await Promise.all([
        fetchSfxLibraryStatus(),
        fetchAmbienceStatus().catch(() => null),
      ]);
      setSfxLibraryStatus(latest);
      if (latestAmbience) {
        setAmbienceStatus(latestAmbience);
      } else if (latest.ambienceStatus) {
        setAmbienceStatus(latest.ambienceStatus);
      }
      if (latest.readyCategories > 0) {
        handleToggleRealSfx(true);
        setShowRealSfxDetails(true);
      } else {
        setSfxLibraryModalOpen(true);
      }
    } catch {
      // ignore transient error
    } finally {
      setIsRefreshingRealSfx(false);
    }
  };

  const handlePreviewRealSfxEvent = (
    key: string,
    ev: { categoryId: string; fileName?: string; relPath?: string; previewUrl?: string }
  ) => {
    if (realSfxAudioRef.current) {
      realSfxAudioRef.current.pause();
      realSfxAudioRef.current = null;
    }
    const fallbackRel = ev.relPath || (ev.fileName ? `${ev.categoryId}/${ev.fileName}` : '');
    const resolvedUrl = ev.previewUrl || (fallbackRel ? getSfxPreviewUrl(fallbackRel) : '');
    if (playingRealSfxKey === key || !resolvedUrl) {
      setPlayingRealSfxKey(null);
      return;
    }
    const audio = new Audio(resolvedUrl);
    audio.onended = () => setPlayingRealSfxKey((p) => (p === key ? null : p));
    audio.onerror = () => setPlayingRealSfxKey((p) => (p === key ? null : p));
    realSfxAudioRef.current = audio;
    setPlayingRealSfxKey(key);
    void audio.play().catch(() => setPlayingRealSfxKey(null));
  };

  // v5.0.7: Step3Export Aktif SFX çekmecesinden tek-tıkla sahneyi sustur + timeline.json'a atomik kaydet
  const handleMuteRealSfxScene = useCallback(
    async (sceneIndex: number, orderNumber?: number) => {
      if (realSfxAudioRef.current) {
        realSfxAudioRef.current.pause();
        realSfxAudioRef.current = null;
        setPlayingRealSfxKey(null);
      }
      onSceneUpdated?.(sceneIndex, {
        muteAutoSfx: true,
        sfxLocked: true,
        customSfx: null,
      });

      const slug = projectSlug.trim();
      if (!slug) return;
      try {
        const loaded = await loadProjectTimeline(slug);
        const doc = (loaded?.timeline && typeof loaded.timeline === 'object'
          ? { ...(loaded.timeline as Record<string, unknown>) }
          : null) as Record<string, unknown> | null;
        if (!doc || !Array.isArray(doc.scenes)) return;
        const nextScenes = (doc.scenes as Array<Record<string, unknown>>).map((sc, idx) => {
          const matchesTarget =
            idx === sceneIndex ||
            (typeof orderNumber === 'number' && sc?.orderNumber === orderNumber);
          if (!matchesTarget) return sc;
          return {
            ...sc,
            muteAutoSfx: true,
            sfxLocked: true,
            customSfx: null,
          };
        });
        doc.scenes = nextScenes;
        if (doc.realSfxConfig && typeof doc.realSfxConfig === 'object') {
          const rsc = { ...(doc.realSfxConfig as Record<string, unknown>) };
          if (Array.isArray(rsc.events)) {
            rsc.events = rsc.events.filter((item) => {
              if (!item || typeof item !== 'object') return false;
              const obj = item as Record<string, unknown>;
              if (obj.sceneIndex === sceneIndex) return false;
              if (typeof orderNumber === 'number' && obj.orderNumber === orderNumber) return false;
              return true;
            });
          }
          doc.realSfxConfig = rsc;
        }
        await saveProjectTimeline(slug, {
          timeline: doc as unknown as Parameters<typeof saveProjectTimeline>[1]['timeline'],
        });
      } catch {
        // State is already updated in memory; silent fallback
      }
    },
    [onSceneUpdated, projectSlug]
  );

  // v5.1.2: Step3Export Aktif SFX çekmecesinden ek ses katmanını (extraSfx) tek-tıkla çıkar + kaydet
  const handleRemoveExtraSfxFromScene = useCallback(
    async (sceneIndex: number, extraIndex: number, orderNumber?: number) => {
      if (realSfxAudioRef.current) {
        realSfxAudioRef.current.pause();
        realSfxAudioRef.current = null;
        setPlayingRealSfxKey(null);
      }
      const targetSc = scenes[sceneIndex];
      const nextExtra = Array.isArray(targetSc?.extraSfx)
        ? targetSc.extraSfx.filter((_, idx) => idx !== extraIndex)
        : [];
      onSceneUpdated?.(sceneIndex, {
        extraSfx: nextExtra,
      });

      const slug = projectSlug.trim();
      if (!slug) return;
      try {
        const loaded = await loadProjectTimeline(slug);
        const doc = (loaded?.timeline && typeof loaded.timeline === 'object'
          ? { ...(loaded.timeline as Record<string, unknown>) }
          : null) as Record<string, unknown> | null;
        if (!doc || !Array.isArray(doc.scenes)) return;
        const nextScenes = (doc.scenes as Array<Record<string, unknown>>).map((sc, idx) => {
          const matchesTarget =
            idx === sceneIndex ||
            (typeof orderNumber === 'number' && sc?.orderNumber === orderNumber);
          if (!matchesTarget) return sc;
          const prevList = Array.isArray(sc.extraSfx) ? sc.extraSfx : [];
          const filtered = prevList.filter((_, eIdx) => eIdx !== extraIndex);
          const updated = { ...sc };
          if (filtered.length > 0) {
            updated.extraSfx = filtered;
          } else {
            delete updated.extraSfx;
          }
          return updated;
        });
        doc.scenes = nextScenes;
        await saveProjectTimeline(slug, {
          timeline: doc as unknown as Parameters<typeof saveProjectTimeline>[1]['timeline'],
        });
      } catch {
        // State is already updated in memory; silent fallback
      }
    },
    [scenes, onSceneUpdated, projectSlug]
  );

  useEffect(() => {
    if (projectSlug) {
      setActiveRenderSlug(projectSlug);
    }
  }, [projectSlug]);

  const stopRenderPolling = () => {
    if (renderPollRef.current !== null) {
      window.clearInterval(renderPollRef.current);
      renderPollRef.current = null;
    }
  };

  const updateFinalRenderJob = (nextJob: FinalRenderJobStatus | null) => {
    setFinalRenderJob(nextJob);
    onRenderJobStateChange?.(nextJob);
  };

  const startRenderPolling = (slug: string) => {
    stopRenderPolling();
    const pollOnce = async () => {
      try {
        const res = await fetchFinalRenderStatus(slug);
        updateFinalRenderJob(res.job);
        if (
          res.job.status === 'done' ||
          res.job.status === 'error' ||
          res.job.status === 'paused' ||
          res.job.status === 'cancelled'
        ) {
          stopRenderPolling();
          if (res.job.status === 'done' || res.job.status === 'error') {
            const sig = `${res.job.projectSlug}:${res.job.status}:${res.job.finishedAt || ''}`;
            if (lastNotifiedRenderSigRef.current !== sig) {
              lastNotifiedRenderSigRef.current = sig;
              if (res.job.status === 'done') {
                notifySuccess(
                  'Final Render tamamlandı!',
                  res.job.outputFile
                    ? `Çıktı hazır: ${res.job.outputFile}`
                    : 'Belgesel videonuz başarıyla dışa aktarıldı.'
                );
              } else {
                notifyError(
                  'Final Render hatası',
                  res.job.error || 'Render işlemi hata ile sonlandı.'
                );
              }
            }
          }
          if (res.job.status === 'error' && res.job.error) {
            setFinalRenderError(res.job.error);
          }
        }
      } catch {
        // Keep polling on transient network hiccup
      }
    };
    renderPollRef.current = window.setInterval(() => {
      void pollOnce();
    }, 2000);
  };

  useEffect(() => {
    let active = true;
    void fetchSfxLibraryStatus()
      .then((status) => {
        if (!active) return;
        setSfxLibraryStatus(status);
        if (status.ambienceStatus) {
          setAmbienceStatus(status.ambienceStatus);
        }
      })
      .catch(() => undefined);
    void fetchAmbienceStatus()
      .then((amb) => {
        if (active) setAmbienceStatus(amb);
      })
      .catch(() => undefined);
    // v4.9.1 Project Isolation: immediately reset ALL project-scoped brand & BGM state on project switch
    if (brandMusicAudioRef.current) {
      brandMusicAudioRef.current.pause();
      brandMusicAudioRef.current = null;
    }
    setPlayingBrandMusicName(null);
    setBrandActionError(null);
    setBrandMusicPool([]);
    setBrandConfig({
      ...DEFAULT_BRAND_PACKAGING,
      musicEnabled: false,
      musicTracks: [],
    });
    brandAutoInitDoneRef.current = false;

    const cleanSlug = (projectSlug || '').trim();

    void Promise.all([
      fetchBrandStatus(cleanSlug || undefined).catch(() => null),
      cleanSlug ? loadProjectTimeline(cleanSlug).catch(() => null) : Promise.resolve(null),
    ]).then(([status, projTimelineRes]) => {
      if (!active) return;

      // Legacy fallback: only when projects/<slug>/brand_config.json does not exist yet
      const extractLegacyProjectTimelineMusic = (
        tl: Record<string, unknown> | null | undefined,
        slug: string,
        allowedPoolNames: Set<string>
      ): { tracks: string[]; explicitMusicEnabled?: boolean } => {
        if (!tl || typeof tl !== 'object') return { tracks: [] };
        const bp =
          tl.brandPackaging && typeof tl.brandPackaging === 'object'
            ? (tl.brandPackaging as Record<string, unknown>)
            : null;
        const explicitMusicEnabled =
          typeof bp?.musicEnabled === 'boolean' ? bp.musicEnabled : undefined;
        const rawCandidates: string[] = [];
        if (bp && Array.isArray(bp.musicTracks)) {
          for (const item of bp.musicTracks) {
            if (typeof item === 'string' && item.trim()) rawCandidates.push(item.trim());
          }
        }
        if (rawCandidates.length === 0) {
          for (const key of ['selectedMusic', 'musicTrack'] as const) {
            const val = tl[key];
            if (typeof val === 'string' && val.trim() && val.trim().toLowerCase() !== 'none') {
              rawCandidates.push(val.trim());
            }
          }
        }
        const safeTracks: string[] = [];
        for (const raw of rawCandidates) {
          const norm = raw.replace(/\\/g, '/');
          const projMatch = norm.match(/(?:^|\/)projects\/([^/]+)\//i);
          if (projMatch && slug && projMatch[1].toLowerCase() !== slug.toLowerCase()) {
            continue;
          }
          const base = norm.split('/').pop()?.trim() || '';
          if (base && allowedPoolNames.has(base) && !safeTracks.includes(base)) {
            safeTracks.push(base);
          }
        }
        return { tracks: safeTracks, explicitMusicEnabled };
      };

      if (status) {
        const poolTracks = status.musicTracks || [];
        const poolNames = new Set(poolTracks.map((t) => t.filename));
        setBrandHasLogo(status.hasLogo);
        setBrandLogoUrl(status.logoUrl);
        onProjectBrandLogoUrlChange?.(status.hasLogo ? status.logoUrl : null);
        setBrandMusicPool(poolTracks);

        if (status.defaults) {
          let resolvedMusicTracks = (status.defaults.musicTracks || []).filter((n) =>
            poolNames.has(n)
          );
          let resolvedMusicEnabled =
            poolTracks.length > 0 && resolvedMusicTracks.length > 0
              ? Boolean(status.defaults.musicEnabled)
              : false;

          if (!status.hasProjectBrandConfig && resolvedMusicTracks.length === 0 && poolTracks.length > 0) {
            const projectTimeline = (projTimelineRes?.timeline ?? null) as Record<
              string,
              unknown
            > | null;
            const legacy = extractLegacyProjectTimelineMusic(projectTimeline, cleanSlug, poolNames);
            if (legacy.tracks.length > 0) {
              resolvedMusicTracks = legacy.tracks;
              resolvedMusicEnabled =
                legacy.explicitMusicEnabled !== undefined ? legacy.explicitMusicEnabled : true;
            }
          }

          const resolvedBrandChannel = pickFirstRealCtaChannelName(
            status.channelName,
            status.defaults.channelName,
            studioDefaults?.channelName
          );
          const nextResolved: BrandPackagingConfig = {
            ...DEFAULT_BRAND_PACKAGING,
            ...status.defaults,
            ...(resolvedBrandChannel ? { channelName: resolvedBrandChannel } : {}),
            introPlacement:
              status.defaults.introPlacement === 'start' ? 'start' : 'after_hook',
            chapterPauseSec:
              typeof status.defaults.chapterPauseSec === 'number' &&
              Number.isFinite(status.defaults.chapterPauseSec)
                ? Math.round(Math.max(0, Math.min(5, status.defaults.chapterPauseSec)) * 10) / 10
                : 3,
            musicTracks: resolvedMusicTracks,
            musicEnabled: resolvedMusicEnabled,
          };
          if (!resolvedBrandChannel) {
            delete nextResolved.channelName;
          }
          setBrandConfig(nextResolved);
          onProjectBrandConfigChange?.(nextResolved);

          if (!brandAutoInitDoneRef.current) {
            brandAutoInitDoneRef.current = true;
            const introOn = nextResolved.introEnabled;
            const outroOn = nextResolved.outroEnabled;
            const musicOn = nextResolved.musicEnabled;
            const logoReady = !(introOn || outroOn) || status.hasLogo;
            const musicReady = !musicOn || resolvedMusicTracks.length > 0;
            setBrandSectionOpen(!(logoReady && musicReady));
          }
        }
      }
    });
    if (projectSlug) {
      void fetchFinalRenderStatus(projectSlug)
        .then((res) => {
          if (!active) return;
          updateFinalRenderJob(res.job);
          if (res.job.status === 'running') {
            startRenderPolling(projectSlug);
          }
        })
        .catch(() => undefined);
      void fetchQualityAuditState(projectSlug)
        .then((res) => {
          if (!active) return;
          setQaAuditReport(res.report);
        })
        .catch(() => undefined);
    } else {
      setQaAuditReport(null);
    }
    const handleSfxDefaultsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ userDefaults?: Record<string, number> }>).detail;
      if (detail?.userDefaults && typeof detail.userDefaults === 'object') {
        const nextDefaults = detail.userDefaults;
        setSfxLibraryStatus((prev) =>
          prev ? { ...prev, userDefaults: nextDefaults } : prev
        );
      } else {
        void fetchUserSfxDefaults()
          .then((defaults) => {
            if (!active || !defaults || typeof defaults !== 'object') return;
            setSfxLibraryStatus((prev) =>
              prev ? { ...prev, userDefaults: defaults } : prev
            );
          })
          .catch(() => undefined);
      }
      void fetchSfxLibraryStatus()
        .then((status) => {
          if (active) setSfxLibraryStatus(status);
        })
        .catch(() => undefined);
    };
    window.addEventListener('belgesel:sfx-defaults-changed', handleSfxDefaultsChanged);

    return () => {
      active = false;
      window.removeEventListener('belgesel:sfx-defaults-changed', handleSfxDefaultsChanged);
      stopRenderPolling();
      if (trailerPollRef.current !== null) {
        window.clearInterval(trailerPollRef.current);
        trailerPollRef.current = null;
      }
      if (brandMusicAudioRef.current) {
        brandMusicAudioRef.current.pause();
        brandMusicAudioRef.current = null;
      }
      if (realSfxAudioRef.current) {
        realSfxAudioRef.current.pause();
        realSfxAudioRef.current = null;
      }
    };
  }, [projectSlug]);

  // v5.2.10: Load & poll project-isolated 60s Trailer plan + render status
  const stopTrailerPolling = useCallback(() => {
    if (trailerPollRef.current !== null) {
      window.clearInterval(trailerPollRef.current);
      trailerPollRef.current = null;
    }
  }, []);

  const startTrailerPolling = useCallback(
    (slug: string) => {
      stopTrailerPolling();
      const pollOnce = async () => {
        try {
          const res = await fetchTrailerRenderStatusApi(slug);
          setTrailerJob(res.job);
          if (res.job.status === 'done' || res.job.status === 'error') {
            stopTrailerPolling();
            const sig = `${res.job.projectSlug}:${res.job.status}:${res.job.finishedAt || ''}`;
            if (lastNotifiedTrailerSigRef.current !== sig) {
              lastNotifiedTrailerSigRef.current = sig;
              if (res.job.status === 'done') {
                notifySuccess(
                  '60sn Fragman (Trailer) hazır!',
                  res.job.outputFile
                    ? `Çıktı: ${res.job.outputFile}`
                    : 'Fragman MP4 başarıyla oluşturuldu.'
                );
              } else {
                notifyError(
                  'Fragman Render hatası',
                  res.job.error || 'Fragman render işlemi hata ile sonlandı.'
                );
              }
            }
            if (res.job.status === 'error' && res.job.error) {
              setTrailerRenderError(res.job.error);
            }
          }
        } catch {
          // keep polling on transient hiccup
        }
      };
      trailerPollRef.current = window.setInterval(() => {
        void pollOnce();
      }, 1500);
    },
    [stopTrailerPolling]
  );

  useEffect(() => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    stopTrailerPolling();
    setTrailerPlanError(null);
    setTrailerRenderError(null);
    if (!slug) {
      setTrailerPlan(null);
      setTrailerJob(null);
      return;
    }
    let active = true;
    void Promise.all([
      fetchTrailerPlanApi(slug).catch(() => null),
      fetchTrailerRenderStatusApi(slug).catch(() => null),
    ]).then(([planRes, statusRes]) => {
      if (!active) return;
      if (planRes?.plan) {
        setTrailerPlan(planRes.plan);
        setTrailerSectionOpen(true);
      } else {
        setTrailerPlan(null);
      }
      if (statusRes?.job) {
        setTrailerJob(statusRes.job);
        if (statusRes.job.videoUrl || statusRes.job.status === 'running') {
          setTrailerSectionOpen(true);
        }
        if (statusRes.job.status === 'running') {
          startTrailerPolling(slug);
        }
      } else {
        setTrailerJob(null);
      }
    });
    return () => {
      active = false;
      stopTrailerPolling();
    };
  }, [activeRenderSlug, projectSlug, startTrailerPolling, stopTrailerPolling]);

  useEffect(() => {
    if (!qaAuditRefreshNonce) return;
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug) return;
    let active = true;
    void fetchQualityAuditState(slug)
      .then((res) => {
        if (active) setQaAuditReport(res.report);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [qaAuditRefreshNonce, activeRenderSlug, projectSlug]);

  useEffect(() => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug) {
      setDiskAudioProbe({ checked: false, exists: false, filename: null, sizeBytes: 0 });
      return;
    }
    let active = true;
    const requested = audioFileName.trim();
    const qs = requested ? `?probe=1&file=${encodeURIComponent(requested)}` : '?probe=1';
    void fetch(`/api/projects/${encodeURIComponent(slug)}/audio${qs}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { exists: false, filename: null, sizeBytes: 0 }))
      .then((data: { exists?: boolean; filename?: string | null; sizeBytes?: number }) => {
        if (!active) return;
        const exists =
          data?.exists === true && typeof data.filename === 'string' && data.filename.length > 0;
        setDiskAudioProbe({
          checked: true,
          exists,
          filename: exists ? data.filename || null : null,
          sizeBytes: typeof data?.sizeBytes === 'number' ? data.sizeBytes : 0,
        });
        if (exists && data.filename && !audioFileName.trim()) {
          onChangeAudioFileName(data.filename);
        }
      })
      .catch(() => {
        if (!active) return;
        setDiskAudioProbe({ checked: true, exists: false, filename: null, sizeBytes: 0 });
      });
    return () => {
      active = false;
    };
  }, [activeRenderSlug, projectSlug, audioFileName, audioFile, onChangeAudioFileName]);

  useEffect(() => {
    if (finalRenderJob?.logs && finalRenderJob.logs.length > 0) {
      renderLogEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [finalRenderJob?.logs?.length]);

  // Brand Logo (shared) / Project-Isolated Intro-Outro & Background Music handlers (v4.9.1)
  const updateBrandConfig = (patch: Partial<BrandPackagingConfig>) => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    setBrandConfig((prev) => {
      const next = { ...prev, ...patch };
      if (slug) {
        // Persist 100% isolated inside projects/<slug>/brand_config.json (never leaks across projects!)
        void saveBrandConfig(next, slug).catch(() => undefined);
      } else {
        const { musicTracks: _omitTracks, ...globalSafePatch } = next;
        void saveBrandConfig({ ...globalSafePatch, musicEnabled: false, musicTracks: [] }).catch(
          () => undefined
        );
      }
      onProjectBrandConfigChange?.(next);
      return next;
    });
  };

  const orderedBrandMusicTracks = useMemo(() => {
    const byName = new Map(brandMusicPool.map((t) => [t.filename, t]));
    const ordered: BrandMusicTrackInfo[] = [];
    const seen = new Set<string>();
    for (const rawName of brandConfig.musicTracks || []) {
      const found = byName.get(rawName);
      if (found && !seen.has(found.filename)) {
        ordered.push(found);
        seen.add(found.filename);
      }
    }
    for (const track of brandMusicPool) {
      if (!seen.has(track.filename)) {
        ordered.push(track);
        seen.add(track.filename);
      }
    }
    return ordered;
  }, [brandMusicPool, brandConfig.musicTracks]);

  const activeBrandMusicNames = useMemo(() => {
    const poolSet = new Set(brandMusicPool.map((t) => t.filename));
    return (brandConfig.musicTracks || []).filter((name) => poolSet.has(name));
  }, [brandMusicPool, brandConfig.musicTracks]);

  const handleUploadBrandLogoFile = async (file: File) => {
    setBrandActionError(null);
    setIsUploadingBrandLogo(true);
    try {
      const slug = (activeRenderSlug || projectSlug || '').trim();
      const res = await uploadBrandLogo(file, slug || undefined);
      setBrandHasLogo(res.hasLogo);
      setBrandLogoUrl(res.logoUrl);
      onProjectBrandLogoUrlChange?.(res.hasLogo ? res.logoUrl : null);
      const autoIntro =
        typeof res.defaults?.introEnabled === 'boolean' ? res.defaults.introEnabled : true;
      const autoOutro =
        typeof res.defaults?.outroEnabled === 'boolean' ? res.defaults.outroEnabled : true;
      setBrandConfig((prev) => {
        const next: BrandPackagingConfig = {
          ...prev,
          ...(res.defaults || {}),
          introEnabled: autoIntro,
          outroEnabled: autoOutro,
          // Preserve this project's isolated music selection
          musicTracks: prev.musicTracks,
          musicEnabled: prev.musicEnabled,
        };
        onProjectBrandConfigChange?.(next);
        return next;
      });
    } catch (err) {
      setBrandActionError(err instanceof Error ? err.message : 'Kanal logosu yüklenemedi.');
    } finally {
      setIsUploadingBrandLogo(false);
    }
  };

  const handleUploadBrandMusicFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setBrandActionError(null);
    setIsUploadingBrandMusic(true);
    try {
      const slug =
        (activeRenderSlug || projectSlug || '').trim() ||
        (onEnsureProjectSlug ? (await onEnsureProjectSlug()).trim() : '');
      if (!slug) {
        throw new Error('Fon müziği yüklemek için önce bir proje oluşturulmalıdır.');
      }
      if (!activeRenderSlug) {
        setActiveRenderSlug(slug);
      }
      const addedTracks: BrandMusicTrackInfo[] = [];
      let latestDefaults: Partial<BrandPackagingConfig> | undefined;
      for (const f of list) {
        const res = await uploadBrandMusic(f, slug);
        addedTracks.push(res.track);
        if (res.defaults) latestDefaults = res.defaults;
      }
      if (addedTracks.length > 0) {
        setBrandMusicPool((prev) => {
          const existing = new Set(prev.map((t) => t.filename));
          return [...prev, ...addedTracks.filter((t) => !existing.has(t.filename))];
        });
        setBrandConfig((prev) => {
          const existingSelected = new Set(prev.musicTracks || []);
          const nextTracks = [
            ...(prev.musicTracks || []),
            ...addedTracks.map((t) => t.filename).filter((n) => !existingSelected.has(n)),
          ];
          const next: BrandPackagingConfig = {
            ...prev,
            ...(latestDefaults || {}),
            musicEnabled: true,
            musicTracks: nextTracks,
          };
          void saveBrandConfig(next, slug).catch(() => undefined);
          onProjectBrandConfigChange?.(next);
          return next;
        });
      }
    } catch (err) {
      setBrandActionError(err instanceof Error ? err.message : 'Fon müziği yüklenemedi.');
    } finally {
      setIsUploadingBrandMusic(false);
    }
  };

  const handleDeleteBrandMusicTrack = async (filename: string) => {
    setBrandActionError(null);
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug) {
      setBrandActionError('Fon müziği silmek için aktif proje bulunamadı.');
      return;
    }
    if (playingBrandMusicName === filename && brandMusicAudioRef.current) {
      brandMusicAudioRef.current.pause();
      brandMusicAudioRef.current = null;
      setPlayingBrandMusicName(null);
    }
    try {
      const res = await deleteBrandMusic(filename, slug);
      setBrandMusicPool((prev) => prev.filter((t) => t.filename !== filename));
      const nextTracks = (brandConfig.musicTracks || []).filter((n) => n !== filename);
      updateBrandConfig({
        ...(res.defaults || {}),
        musicTracks: nextTracks,
        ...(nextTracks.length === 0 ? { musicEnabled: false } : {}),
      });
    } catch (err) {
      setBrandActionError(err instanceof Error ? err.message : 'Fon müziği silinemedi.');
    }
  };

  const handleToggleBrandMusicTrack = (filename: string) => {
    const current = activeBrandMusicNames;
    if (current.includes(filename)) {
      updateBrandConfig({ musicTracks: current.filter((n) => n !== filename) });
    } else {
      updateBrandConfig({ musicTracks: [...current, filename], musicEnabled: true });
    }
  };

  const handleMoveBrandMusicTrack = (filename: string, delta: -1 | 1) => {
    const current = [...activeBrandMusicNames];
    const idx = current.indexOf(filename);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= current.length) return;
    const [moved] = current.splice(idx, 1);
    current.splice(target, 0, moved);
    updateBrandConfig({ musicTracks: current });
  };

  const handlePreviewBrandMusic = (track: BrandMusicTrackInfo) => {
    if (brandMusicAudioRef.current) {
      brandMusicAudioRef.current.pause();
      brandMusicAudioRef.current = null;
    }
    if (playingBrandMusicName === track.filename) {
      setPlayingBrandMusicName(null);
      return;
    }
    const audio = new Audio(track.url);
    audio.onended = () => setPlayingBrandMusicName((p) => (p === track.filename ? null : p));
    audio.onerror = () => setPlayingBrandMusicName((p) => (p === track.filename ? null : p));
    brandMusicAudioRef.current = audio;
    setPlayingBrandMusicName(track.filename);
    void audio.play().catch(() => setPlayingBrandMusicName(null));
  };

  const effectiveIntroPlacement: 'after_hook' | 'start' =
    brandConfig.introPlacement === 'start' ? 'start' : 'after_hook';

  const effectiveChapterPauseSec: number =
    typeof brandConfig.chapterPauseSec === 'number' && Number.isFinite(brandConfig.chapterPauseSec)
      ? Math.round(Math.max(0, Math.min(5, brandConfig.chapterPauseSec)) * 10) / 10
      : 3;

  const brandEnvelopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (brandConfig.introEnabled) {
      if (effectiveIntroPlacement === 'after_hook') {
        parts.push(`Kanca → Intro ${brandConfig.introSec}s Full Ses`);
      } else {
        parts.push(`0–${brandConfig.introSec}s Full Ses`);
      }
    }
    parts.push(`Anlatım ${brandConfig.musicDuckDb} dB`);
    if (effectiveChapterPauseSec > 0) {
      parts.push(`Bölüm Nefesi ${effectiveChapterPauseSec}s`);
    }
    if (brandConfig.outroEnabled) {
      parts.push(`Son ${brandConfig.outroSec}s Full Ses + Fade Out`);
    } else {
      parts.push('Son 2.5s Fade Out');
    }
    return parts.join(' → ');
  }, [
    brandConfig.introEnabled,
    brandConfig.introSec,
    effectiveIntroPlacement,
    effectiveChapterPauseSec,
    brandConfig.musicDuckDb,
    brandConfig.outroEnabled,
    brandConfig.outroSec,
  ]);

  // Kinetic & classic subtitle calculations
  const isUsingSelective =
    subtitleSourceMode === 'selective' && selectiveSubtitles.length > 0;
  const effectiveSelectiveForKinetic = useMemo(
    () => (burnSubtitles && isUsingSelective ? selectiveSubtitles : undefined),
    [burnSubtitles, isUsingSelective, selectiveSubtitles]
  );

  const kineticSourceSegments = useMemo(
    () => (transcriptSegments.length > 0 ? transcriptSegments : activeSubtitleSegments),
    [transcriptSegments, activeSubtitleSegments]
  );

  const kineticTimingMeta = useMemo(
    () => extractTimedWordsFromSegments(kineticSourceSegments),
    [kineticSourceSegments]
  );

  const kineticHighlightCandidates = useMemo(() => {
    if (kineticSourceSegments.length === 0) return [];
    return getKineticHighlightCandidates(kineticSourceSegments, {
      scenes,
      chapterTitles,
      highlightSelection: kineticHighlightSelection,
      selectiveSubtitles: effectiveSelectiveForKinetic,
    });
  }, [
    kineticSourceSegments,
    scenes,
    chapterTitles,
    kineticHighlightSelection,
    effectiveSelectiveForKinetic,
  ]);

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

  const kineticHighlightOverrideCount = useMemo(
    () => Object.keys(kineticHighlightSelection || {}).length,
    [kineticHighlightSelection]
  );

  const visibleKineticCandidates = useMemo(() => {
    if (showAllShortCompleteSentences) return kineticHighlightCandidates;
    return kineticHighlightCandidates.filter(
      (c) => c.isSelected || c.isAutoSelected || kineticHighlightSelection[c.key] !== undefined
    );
  }, [kineticHighlightCandidates, showAllShortCompleteSentences, kineticHighlightSelection]);

  const handleToggleKineticHighlight = (key: string, nextChecked: boolean) => {
    if (!onChangeKineticHighlightSelection) return;
    onChangeKineticHighlightSelection({
      ...(kineticHighlightSelection || {}),
      [key]: nextChecked,
    });
  };

  const handleResetKineticHighlights = () => {
    onChangeKineticHighlightSelection?.({});
  };

  const kineticAssStr = useMemo(
    () => (kineticCueGroups.length > 0 ? generateKineticAss(kineticCueGroups) : ''),
    [kineticCueGroups]
  );

  const hasSubtitlesAvailable = activeSubtitleSegments.length > 0;
  const hasKineticAvailable = kineticSourceSegments.length > 0;
  const effectiveKineticSubtitles =
    kineticSubtitleMode !== 'off' && hasKineticAssDialogueEvents(kineticAssStr);
  const effectiveBurnSubtitles = burnSubtitles && hasSubtitlesAvailable;
  const hasChaptersAvailable = chapterTitles.length > 0;
  const effectiveBurnChapters = burnChapterTitles && hasChaptersAvailable;
  const { fadeInMs: chFadeInMs, fadeOutMs: chFadeOutMs } = getChapterFadeTiming(chapterTitleStyle);

  const safeSubtitleSyncOffsetSec = clampSubtitleSyncOffsetSec(subtitleSyncOffsetSec);

  const formatSyncPreviewTs = (sec: number): string => {
    const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const totalCs = Math.round(safe * 100);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  };

  const syncPreviewSampleRawSec =
    kineticCueGroups[0]?.startSec ??
    activeSubtitleSegments[0]?.startSec ??
    10.0;
  const syncPreviewSampleShiftedSec = applySubtitleSyncOffsetSec(
    syncPreviewSampleRawSec,
    safeSubtitleSyncOffsetSec,
    totalAudioDuration > 0 ? totalAudioDuration : undefined
  );

  const subtitlesSrtStr = useMemo(
    () => (hasSubtitlesAvailable ? segmentsToSrt(activeSubtitleSegments) : ''),
    [hasSubtitlesAvailable, activeSubtitleSegments]
  );

  const chaptersAssStr = useMemo(
    () => (effectiveBurnChapters ? generateChaptersAss(chapterTitles, chapterTitleStyle) : ''),
    [effectiveBurnChapters, chapterTitles, chapterTitleStyle]
  );

  // Chapter list editing handlers
  const handleQuickAddChapter = () => {
    const nextIdx = chapterTitles.length + 1;
    const startSec =
      chapterTitles.length > 0
        ? Math.min(
            Math.max(0, totalAudioDuration - 5),
            Math.round(chapterTitles[chapterTitles.length - 1].startSec + 60)
          )
        : 0;
    const added: ChapterTitleEntry = {
      id: `chapter_step3_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      startSec,
      durationSec: chapterTitleStyle.defaultDurationSec,
      eyebrow: `BÖLÜM ${nextIdx}`,
      title: `Bölüm ${nextIdx}`,
    };
    onChangeChapterTitles(sortChaptersByStartSec([...chapterTitles, added]));
    onToggleChapterTitles(true);
    setShowChapterPanel(true);
    setShowChapterListEditor(true);
  };

  const handleAddIntroChapter = () => {
    const added: ChapterTitleEntry = {
      id: `chapter_step3_intro_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      startSec: 0,
      durationSec: chapterTitleStyle.defaultDurationSec,
      eyebrow: 'BÖLÜM 1',
      title: 'Giriş',
    };
    onChangeChapterTitles(renumberChapterEyebrows([added, ...chapterTitles]));
    onToggleChapterTitles(true);
    setShowChapterPanel(true);
    setShowChapterListEditor(true);
  };

  const handleSortChaptersByTime = () => {
    onChangeChapterTitles(sortChaptersByStartSec(chapterTitles));
    setChapterTimeDrafts({});
  };

  const handleMoveChapter = (fromIndex: number, toIndex: number) => {
    onChangeChapterTitles(moveChapterInList(chapterTitles, fromIndex, toIndex));
  };

  const handleDropChapterOnId = (targetId: string) => {
    if (!draggedChapterId || draggedChapterId === targetId) {
      setDraggedChapterId(null);
      setDragOverChapterId(null);
      return;
    }
    const fromIdx = chapterTitles.findIndex((c) => c.id === draggedChapterId);
    const toIdx = chapterTitles.findIndex((c) => c.id === targetId);
    onChangeChapterTitles(moveChapterInList(chapterTitles, fromIdx, toIdx));
    setDraggedChapterId(null);
    setDragOverChapterId(null);
  };

  const parseChapterTimeInput = (raw: string): number | null => {
    const cleaned = raw.trim().replace(',', '.');
    if (!cleaned) return null;
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) return Math.max(0, Number(cleaned));
    const parts = cleaned.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  };

  const handleUpdateChapterRow = (id: string, patch: Partial<ChapterTitleEntry>) => {
    const next = chapterTitles.map((ch) => (ch.id === id ? { ...ch, ...patch } : ch));
    onChangeChapterTitles(next);
  };

  const handleCommitChapterTime = (id: string) => {
    const draft = chapterTimeDrafts[id];
    if (draft === undefined) return;
    const parsed = parseChapterTimeInput(draft);
    setChapterTimeDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (parsed === null) return;
    const clamped =
      totalAudioDuration > 0 ? Math.min(Math.max(0, totalAudioDuration - 1), parsed) : parsed;
    const updated = sortChaptersByStartSec(
      chapterTitles.map((ch) =>
        ch.id === id ? { ...ch, startSec: Math.round(clamped * 10) / 10 } : ch
      )
    );
    onChangeChapterTitles(updated);
  };

  const handleDeleteChapterRow = (id: string) => {
    onChangeChapterTitles(renumberChapterEyebrows(chapterTitles.filter((ch) => ch.id !== id)));
  };

  const isLocalRenderRunning =
    isPreparingFinalRender || finalRenderJob?.status === 'running';
  const isLocalRenderPaused = finalRenderJob?.status === 'paused';
  const canResumeLocalRender = Boolean(
    !isLocalRenderRunning &&
      finalRenderJob &&
      (finalRenderJob.status === 'paused' || finalRenderJob.canResume === true)
  );
  const hasReadyLocalOutput = Boolean(
    finalRenderJob &&
      (finalRenderJob.status === 'done' || finalRenderJob.outputFile)
  );

  const handleStartLocalFinalRender = async (options?: { resume?: boolean }) => {
    const resumeMode = options?.resume === true;
    if (isLocalRenderRunning || scenes.length === 0) return;
    setIsPreparingFinalRender(true);
    setFinalRenderError(null);
    setOpeningFolderMsg(null);
    logAction(
      'FinalRender',
      resumeMode
        ? `Final 1080p belgesel render checkpoint üzerinden devam ettirildi (${scenes.length} sahne)`
        : `Final 1080p belgesel render başlatıldı (${scenes.length} sahne)`,
      {
        projectSlug: activeRenderSlug.trim() || projectSlug.trim() || undefined,
        sceneCount: scenes.length,
        resume: resumeMode,
      }
    );

    try {
      setFinalRenderPrepStep('Proje klasörü hazırlanıyor...');
      const slug =
        activeRenderSlug.trim() ||
        projectSlug.trim() ||
        (onEnsureProjectSlug ? await onEnsureProjectSlug() : '');
      if (!slug) {
        throw new Error('Proje klasörü oluşturulamadı.');
      }
      setActiveRenderSlug(slug);

      let resolvedAudioFileForTimeline = audioFileName.trim();
      if (audioFile) {
        const sig = `${slug}:${audioFile.name}:${audioFile.size}:${audioFile.lastModified}`;
        if (uploadedAudioSigRef.current?.sig === sig) {
          resolvedAudioFileForTimeline = uploadedAudioSigRef.current.savedFilename;
        } else {
          setFinalRenderPrepStep(
            `Orijinal ses dosyası proje klasörüne kaydediliyor (${(audioFile.size / (1024 * 1024)).toFixed(1)} MB)...`
          );
          const audioRes = await saveProjectAudio(slug, audioFile);
          resolvedAudioFileForTimeline = audioRes.audioFilename;
          uploadedAudioSigRef.current = {
            sig,
            savedFilename: audioRes.audioFilename,
          };
        }
      }

      // Prepare cached/rendered Intro & Outro clips + multi-track music
      let effectiveBrandPackaging: BrandPackagingConfig | undefined;
      const wantsIntro = brandConfig.introEnabled;
      const wantsOutro = brandConfig.outroEnabled;
      const wantsMusic = brandConfig.musicEnabled && activeBrandMusicNames.length > 0;
      const effectiveChannelName = pickFirstRealCtaChannelName(
        projectChannelName,
        brandConfig.channelName,
        studioDefaults?.channelName
      );

      if (wantsIntro || wantsOutro || wantsMusic || effectiveChannelName) {
        let introVideoPath: string | null = null;
        let outroVideoPath: string | null = null;

        if (wantsIntro || wantsOutro) {
          setFinalRenderPrepStep(
            'Kanal Intro / Outro animasyonları hazırlanıyor (önbellek kontrolü)...'
          );
          const clipsRes = await renderBrandClips({
            projectSlug: slug,
            introEnabled: wantsIntro,
            introSec: brandConfig.introSec,
            outroEnabled: wantsOutro,
            outroSec: brandConfig.outroSec,
            outroTitle: brandConfig.outroTitle,
            outroSubtitle: brandConfig.outroSubtitle,
          });
          introVideoPath = clipsRes.introVideoPath;
          outroVideoPath = clipsRes.outroVideoPath;
        }

        const poolByName = new Map(brandMusicPool.map((t) => [t.filename, t.path]));
        const resolvedMusicTracks = wantsMusic
          ? activeBrandMusicNames.map((name) => poolByName.get(name) || name)
          : [];

        effectiveBrandPackaging = {
          ...(effectiveChannelName ? { channelName: effectiveChannelName } : {}),
          introEnabled: wantsIntro && Boolean(introVideoPath),
          introSec: brandConfig.introSec,
          introPlacement: effectiveIntroPlacement,
          chapterPauseSec: effectiveChapterPauseSec,
          introVideoPath,
          outroEnabled: wantsOutro && Boolean(outroVideoPath),
          outroSec: brandConfig.outroSec,
          outroVideoPath,
          outroTitle: brandConfig.outroTitle,
          outroSubtitle: brandConfig.outroSubtitle,
          musicEnabled: wantsMusic && resolvedMusicTracks.length > 0,
          musicTracks: resolvedMusicTracks,
          musicDuckDb: brandConfig.musicDuckDb,
          musicIntroFullDb: brandConfig.musicIntroFullDb ?? -1.5,
          musicFadeDownSec: brandConfig.musicFadeDownSec ?? 1.3,
          musicFadeUpSec: brandConfig.musicFadeUpSec ?? 1.5,
          musicOutroFadeOutSec: brandConfig.musicOutroFadeOutSec ?? 2.5,
        };
      }

      // Refresh & auto-match Real Local Cinematic SFX if enabled
      let effectiveRealSfxConfig: RealSfxConfig | undefined;
      if (realSfxEnabled) {
        let latestSfxStatus = sfxLibraryStatus;
        if (!latestSfxStatus) {
          latestSfxStatus = await fetchSfxLibraryStatus().catch(() => null);
          if (latestSfxStatus) setSfxLibraryStatus(latestSfxStatus);
        }
        if (latestSfxStatus && latestSfxStatus.readyCategories > 0) {
          const freshEvents = matchRealSfxForScenes(scenes, latestSfxStatus.categories, {
            userDefaults: latestSfxStatus.userDefaults,
            strictPlannedOnly: true,
          });
          if (freshEvents.length > 0) {
            effectiveRealSfxConfig = {
              enabled: true,
              masterDb: realSfxMasterDb,
              events: freshEvents,
            };
          }
        }
      }

      setFinalRenderPrepStep('timeline.json kaydediliyor ve render motoru başlatılıyor...');
      const timelinePayload = buildTimelineJson(
        resolvedAudioFileForTimeline,
        totalAudioDuration,
        zoomSpeedPerSec,
        scenes,
        effectiveBurnSubtitles,
        subtitleStyle,
        effectiveBurnChapters,
        chapterTitles,
        chapterTitleStyle,
        [],
        studioFlow
          ? {
              ...studioFlow,
              enableSfx: false,
              enableRealSfx: realSfxEnabled,
              realSfxMasterDb,
              enableAiVideoAudio: false,
            }
          : undefined,
        effectiveKineticSubtitles ? kineticSubtitleMode : 'off',
        effectiveKineticSubtitles,
        effectiveBrandPackaging,
        effectiveRealSfxConfig,
        youtubeCtaEnabled,
        atmosphereFxMode,
        ambienceAudioEnabled,
        enableMicroSfx,
        motionThemeId,
        visualMoodPreset,
        culturalMotif,
        safeSubtitleSyncOffsetSec,
        videoEncoderMode,
        youtubeCtaPlacements,
        kineticHighlightSelection
      );

      const startedRes = await startFinalProjectRender(slug, {
        timeline: timelinePayload,
        subtitlesSrt: effectiveBurnSubtitles ? subtitlesSrtStr : null,
        chaptersAss: effectiveBurnChapters ? chaptersAssStr : null,
        kineticSubtitlesAss: effectiveKineticSubtitles ? kineticAssStr : null,
        introPlacement: effectiveIntroPlacement,
        chapterPauseSec: effectiveChapterPauseSec,
        atmosphereFxMode,
        ambienceAudioEnabled,
        enableMicroSfx,
        videoEncoderMode,
        cpu: videoEncoderMode === 'cpu',
        noSfx: true,
        noAiAudio: true,
        resume: resumeMode,
      });

      updateFinalRenderJob(startedRes.job);
      startRenderPolling(slug);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Yerel 1080p final render başlatılamadı.';
      setFinalRenderError(msg);
      notifyError('Final Render hatası', msg);
    } finally {
      setIsPreparingFinalRender(false);
      setFinalRenderPrepStep('');
    }
  };

  const handlePauseLocalFinalRender = async () => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug || isPausingRender) return;
    setIsPausingRender(true);
    setFinalRenderError(null);
    try {
      stopRenderPolling();
      const res = await pauseFinalProjectRender(slug);
      updateFinalRenderJob(res.job);
      logAction('FinalRender', 'Final render duraklatıldı (checkpoint korundu)', {
        projectSlug: slug,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Render duraklatılamadı.';
      setFinalRenderError(msg);
    } finally {
      setIsPausingRender(false);
    }
  };

  const handleCancelLocalFinalRender = async () => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug || isCancellingRender) return;
    setIsCancellingRender(true);
    setFinalRenderError(null);
    try {
      stopRenderPolling();
      const res = await cancelFinalProjectRender(slug);
      updateFinalRenderJob(res.job);
      logAction('FinalRender', 'Final render iptal edildi ve checkpoint temizlendi', {
        projectSlug: slug,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Render iptal edilemedi.';
      setFinalRenderError(msg);
    } finally {
      setIsCancellingRender(false);
    }
  };

  const handleOpenOutputFolder = async () => {
    const slug = activeRenderSlug.trim() || projectSlug.trim();
    if (!slug) return;
    setOpeningFolderMsg(null);
    try {
      const res = await openProjectOutputFolder(slug);
      setOpeningFolderMsg(`Klasör açıldı: ${res.openedPath}`);
      window.setTimeout(() => setOpeningFolderMsg(null), 3500);
    } catch (err) {
      setFinalRenderError(
        err instanceof Error ? err.message : 'Çıktı klasörü açılamadı.'
      );
    }
  };

  // v5.2.10: Post-Project 60s Cinematic Trailer Handlers
  const recomputeTrailerPlanTotals = (base: TrailerPlan, nextItems: TrailerPlanItem[]): TrailerPlan => {
    const actLabels = new Map<1 | 2 | 3 | 4, string>([
      [1, 'Perde 1 — Kanca Sorusu'],
      [2, 'Perde 2 — Görkem & Hızlı Ritim'],
      [3, 'Perde 3 — Tipografik Kart & Doruk'],
      [4, 'Perde 4 — Zirve Kesim & Marka CTA'],
    ]);
    const actSummary = ([1, 2, 3, 4] as const).map((act) => {
      const actItems = nextItems.filter((it) => it.act === act);
      const durationSec = Math.round(
        actItems.reduce((acc, it) => acc + (Number(it.durationSec) || 0), 0) * 100
      ) / 100;
      const label = actItems[0]?.actLabel || actLabels.get(act) || `Perde ${act}`;
      return { act, label, durationSec, itemCount: actItems.length };
    });
    const totalDurationSec =
      Math.round(nextItems.reduce((acc, it) => acc + (Number(it.durationSec) || 0), 0) * 100) /
      100;
    return {
      ...base,
      totalDurationSec,
      actSummary,
      items: nextItems,
    };
  };

  const handleGenerateTrailerPlan = async () => {
    const slug =
      (activeRenderSlug || projectSlug || '').trim() ||
      (onEnsureProjectSlug ? (await onEnsureProjectSlug()).trim() : '');
    if (!slug) {
      setTrailerPlanError('Fragman planı oluşturmak için önce bir proje klasörü gerekli.');
      return;
    }
    setTrailerSectionOpen(true);
    setIsGeneratingTrailerPlan(true);
    setTrailerPlanError(null);
    logAction('TrailerPlanner', `60sn fragman planı oluşturuldu (${slug})`, { projectSlug: slug });
    try {
      const res = await generateTrailerPlanApi(slug, editorSettings, {
        useLlm: true,
        targetDurationSec: 60,
      });
      setTrailerPlan(res.plan);
      notifySuccess(
        '60sn Fragman Planı Hazır',
        `${res.plan.items.length} öğe · ${res.plan.totalDurationSec.toFixed(1)} sn (${res.plan.modelUsed})`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fragman planı oluşturulamadı.';
      setTrailerPlanError(msg);
      notifyError('Fragman Planı Hatası', msg);
    } finally {
      setIsGeneratingTrailerPlan(false);
    }
  };

  const persistEditedTrailerPlan = async (nextPlan: TrailerPlan) => {
    const slug = (activeRenderSlug || projectSlug || '').trim();
    if (!slug) return;
    setIsSavingTrailerPlan(true);
    try {
      const res = await saveTrailerPlanApi(slug, nextPlan);
      setTrailerPlan(res.plan);
    } catch (err) {
      setTrailerPlanError(err instanceof Error ? err.message : 'Fragman planı kaydedilemedi.');
    } finally {
      setIsSavingTrailerPlan(false);
    }
  };

  const handleMoveTrailerItem = (idx: number, dir: -1 | 1) => {
    if (!trailerPlan) return;
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= trailerPlan.items.length) return;
    const nextItems = [...trailerPlan.items];
    const [moved] = nextItems.splice(idx, 1);
    nextItems.splice(target, 0, moved);
    const updated = recomputeTrailerPlanTotals(trailerPlan, nextItems);
    setTrailerPlan(updated);
    void persistEditedTrailerPlan(updated);
  };

  const handleRemoveTrailerItem = (idx: number) => {
    if (!trailerPlan || trailerPlan.items.length <= 2) return;
    const nextItems = trailerPlan.items.filter((_, i) => i !== idx);
    const updated = recomputeTrailerPlanTotals(trailerPlan, nextItems);
    setTrailerPlan(updated);
    void persistEditedTrailerPlan(updated);
  };

  const handleStartTrailerRender = async () => {
    const slug =
      (activeRenderSlug || projectSlug || '').trim() ||
      (onEnsureProjectSlug ? (await onEnsureProjectSlug()).trim() : '');
    if (!slug) {
      setTrailerRenderError('Fragman render için önce bir proje klasörü gerekli.');
      return;
    }
    setTrailerSectionOpen(true);
    setIsStartingTrailerRender(true);
    setTrailerRenderError(null);
    logAction('TrailerRender', `60sn fragman 1080p render başlatıldı (${slug})`, {
      projectSlug: slug,
      videoEncoderMode,
    });
    try {
      const res = await startTrailerRenderApi(slug, {
        ...(trailerPlan ? { plan: trailerPlan } : {}),
        videoEncoderMode,
        cpu: videoEncoderMode === 'cpu',
      });
      setTrailerJob(res.job);
      startTrailerPolling(slug);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fragman render başlatılamadı.';
      setTrailerRenderError(msg);
      notifyError('Fragman Render Hatası', msg);
    } finally {
      setIsStartingTrailerRender(false);
    }
  };

  const subtitleStatusBadge =
    effectiveKineticSubtitles && effectiveBurnSubtitles
      ? `${kineticSubtitleMode === 'highlights' ? 'Kinetik Vurgu' : 'Tam Kinetik'} (${kineticCueGroups.length}) + ${isUsingSelective ? 'Seçme .SRT' : '.SRT'} (${activeSubtitleSegments.length})`
      : effectiveKineticSubtitles
        ? kineticSubtitleMode === 'highlights'
          ? `Kinetik Vurgu · ${kineticCueGroups.length} seçili`
          : `Tam Kinetik · ${kineticCueGroups.length} grup`
        : effectiveBurnSubtitles
          ? `${isUsingSelective ? 'Seçme .SRT' : 'Tam .SRT'} · ${activeSubtitleSegments.length} satır`
          : 'Kapalı';

  return (
    <div className="mx-auto w-full max-w-[1680px] space-y-6 px-4 py-7 xl:px-6">
      {/* Compact Header */}
      <div className="flex flex-col justify-between gap-3 border-b border-white/[0.07] pb-5 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <p className="font-mono text-xs uppercase tracking-widest text-[#D99B26]">
            Adım 03 / 03
          </p>
          <h1 className="font-display text-2xl font-medium tracking-tight text-[#F1F5F9]">
            Final Belgesel Dışa Aktar
          </h1>
          <p className="text-xs text-[#94A3B8]">
            {scenes.length} sahne · {formatMMSS(totalAudioDuration)} · 1920×1080 @ 30fps
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {hasYouTubeChaptersToCopy && (
            <button
              type="button"
              onClick={() => void handleCopyYouTubeChapters()}
              title={`YouTube açıklamasına yapıştırılacak ${youtubeChaptersResult.chapters.length} bölüm zaman damgasını tek tıkla kopyala (00:00 Giriş...)`}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#131924] px-3 py-2 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/50 hover:bg-[#1A2230] hover:text-[#FEF0C7]"
            >
              {copiedYouTubeChapters ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Kopyalandı</span>
                </>
              ) : (
                <span>⏱️ YouTube Bölümleri</span>
              )}
            </button>
          )}
          {onOpenYoutubePackager && (
            <button
              type="button"
              onClick={onOpenYoutubePackager}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D99B26]/40 bg-[#D99B26]/15 px-3.5 py-2 text-xs font-semibold text-[#F6C866] transition-colors hover:border-[#D99B26]/70 hover:bg-[#D99B26]/25 hover:text-[#FEF0C7]"
            >
              <span>📦 Yayın Paketi</span>
            </button>
          )}
          <button
            type="button"
            onClick={onBackToTimeline}
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:bg-[#1A2230] hover:text-[#F1F5F9]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Zaman Çizelgesine Dön</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          CARD 1: 🎬 1080p Final Belgesel Render
         ===================================================================== */}
      <section className="space-y-4 rounded-xl border border-[#D99B26]/35 bg-gradient-to-br from-[#161E2E] via-[#131924] to-[#0E1420] p-6 shadow-lg shadow-black/25">
        <input
          ref={localAudioReattachRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && onReattachAudio) {
              onReattachAudio(file);
              onChangeAudioFileName(file.name);
            }
            e.target.value = '';
          }}
        />

        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-semibold tracking-tight text-[#F8FAFC]">
                🎬 1080p Final Belgesel Render
              </h2>
              {(activeRenderSlug || projectSlug) && (
                <span className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#94A3B8]">
                  projects/{activeRenderSlug || projectSlug}
                </span>
              )}
            </div>

            {/* Audio attachment status chip */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {audioFile ? (
                <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-0.5 text-emerald-200">
                  <Check className="h-3 w-3 text-emerald-400" />
                  Ses hazır: <span className="font-mono">{audioFile.name}</span>
                </span>
              ) : diskAudioProbe.exists && diskAudioProbe.filename ? (
                <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-0.5 text-emerald-200">
                  <Check className="h-3 w-3 text-emerald-400" />
                  Ses hazır: <span className="font-mono">{diskAudioProbe.filename}</span>
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded border border-amber-500/35 bg-amber-950/30 px-2.5 py-0.5 text-amber-200">
                    <AlertCircle className="h-3 w-3 text-amber-400" />
                    {audioFileName.trim()
                      ? diskAudioProbe.checked
                        ? `Ses diskte bulunamadı (${audioFileName})`
                        : `Ses doğrulanıyor (${audioFileName})...`
                      : 'Ses dosyası bağlı değil'}
                  </span>
                  {onReattachAudio && (
                    <button
                      type="button"
                      disabled={isLocalRenderRunning}
                      onClick={() => localAudioReattachRef.current?.click()}
                      className="rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-0.5 text-[11px] font-medium text-[#FDE68A] hover:border-[#D99B26]/50"
                    >
                      Ses Seç
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col items-stretch gap-2 lg:items-end">
            {/* v4.5: Prominent, full-surface clickable YZ Son Kontrol action button (never locks Final Render) */}
            {(activeRenderSlug || projectSlug) && (() => {
              const qaStatus = getQualityAuditStatusSummary(qaAuditReport);
              const hasIssues = qaStatus.criticalCount > 0 || qaStatus.warningCount > 0;
              const isClean = Boolean(qaAuditReport) && qaStatus.kind === 'clean' && !hasIssues;
              const isCriticalOrIncomplete =
                qaStatus.kind === 'critical' || qaStatus.kind === 'incomplete' || qaStatus.criticalCount > 0;
              const isWarningOrPartial =
                !isCriticalOrIncomplete && (qaStatus.kind === 'partial' || qaStatus.warningCount > 0);

              const buttonClass = isCriticalOrIncomplete
                ? 'border-rose-400/55 bg-rose-950/45 text-rose-100 shadow-sm shadow-rose-950/40 hover:border-rose-300/75 hover:bg-rose-900/50'
                : isWarningOrPartial
                  ? 'border-amber-400/55 bg-amber-950/40 text-amber-100 shadow-sm shadow-amber-950/40 hover:border-amber-300/75 hover:bg-amber-900/45'
                  : isClean
                    ? 'border-emerald-400/50 bg-emerald-950/40 text-emerald-100 shadow-sm shadow-emerald-950/40 hover:border-emerald-300/75 hover:bg-emerald-900/45'
                    : 'border-[#D99B26]/45 bg-[#151A24] text-[#FDE68A] shadow-sm shadow-black/30 hover:border-[#D99B26]/80 hover:bg-[#1C2332]';

              const buttonLabel = !qaAuditReport
                ? '🕵️ YZ Son Kontrolü Aç'
                : isClean
                  ? '✅ YZ Son Kontrol Temiz · İncele →'
                  : hasIssues
                    ? `⚠️ YZ Son Kontrol (${qaStatus.criticalCount} Kritik · ${qaStatus.warningCount} Uyarı) · İncele →`
                    : `⚠️ ${qaStatus.label} · İncele →`;

              return (
                <button
                  type="button"
                  onClick={() => setQaAuditModalOpen(true)}
                  title={qaStatus.detail}
                  className={`inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-all duration-150 hover:-translate-y-[1px] active:scale-[0.98] ${buttonClass}`}
                >
                  <span className="truncate">{buttonLabel}</span>
                </button>
              );
            })()}

            {/* v4.3-D: 1-line 2026 Visual Pacing / Monotony Radar badge (0 quota, proactive) */}
            {pacingReport && (
              <div className="relative flex flex-col items-stretch lg:items-end">
                {pacingReport.status === 'optimal' ? (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/35 bg-emerald-950/30 px-2.5 py-1 text-[11px] text-emerald-200"
                    title={pacingReport.summaryTr}
                  >
                    <span className="truncate font-medium">
                      ⚡ Görsel Ritim: {pacingReport.score}/100 · Optimal
                    </span>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setPacingAlertsOpen((prev) => !prev)}
                      className="flex items-center justify-between gap-2 rounded-md border border-amber-400/45 bg-amber-950/35 px-2.5 py-1 text-[11px] text-amber-200 transition-colors hover:border-amber-300/65 hover:bg-amber-950/50"
                      title={pacingReport.summaryTr}
                    >
                      <span className="truncate font-medium">
                        ⚡ Görsel Ritim: {pacingReport.score}/100 · {pacingReport.alerts.length} uyarı
                      </span>
                      {pacingAlertsOpen ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      )}
                    </button>
                    {pacingAlertsOpen && (
                      <div className="mt-1.5 w-full max-w-md space-y-1.5 rounded-lg border border-amber-400/35 bg-[#0B0F17]/95 p-2.5 text-left text-[11px] shadow-xl">
                        <div className="flex items-center justify-between border-b border-white/[0.08] pb-1 text-[10.5px] text-amber-200/90">
                          <span>2026 Monotonluk Radarı (0 kota)</span>
                          <span className="font-mono text-[#94A3B8]">
                            Kanca geçişi: {pacingReport.metrics.hookTransitions} · Maks statik: {pacingReport.metrics.maxStaticSec}s
                          </span>
                        </div>
                        {pacingReport.alerts.map((alert, idx) => {
                          const firstOrder = alert.sceneNumbers[0];
                          const targetIdx =
                            typeof firstOrder === 'number'
                              ? scenes.findIndex((s) => s.orderNumber === firstOrder)
                              : -1;
                          return (
                            <div
                              key={`${alert.code}-${idx}`}
                              className="flex items-start justify-between gap-2 rounded border border-white/[0.06] bg-[#131924]/80 px-2 py-1.5"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-semibold text-amber-100">{alert.titleTr}</div>
                                <div className="text-[10.5px] leading-snug text-[#94A3B8]">
                                  {alert.detailTr}
                                </div>
                                <div className="font-mono text-[10px] text-[#64748B]">
                                  {formatMMSS(alert.startSec)} · {alert.durationSec} sn · Sahne{' '}
                                  {alert.sceneNumbers.map((n) => `#${n}`).join(', ')}
                                </div>
                              </div>
                              {onJumpToScene && targetIdx >= 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPacingAlertsOpen(false);
                                    onJumpToScene(targetIdx, firstOrder);
                                  }}
                                  className="shrink-0 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                                >
                                  Sahneye Git
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* v4.9.7: 0-Quota Single-Line "4'lü Yeşil Işık" Pre-Render Health Strip (0 new buttons) */}
            {scenes.length > 0 && (
              <div
                aria-label="Render Öncesi 4'lü Sağlık Özeti"
                className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-md border border-white/[0.07] bg-[#0B0F17]/80 px-3 py-1.5 text-[11px]"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      preRenderHealth.htmlOverflowCount === 0 ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <span className="text-[#94A3B8]">HTML Taşma:</span>
                  <strong
                    className={
                      preRenderHealth.htmlOverflowCount === 0
                        ? 'font-mono text-emerald-300'
                        : 'font-mono text-amber-300'
                    }
                  >
                    {preRenderHealth.htmlOverflowCount === 0
                      ? '0'
                      : `${preRenderHealth.htmlOverflowCount} uyarı`}
                  </strong>
                </span>

                <span className="text-white/15">·</span>

                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      preRenderHealth.subtitleSyncOk ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                  <span className="text-[#94A3B8]">Altyazı Senkron:</span>
                  <strong
                    className={
                      preRenderHealth.subtitleSyncOk
                        ? 'font-mono text-emerald-300'
                        : 'font-mono text-amber-300'
                    }
                  >
                    {preRenderHealth.subtitleSyncLabel}
                  </strong>
                </span>

                <span className="text-white/15">·</span>

                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      preRenderHealth.sfxVisualMismatchCount === 0
                        ? 'bg-emerald-400'
                        : 'bg-amber-400'
                    }`}
                  />
                  <span className="text-[#94A3B8]">SFX-Görsel:</span>
                  <strong
                    className={
                      preRenderHealth.sfxVisualMismatchCount === 0
                        ? 'font-mono text-emerald-300'
                        : 'font-mono text-amber-300'
                    }
                  >
                    {preRenderHealth.sfxVisualMismatchCount === 0
                      ? '0'
                      : `${preRenderHealth.sfxVisualMismatchCount} çelişki`}
                  </strong>
                </span>

                <span className="text-white/15">·</span>

                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      preRenderHealth.missingMediaCount === 0 ? 'bg-emerald-400' : 'bg-rose-400'
                    }`}
                  />
                  <span className="text-[#94A3B8]">Eksik Medya:</span>
                  <strong
                    className={
                      preRenderHealth.missingMediaCount === 0
                        ? 'font-mono text-emerald-300'
                        : 'font-mono text-rose-300'
                    }
                  >
                    {preRenderHealth.missingMediaCount === 0
                      ? '0'
                      : `${preRenderHealth.missingMediaCount} eksik`}
                  </strong>
                </span>
              </div>
            )}

            {/* v5.2.20: Pre-Render Single-Line Brand & Channel Name Confirmation */}
            {(() => {
              const activeBrandChannel = pickFirstRealCtaChannelName(
                projectChannelName,
                brandConfig.channelName,
                studioDefaults?.channelName
              );
              const ctaIsActive = youtubeCtaPlacements.length > 0 || youtubeCtaEnabled;
              const channelMissingOrShort = !isValidRealCtaChannelName(activeBrandChannel);
              const showCtaChannelWarning = ctaIsActive && channelMissingOrShort;
              return (
                <div
                  data-testid="pre-render-brand-summary"
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-[11px] ${
                    showCtaChannelWarning
                      ? 'border-amber-400/50 bg-amber-500/12 text-amber-100'
                      : 'border-white/[0.08] bg-[#0B0F17]/65 text-[#CBD5E1]'
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span>
                      📺 Marka:{' '}
                      <strong
                        className={
                          showCtaChannelWarning
                            ? 'text-amber-200'
                            : activeBrandChannel
                              ? 'text-[#F8FAFC]'
                              : 'text-[#94A3B8]'
                        }
                      >
                        {activeBrandChannel || 'Belirtilmedi'}
                      </strong>
                      {' · '}Logo:{' '}
                      <strong className={brandHasLogo ? 'text-emerald-300' : 'text-[#94A3B8]'}>
                        {brandHasLogo ? '✓' : '—'}
                      </strong>
                    </span>
                    {showCtaChannelWarning && (
                      <span
                        data-testid="pre-render-channel-warning"
                        className="rounded border border-rose-400/45 bg-rose-500/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-200"
                      >
                        ⚠️ YouTube CTA aktif — kanal adı eksik (en az 2 karakter girin)
                      </span>
                    )}
                  </span>
                  {showCtaChannelWarning && onOpenYoutubeCtaModal && (
                    <button
                      type="button"
                      onClick={onOpenYoutubeCtaModal}
                      className="cursor-pointer rounded border border-amber-300/50 bg-amber-400/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-100 transition-colors hover:bg-amber-400/25"
                    >
                      Kanal Adını Ayarla
                    </button>
                  )}
                </div>
              );
            })()}

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              {hasReadyLocalOutput && (
                <button
                  type="button"
                  onClick={() => void handleOpenOutputFolder()}
                  className="flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25"
                >
                  <FolderOpen className="h-4 w-4 text-emerald-300" />
                  <span>📂 Çıktı Klasörünü Aç</span>
                </button>
              )}

              {finalRenderJob?.status === 'running' ? (
                <>
                  <button
                    type="button"
                    disabled={isPausingRender || isCancellingRender}
                    onClick={() => void handlePauseLocalFinalRender()}
                    title="Render sürecini güvenle duraklat; tamamlanan sahneler checkpoint olarak saklanır"
                    className="flex items-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {isPausingRender ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Pause className="h-3.5 w-3.5 text-amber-300" />
                    )}
                    <span>⏸️ Duraklat</span>
                  </button>
                  <button
                    type="button"
                    disabled={isCancellingRender || isPausingRender}
                    onClick={() => void handleCancelLocalFinalRender()}
                    title="Render sürecini durdur ve geçici checkpoint klasörünü temizle"
                    className="flex items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {isCancellingRender ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5 text-rose-300" />
                    )}
                    <span>⏹️ İptal Et</span>
                  </button>
                </>
              ) : canResumeLocalRender ? (
                <>
                  <button
                    type="button"
                    disabled={isCancellingRender || isPreparingFinalRender}
                    onClick={() => void handleCancelLocalFinalRender()}
                    title="Kaydedilmiş checkpoint klasörünü sil ve sıfırdan başlamaya hazırla"
                    className="flex items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.04] px-3.5 py-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-100 disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {isCancellingRender ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5 text-[#94A3B8]" />
                    )}
                    <span>🗑️ Sıfırdan Başlat / Temizle</span>
                  </button>
                  <button
                    type="button"
                    disabled={isLocalRenderRunning || scenes.length === 0}
                    onClick={() => void handleStartLocalFinalRender({ resume: true })}
                    className="flex items-center gap-2 rounded-md bg-gradient-to-r from-emerald-500 to-[#D99B26] px-5 py-2.5 text-sm font-bold text-[#0B0F17] shadow-md shadow-emerald-500/20 transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>
                      ▶️ Kaldığı Yerden Devam Et
                      {finalRenderJob?.resumableScenesCount && finalRenderJob.resumableScenesCount > 0
                        ? ` (${finalRenderJob.resumableScenesCount}/${finalRenderJob.resumableTotalScenes || scenes.length})`
                        : ''}
                    </span>
                  </button>
                </>
              ) : null}

              <button
                type="button"
                disabled={isLocalRenderRunning || scenes.length === 0}
                onClick={() => void handleStartLocalFinalRender({ resume: false })}
                className="flex items-center gap-2 rounded-md bg-[#D99B26] px-5 py-2.5 text-sm font-bold text-[#0B0F17] shadow-md shadow-[#D99B26]/20 transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isLocalRenderRunning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Render Devam Ediyor...</span>
                  </>
                ) : (
                  <span>
                    {canResumeLocalRender
                      ? '🔄 Sıfırdan Yeni Render Başlat'
                      : '🚀 Final Belgeseli Render Et'}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        <QualityAuditModal
          open={qaAuditModalOpen}
          projectSlug={activeRenderSlug || projectSlug}
          scenes={scenes}
          editorSettings={editorSettings}
          onClose={() => setQaAuditModalOpen(false)}
          onJumpToScene={(sceneIndex, orderNumber) => {
            if (onJumpToScene) {
              onJumpToScene(sceneIndex, orderNumber);
            } else {
              onBackToTimeline();
            }
          }}
          onReportChange={setQaAuditReport}
          onSceneUpdated={onSceneUpdated}
        />

        {/* Single-line Active Engine Summary + Hardware Acceleration Mode Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-[11px] text-[#94A3B8]">
          <span>
            {videoEncoderMode === 'cpu'
              ? 'Zorunlu CPU (libx264)'
              : 'Otomatik GPU (QSV / NVENC / AMF → libx264)'}{' '}
            · -14 LUFS Broadcast Master · YouTube Etkileşim{' '}
            <strong
              className={
                youtubeCtaPlacements.length > 0 || youtubeCtaEnabled
                  ? 'text-emerald-300'
                  : 'text-[#94A3B8]'
              }
            >
              {youtubeCtaPlacements.length > 0
                ? `${youtubeCtaPlacements.length} Özel Kart`
                : youtubeCtaEnabled
                  ? 'Açık'
                  : 'Kapalı'}
            </strong>
          </span>

          <div
            role="group"
            aria-label="Video Kodlayıcı Modu"
            className="inline-flex items-center rounded-lg border border-white/[0.1] bg-[#0B0F17] p-0.5 text-[11px]"
          >
            <button
              type="button"
              disabled={isLocalRenderRunning}
              onClick={() => handleChangeVideoEncoderMode('auto')}
              title="Canlı 1-kare donanım probe'u ile h264_qsv / h264_nvenc / h264_amf kullanır; desteklenmezse otomatik libx264'e düşer"
              className={`rounded-md px-2.5 py-1 font-medium transition-colors disabled:opacity-50 ${
                videoEncoderMode === 'auto'
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              ⚡ Otomatik GPU (QSV/NVENC → CPU)
            </button>
            <button
              type="button"
              disabled={isLocalRenderRunning}
              onClick={() => handleChangeVideoEncoderMode('cpu')}
              title="Donanım hızlandırma yerine yalnızca CPU libx264 kullanır"
              className={`rounded-md px-2.5 py-1 font-medium transition-colors disabled:opacity-50 ${
                videoEncoderMode === 'cpu'
                  ? 'bg-[#D99B26]/20 text-[#FDE68A]'
                  : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              🖥️ CPU (libx264)
            </button>
          </div>
        </div>

        {/* Prep / Error / Folder Opened Banners */}
        {isPreparingFinalRender && finalRenderPrepStep && (
          <div className="flex items-center gap-2 rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 px-3 py-2 text-xs text-[#FDE68A]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
            <span>{finalRenderPrepStep}</span>
          </div>
        )}

        {finalRenderError && (
          <div className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span className="break-words">{finalRenderError}</span>
          </div>
        )}

        {openingFolderMsg && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-200">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            <span>{openingFolderMsg}</span>
          </div>
        )}

        {/* Live Progress Bar & Terminal Log Viewer */}
        {finalRenderJob &&
          (finalRenderJob.status === 'running' ||
            finalRenderJob.status === 'paused' ||
            finalRenderJob.status === 'cancelled' ||
            finalRenderJob.status === 'done' ||
            finalRenderJob.status === 'error' ||
            finalRenderJob.canResume ||
            finalRenderJob.outputFile) && (
            <div
              className={`space-y-3 rounded-lg border bg-[#090D14] p-4 ${
                isLocalRenderPaused
                  ? 'border-amber-400/35'
                  : 'border-white/[0.08]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  {finalRenderJob.status === 'running' ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
                  ) : finalRenderJob.status === 'paused' ? (
                    <Pause className="h-4 w-4 text-amber-400" />
                  ) : finalRenderJob.status === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : finalRenderJob.status === 'error' ? (
                    <AlertCircle className="h-4 w-4 text-rose-400" />
                  ) : (
                    <Terminal className="h-4 w-4 text-[#94A3B8]" />
                  )}
                  <span className="font-medium text-[#F1F5F9]">
                    {finalRenderJob.status === 'paused'
                      ? finalRenderJob.currentStage
                      : finalRenderJob.phaseLabel || finalRenderJob.currentStage}
                  </span>
                  {finalRenderJob.phase && finalRenderJob.status === 'running' && (
                    <span className="rounded border border-[#D99B26]/35 bg-[#D99B26]/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                      Faz {finalRenderJob.phase}/3
                    </span>
                  )}
                  {finalRenderJob.status === 'paused' && (
                    <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
                      Checkpoint Hazır
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                  {liveRenderEtaText && (
                    <span className="rounded bg-white/[0.05] px-2 py-0.5 text-[#FDE68A]">
                      {liveRenderEtaText}
                    </span>
                  )}
                  <span className="tabular-nums font-semibold text-[#D99B26]">
                    %{Number(finalRenderJob.progressPct || 0).toFixed(1)}
                  </span>
                </div>
              </div>

              <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className={`h-full transition-all duration-500 ${
                    finalRenderJob.status === 'done'
                      ? 'bg-emerald-400'
                      : finalRenderJob.status === 'error'
                        ? 'bg-rose-500'
                        : finalRenderJob.status === 'paused'
                          ? 'bg-amber-400'
                          : 'bg-gradient-to-r from-[#D99B26] to-[#F59E0B]'
                  }`}
                  style={{
                    width: `${Math.max(
                      finalRenderJob.status === 'running' ? 4 : 0,
                      Math.min(100, finalRenderJob.progressPct)
                    )}%`,
                  }}
                />
              </div>

              {finalRenderJob.outputFile && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-950/20 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-emerald-100">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span>Final Çıktı:</span>
                    <span className="font-mono font-semibold text-white">
                      {finalRenderJob.outputPath || finalRenderJob.outputFile}
                    </span>
                    {typeof finalRenderJob.outputSizeBytes === 'number' &&
                      finalRenderJob.outputSizeBytes > 0 && (
                        <span className="font-mono text-[11px] text-emerald-300">
                          ({(finalRenderJob.outputSizeBytes / (1024 * 1024)).toFixed(2)} MB)
                        </span>
                      )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenOutputFolder()}
                    className="flex items-center gap-1.5 rounded border border-emerald-400/45 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-500/30"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>📂 Çıktı Klasörünü Aç</span>
                  </button>
                </div>
              )}

              {finalRenderJob.logs.length > 0 && (
                <div className="max-h-48 overflow-y-auto rounded border border-white/[0.06] bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
                  {finalRenderJob.logs.map((line, i) => (
                    <div
                      key={`${i}-${line.slice(0, 16)}`}
                      className={
                        /HATA|Error|Traceback/i.test(line)
                          ? 'text-rose-300'
                          : /TAMAMLANDI/i.test(line)
                            ? 'font-semibold text-emerald-300'
                            : /^\[Sahne/i.test(line)
                              ? 'text-[#FDE68A]'
                              : 'text-[#94A3B8]'
                      }
                    >
                      {line}
                    </div>
                  ))}
                  <div ref={renderLogEndRef} />
                </div>
              )}
            </div>
          )}
      </section>

      {/* =====================================================================
          CARD 1B (v5.2.10): 🎬 60 Saniyelik Sinematik Fragman (Trailer) Oluşturucu
         ===================================================================== */}
      {(() => {
        const isTrailerRunning = isStartingTrailerRender || trailerJob?.status === 'running';
        const hasTrailerVideo = Boolean(trailerJob?.videoUrl || trailerJob?.outputFile);
        const trailerSlug = (activeRenderSlug || projectSlug || '').trim();
        return (
          <section className="rounded-xl border border-[#D99B26]/25 bg-[#121824] p-5 shadow-md shadow-black/20 transition-colors">
            <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
              <button
                type="button"
                onClick={() => setTrailerSectionOpen((v) => !v)}
                aria-expanded={trailerSectionOpen}
                className="flex flex-1 flex-wrap items-center gap-2.5 text-left"
              >
                <h2 className="font-display text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg">
                  🎬 60 Saniyelik Sinematik Fragman (Trailer)
                </h2>
                {trailerPlan && (
                  <span className="rounded border border-[#D99B26]/35 bg-[#D99B26]/12 px-2 py-0.5 font-mono text-[11px] text-[#FDE68A]">
                    4 Perde · {trailerPlan.totalDurationSec.toFixed(1)} sn · {trailerPlan.items.length} öğe
                  </span>
                )}
                {hasTrailerVideo && (
                  <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-200">
                    ✓ MP4 Hazır
                  </span>
                )}
                {isTrailerRunning && (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    %{Number(trailerJob?.progressPct || 0).toFixed(0)}
                  </span>
                )}
                {trailerSectionOpen ? (
                  <ChevronUp className="ml-auto h-4 w-4 text-[#94A3B8] lg:ml-1" />
                ) : (
                  <ChevronDown className="ml-auto h-4 w-4 text-[#94A3B8] lg:ml-1" />
                )}
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isGeneratingTrailerPlan || isTrailerRunning || scenes.length === 0}
                  onClick={() => void handleGenerateTrailerPlan()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/15 px-3.5 py-2 text-xs font-semibold text-[#FDE68A] transition-colors hover:border-[#D99B26]/70 hover:bg-[#D99B26]/25 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isGeneratingTrailerPlan ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Plan Hazırlanıyor...</span>
                    </>
                  ) : (
                    <span>✨ 60 sn Fragman Planı Oluştur</span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isTrailerRunning || isGeneratingTrailerPlan || scenes.length === 0}
                  onClick={() => void handleStartTrailerRender()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] shadow-sm transition-colors hover:bg-[#E7AA32] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isTrailerRunning ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Trailer Render Ediliyor...</span>
                    </>
                  ) : (
                    <span>🎬 60 sn Trailer Render Et</span>
                  )}
                </button>
              </div>
            </div>

            {trailerPlanError && (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{trailerPlanError}</span>
              </div>
            )}

            {trailerRenderError && (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{trailerRenderError}</span>
              </div>
            )}

            {trailerSectionOpen && (
              <div className="mt-4 space-y-4 border-t border-white/[0.07] pt-4">
                {!trailerPlan && !isGeneratingTrailerPlan && (
                  <p className="text-xs text-[#94A3B8]">
                    Ana belgesele (<code className="text-[#CBD5E1]">timeline.json</code> ·{' '}
                    <code className="text-[#CBD5E1]">belgesel_1080p.mp4</code>) dokunmadan,
                    projedeki en vurucu sahnelerden 4 perdeli ~60 sn&apos;lik YouTube fragmanı üretir.
                  </p>
                )}

                {trailerPlan && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {trailerPlan.actSummary.map((act) => (
                          <span
                            key={act.act}
                            className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[10.5px] text-[#CBD5E1]"
                          >
                            {act.label}:{' '}
                            <strong className="text-[#FDE68A]">{act.durationSec.toFixed(1)}s</strong>
                          </span>
                        ))}
                      </div>
                      <span className="font-mono text-[10.5px] text-[#94A3B8]">
                        {trailerPlan.usedLlm ? `YZ: ${trailerPlan.modelUsed}` : '0-LLM Deterministik'}
                        {trailerPlan.channelName ? ` · Kanal: ${trailerPlan.channelName}` : ''}
                        {isSavingTrailerPlan ? ' · Kaydediliyor...' : ''}
                      </span>
                    </div>

                    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                      {trailerPlan.items.map((item, idx) => {
                        const kindBadge =
                          item.kind === 'title_card'
                            ? 'Ara Kart'
                            : item.kind === 'cta_end'
                              ? 'Marka CTA'
                              : item.mediaType || 'Klip';
                        const primaryLabel =
                          item.kind === 'title_card'
                            ? `${item.kicker ? `${item.kicker} · ` : ''}${item.headline || ''}`
                            : item.kind === 'cta_end'
                              ? item.headline || trailerPlan.ctaLabelTr
                              : `#${item.sceneOrderNumber ?? '?'} ${item.sceneTitle || 'Sahne'}`;
                        const detailLine =
                          item.kind === 'title_card'
                            ? item.subline || ''
                            : item.kind === 'cta_end'
                              ? item.subline || ''
                              : item.hookLineTr || '';
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17] px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[#94A3B8]">
                                  P{item.act}
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                    item.kind === 'title_card'
                                      ? 'bg-amber-500/15 text-amber-200'
                                      : item.kind === 'cta_end'
                                        ? 'bg-rose-500/15 text-rose-200'
                                        : 'bg-sky-500/15 text-sky-200'
                                  }`}
                                >
                                  {kindBadge}
                                </span>
                                <span className="font-mono text-[10.5px] text-[#FDE68A]">
                                  {item.durationSec.toFixed(1)}s
                                </span>
                                {item.wordAligned && (
                                  <span className="font-mono text-[10px] text-emerald-300">
                                    ✓ Kelime Hizalı
                                  </span>
                                )}
                                <span className="truncate font-medium text-[#F1F5F9]">
                                  {primaryLabel}
                                </span>
                              </div>
                              {detailLine && (
                                <p className="truncate text-[11px] text-[#94A3B8]">{detailLine}</p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0 || isTrailerRunning}
                                onClick={() => handleMoveTrailerItem(idx, -1)}
                                title="Yukarı taşı"
                                className="rounded border border-white/[0.08] p-1 text-[#94A3B8] hover:border-white/[0.2] hover:text-white disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === trailerPlan.items.length - 1 || isTrailerRunning}
                                onClick={() => handleMoveTrailerItem(idx, 1)}
                                title="Aşağı taşı"
                                className="rounded border border-white/[0.08] p-1 text-[#94A3B8] hover:border-white/[0.2] hover:text-white disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={trailerPlan.items.length <= 2 || isTrailerRunning}
                                onClick={() => handleRemoveTrailerItem(idx)}
                                title="Klibi fragmandan çıkar"
                                className="rounded border border-white/[0.08] p-1 text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300 disabled:opacity-30"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {trailerJob && (trailerJob.status === 'running' || trailerJob.status === 'done' || trailerJob.status === 'error') && (
                  <div className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#090D14] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        {trailerJob.status === 'running' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                        ) : trailerJob.status === 'done' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                        )}
                        <span className="font-medium text-[#F1F5F9]">
                          {trailerJob.phaseLabel || trailerJob.currentStage}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] font-semibold text-[#D99B26]">
                        %{Number(trailerJob.progressPct || 0).toFixed(1)}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className={`h-full transition-all duration-300 ${
                          trailerJob.status === 'done'
                            ? 'bg-emerald-400'
                            : trailerJob.status === 'error'
                              ? 'bg-rose-500'
                              : 'bg-gradient-to-r from-[#D99B26] to-[#F59E0B]'
                        }`}
                        style={{
                          width: `${Math.max(
                            trailerJob.status === 'running' ? 5 : 0,
                            Math.min(100, trailerJob.progressPct || 0)
                          )}%`,
                        }}
                      />
                    </div>

                    {trailerJob.videoUrl && trailerSlug && (
                      <div className="space-y-2.5 pt-1">
                        <video
                          controls
                          preload="metadata"
                          src={trailerJob.videoUrl}
                          className="aspect-video w-full max-w-2xl rounded-lg border border-white/[0.1] bg-black"
                        />
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <a
                            href={buildTrailerVideoUrl(trailerSlug, true)}
                            download={`${trailerSlug}_trailer_60s_1080p.mp4`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/20 px-3 py-1.5 font-semibold text-emerald-100 hover:bg-emerald-500/30"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>⬇️ MP4 İndir ({trailerJob.outputFile || 'trailer_60s_1080p.mp4'})</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleOpenOutputFolder()}
                            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#131924] px-3 py-1.5 font-medium text-[#CBD5E1] hover:border-white/[0.25] hover:text-white"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            <span>📂 Çıktı Klasörünü Aç</span>
                          </button>
                          {typeof trailerJob.outputSizeBytes === 'number' &&
                            trailerJob.outputSizeBytes > 0 && (
                              <span className="font-mono text-[11px] text-[#94A3B8]">
                                {(trailerJob.outputSizeBytes / (1024 * 1024)).toFixed(2)} MB
                              </span>
                            )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* =====================================================================
          CARD 2: 🏛️ Kanal Intro / Outro & 🎵 Fon Müziği (Compact when ready)
         ===================================================================== */}
      {(() => {
        const needsBrandLogo =
          (brandConfig.introEnabled || brandConfig.outroEnabled) && !brandHasLogo;
        const needsBrandMusic =
          brandConfig.musicEnabled && activeBrandMusicNames.length === 0;
        const isBrandReadySummary = !needsBrandLogo && !needsBrandMusic;
        return (
      <section
        className={`rounded-xl border bg-[#121824] shadow-md shadow-black/20 transition-colors ${
          brandSectionOpen
            ? 'space-y-4 border-amber-500/25 p-6'
            : isBrandReadySummary
              ? 'border-white/[0.08] px-5 py-3.5 hover:border-amber-500/30'
              : 'border-amber-500/35 px-5 py-3.5'
        }`}
      >
        <input
          ref={brandLogoInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleUploadBrandLogoFile(file);
            e.target.value = '';
          }}
        />
        <input
          ref={brandMusicInputRef}
          type="file"
          multiple
          accept=".mp3,.wav,.m4a,.aac,.flac,.ogg,audio/*"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void handleUploadBrandMusicFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => setBrandSectionOpen((v) => !v)}
          aria-expanded={brandSectionOpen}
          className={`flex w-full flex-col justify-between gap-2 text-left sm:flex-row sm:items-center ${
            brandSectionOpen ? 'border-b border-white/[0.08] pb-3.5' : ''
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg">
              🏛️ Kanal Intro / Outro &amp; 🎵 Fon Müziği
            </h2>
            {(activeRenderSlug || projectSlug) && (
              <span
                title="Intro/Outro ve Fon Müziği ayarları yalnızca bu projeye özel kaydedilir; Kanal Logosu tüm projelerde ortaktır."
                className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[10.5px] text-[#94A3B8]"
              >
                {activeRenderSlug || projectSlug}
              </span>
            )}
            {isBrandReadySummary ? (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-950/35 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                <Check className="h-3 w-3" />
                Hazır
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-950/35 px-2 py-0.5 text-[10.5px] font-semibold text-amber-200">
                <AlertCircle className="h-3 w-3" />
                {needsBrandLogo ? 'Logo Eksik' : 'Müzik Eksik'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {brandConfig.introEnabled && (
              <span className="rounded-full border border-[#D99B26]/40 bg-[#D99B26]/15 px-2.5 py-0.5 font-medium text-[#FDE68A]">
                Intro {brandConfig.introSec}s
              </span>
            )}
            {brandConfig.outroEnabled && (
              <span className="rounded-full border border-[#D99B26]/40 bg-[#D99B26]/15 px-2.5 py-0.5 font-medium text-[#FDE68A]">
                Outro {brandConfig.outroSec}s
              </span>
            )}
            {brandConfig.musicEnabled && activeBrandMusicNames.length > 0 && (
              <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-200">
                🎵 {activeBrandMusicNames.length} Parça
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1]">
              <span>{brandSectionOpen ? 'Kapat' : 'Düzenle'}</span>
              {brandSectionOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
              )}
            </span>
          </div>
        </button>

        {brandActionError && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{brandActionError}</span>
          </div>
        )}

        {brandSectionOpen && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left Column: Persistent Logo + Intro / Outro */}
          <div className="space-y-3.5 rounded-lg border border-white/[0.07] bg-[#0B0F17]/75 p-4">
            {/* Persistent Channel Logo */}
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
              <div className="flex items-center gap-3">
                <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-[#D99B26]/60 bg-[#141923]">
                  {brandHasLogo && brandLogoUrl ? (
                    <img
                      src={brandLogoUrl}
                      alt="Kanal Logosu"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <ImageIcon className="h-5 w-5 text-[#64748B]" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#F1F5F9]">Kanal Logosu (Ortak)</p>
                  <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                    {brandHasLogo ? 'Tüm projelerde ortak · otomatik hazır' : 'Tüm projelerde ortak · bir kez yükleyin (.png / .jpg)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isUploadingBrandLogo || isLocalRenderRunning}
                onClick={() => brandLogoInputRef.current?.click()}
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/15 px-3 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25 disabled:opacity-50"
              >
                {isUploadingBrandLogo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{brandHasLogo ? 'Değiştir' : 'Logo Yükle'}</span>
              </button>
            </div>

            {/* Channel Name (Project-Isolated Brand Identity for YouTube CTAs) */}
            <div className="rounded-md border border-white/[0.06] bg-[#131924]/70 p-3">
              <label className="block space-y-1">
                <span className="block text-xs font-semibold text-[#E2E8F0]">
                  Kanal Adı (YouTube Etkileşim &amp; Marka Kimliği)
                </span>
                <input
                  type="text"
                  disabled={isLocalRenderRunning}
                  value={brandConfig.channelName ?? ''}
                  onChange={(e) => updateBrandConfig({ channelName: e.target.value })}
                  placeholder="Kanal adınızı yazın (tüm YouTube etkileşim kartlarına otomatik yansır)"
                  className="w-full rounded border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </label>
            </div>

            {/* Intro Toggle & Duration */}
            <div className="space-y-2 rounded-md border border-white/[0.06] bg-[#131924]/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Film className="h-4 w-4 text-[#D99B26]" />
                  <p className="text-xs font-semibold text-[#E2E8F0]">Sinematik Intro</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={brandConfig.introEnabled}
                  disabled={isLocalRenderRunning}
                  onClick={() =>
                    updateBrandConfig({ introEnabled: !brandConfig.introEnabled })
                  }
                  className={`rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                    brandConfig.introEnabled
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                      : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {brandConfig.introEnabled ? 'Açık' : 'Kapalı'}
                </button>
              </div>

              {brandConfig.introEnabled && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-3 text-[11px] text-[#CBD5E1]">
                    <span>Süre:</span>
                    <div className="flex items-center gap-1.5">
                      {[3, 4, 5, 6, 7, 8].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          disabled={isLocalRenderRunning}
                          onClick={() => updateBrandConfig({ introSec: sec })}
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                            brandConfig.introSec === sec
                              ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                              : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={isLocalRenderRunning}
                      onClick={() => updateBrandConfig({ introPlacement: 'after_hook' })}
                      className={`rounded border px-2.5 py-1 text-left text-[11px] font-medium transition-colors ${
                        effectiveIntroPlacement === 'after_hook'
                          ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                          : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                      }`}
                    >
                      Kanca Sonrası (15-30 sn · Algoritma Önerisi)
                    </button>
                    <button
                      type="button"
                      disabled={isLocalRenderRunning}
                      onClick={() => updateBrandConfig({ introPlacement: 'start' })}
                      className={`rounded border px-2.5 py-1 text-left text-[11px] font-medium transition-colors ${
                        effectiveIntroPlacement === 'start'
                          ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                          : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                      }`}
                    >
                      Videonun Başında (00:00)
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Outro Toggle, Duration & Closing Copy */}
            <div className="space-y-2.5 rounded-md border border-white/[0.06] bg-[#131924]/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#D99B26]" />
                  <p className="text-xs font-semibold text-[#E2E8F0]">Sinematik Outro</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={brandConfig.outroEnabled}
                  disabled={isLocalRenderRunning}
                  onClick={() =>
                    updateBrandConfig({ outroEnabled: !brandConfig.outroEnabled })
                  }
                  className={`rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                    brandConfig.outroEnabled
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                      : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {brandConfig.outroEnabled ? 'Açık' : 'Kapalı'}
                </button>
              </div>

              {brandConfig.outroEnabled && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-3 text-[11px] text-[#CBD5E1]">
                    <span>Süre:</span>
                    <div className="flex items-center gap-1.5">
                      {[5, 8, 10, 12, 15].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          disabled={isLocalRenderRunning}
                          onClick={() => updateBrandConfig({ outroSec: sec })}
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                            brandConfig.outroSec === sec
                              ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                              : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="block text-[10px] text-[#94A3B8]">Kapanış Başlığı</span>
                      <input
                        type="text"
                        disabled={isLocalRenderRunning}
                        value={brandConfig.outroTitle ?? ''}
                        onChange={(e) => updateBrandConfig({ outroTitle: e.target.value })}
                        placeholder="İzlediğiniz için teşekkürler"
                        className="w-full rounded border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[10px] text-[#94A3B8]">Alt Satır</span>
                      <input
                        type="text"
                        disabled={isLocalRenderRunning}
                        value={brandConfig.outroSubtitle ?? ''}
                        onChange={(e) => updateBrandConfig({ outroSubtitle: e.target.value })}
                        placeholder="Yeni bölümler için abone olmayı unutmayın"
                        className="w-full rounded border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Background Music & Broadcast -14 LUFS Auto Level */}
          <div className="flex flex-col justify-between space-y-3.5 rounded-lg border border-white/[0.07] bg-[#0B0F17]/75 p-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
                <div className="flex items-center gap-2">
                  <Music className="h-4 w-4 text-emerald-400" />
                  <p className="text-xs font-semibold text-[#F1F5F9]">Fon Müziği</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isUploadingBrandMusic || isLocalRenderRunning}
                    onClick={() => brandMusicInputRef.current?.click()}
                    className="flex items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {isUploadingBrandMusic ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    <span>Müzik Ekle</span>
                  </button>

                  <button
                    type="button"
                    disabled={isLocalRenderRunning}
                    onClick={openMusicPromptModal}
                    title="Lyria 4 / Lyria 3.5 / Suno / Udio için belgesele özel enstrümantal fon müziği promptu üret"
                    className="flex items-center gap-1 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/12 px-2.5 py-1 text-xs font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/22 disabled:opacity-50"
                  >
                    <span aria-hidden="true">🎼</span>
                    <span>Müzik Promptu</span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={brandConfig.musicEnabled}
                    aria-label="Fon müziğini aç veya kapat"
                    data-testid="brand-music-toggle"
                    disabled={isLocalRenderRunning}
                    onClick={() =>
                      updateBrandConfig({ musicEnabled: !brandConfig.musicEnabled })
                    }
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-semibold transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
                      brandConfig.musicEnabled
                        ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-100'
                        : 'border-white/[0.12] bg-[#131924] text-[#94A3B8] hover:border-white/[0.22] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200 ${
                        brandConfig.musicEnabled ? 'bg-emerald-500' : 'bg-white/20'
                      }`}
                    >
                      <span
                        className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                          brandConfig.musicEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                    <span>{brandConfig.musicEnabled ? 'Açık' : 'Kapalı'}</span>
                  </button>
                </div>
              </div>

              {/* Track List */}
              {orderedBrandMusicTracks.length === 0 ? (
                <div className="rounded-md border border-dashed border-white/[0.1] bg-[#131924]/40 px-4 py-5 text-center text-xs text-[#64748B]">
                  Henüz fon müziği yok. &quot;Müzik Ekle&quot; ile{' '}
                  <span className="font-mono text-[#94A3B8]">.mp3 / .wav</span> parçaları yükleyin.
                </div>
              ) : (
                <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                  {orderedBrandMusicTracks.map((track) => {
                    const activeIdx = activeBrandMusicNames.indexOf(track.filename);
                    const isSelected = activeIdx >= 0;
                    const isPlaying = playingBrandMusicName === track.filename;
                    return (
                      <div
                        key={track.filename}
                        className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                          isSelected
                            ? 'border-emerald-500/35 bg-emerald-950/20 text-[#F1F5F9]'
                            : 'border-white/[0.06] bg-[#131924]/50 text-[#94A3B8]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={isLocalRenderRunning}
                            onChange={() => handleToggleBrandMusicTrack(track.filename)}
                            className="h-3.5 w-3.5 accent-emerald-400"
                          />
                          <button
                            type="button"
                            onClick={() => handlePreviewBrandMusic(track)}
                            title={isPlaying ? 'Durdur' : 'Önizle'}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-emerald-400/50 hover:text-emerald-300"
                          >
                            {isPlaying ? (
                              <Square className="h-3 w-3" />
                            ) : (
                              <Play className="h-3 w-3" />
                            )}
                          </button>
                          <p className="truncate font-mono text-[11px]" title={track.filename}>
                            {isSelected ? `${activeIdx + 1}. ` : ''}
                            {track.filename}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <span className="mr-1 font-mono text-[10px] tabular-nums text-[#94A3B8]">
                            {track.durationSec > 0 ? formatMMSS(track.durationSec) : '--:--'}
                          </span>
                          {isSelected && activeBrandMusicNames.length > 1 && (
                            <>
                              <button
                                type="button"
                                disabled={activeIdx === 0 || isLocalRenderRunning}
                                onClick={() => handleMoveBrandMusicTrack(track.filename, -1)}
                                title="Yukarı taşı"
                                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-white active:scale-[0.98] disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={
                                  activeIdx === activeBrandMusicNames.length - 1 ||
                                  isLocalRenderRunning
                                }
                                onClick={() => handleMoveBrandMusicTrack(track.filename, 1)}
                                title="Aşağı taşı"
                                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-white active:scale-[0.98] disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            disabled={isLocalRenderRunning}
                            onClick={() => void handleDeleteBrandMusicTrack(track.filename)}
                            title="Parçayı sil"
                            className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98] disabled:opacity-30"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Broadcast -14 LUFS Auto Default + Optional Compact Fine-Trim */}
              <div className="space-y-2 rounded-md border border-white/[0.06] bg-[#131924]/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="font-medium text-emerald-200">
                      Otomatik Broadcast -14 LUFS (Önerilen)
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isLocalRenderRunning}
                    onClick={() => setShowMusicFineTrim((v) => !v)}
                    className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-0.5 font-mono text-[10.5px] text-[#CBD5E1] transition-colors hover:border-emerald-400/50 hover:text-emerald-200"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>İnce Ayar ({brandConfig.musicDuckDb} dB)</span>
                  </button>
                </div>

                {showMusicFineTrim && (
                  <div className="space-y-2 border-t border-white/[0.06] pt-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-[#94A3B8]">Anlatım Altı Müzik Trim:</span>
                      <div className="flex items-center gap-1.5">
                        {[-22, -24, -26].map((db) => (
                          <button
                            key={db}
                            type="button"
                            disabled={isLocalRenderRunning}
                            onClick={() => updateBrandConfig({ musicDuckDb: db })}
                            className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                              brandConfig.musicDuckDb === db
                                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                                : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                            }`}
                          >
                            {db} dB
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={-30}
                      max={-18}
                      step={1}
                      disabled={isLocalRenderRunning}
                      value={brandConfig.musicDuckDb}
                      onChange={(e) =>
                        updateBrandConfig({ musicDuckDb: Number(e.target.value) })
                      }
                      className="h-1.5 w-full cursor-pointer accent-emerald-400"
                    />
                  </div>
                )}
              </div>

              {/* Chapter Breathing Pause (Musical Swell) — single-row compact selector */}
              <div className="space-y-1.5 rounded-md border border-white/[0.06] bg-[#131924]/70 px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-[#E2E8F0]">
                    Bölüm Öncesi Nefes (Müzik Yükselişi)
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {([0, 2, 3, 4, 5] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        disabled={isLocalRenderRunning}
                        onClick={() => updateBrandConfig({ chapterPauseSec: sec })}
                        className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          effectiveChapterPauseSec === sec
                            ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                            : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
                        }`}
                      >
                        {sec === 0 ? 'Kapalı (0s)' : `${sec} sn`}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="text-[10.5px] leading-snug text-[#94A3B8]">
                  Her yeni bölümden önce anlatıcı kısa nefes verir, fon müziği sinematik biçimde
                  yükselip konuşma başlayınca geri çekilir.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-md border border-[#D99B26]/25 bg-[#D99B26]/[0.06] px-3 py-1.5 text-[11px] text-[#FDE68A]">
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
              <span className="truncate font-mono">{brandEnvelopeSummary}</span>
            </div>
          </div>
        </div>
        )}
      </section>
        );
      })()}

      {/* =====================================================================
          CARD 3: ✨ Altyazı, Bölüm Başlıkları, Etkileşim & Lokal SFX
         ===================================================================== */}
      <section className="space-y-3 rounded-xl border border-white/[0.08] bg-[#131924] p-6">
        <div className="border-b border-white/[0.07] pb-3">
          <h2 className="font-display text-lg font-semibold tracking-tight text-[#F8FAFC]">
            ✨ Altyazı, Bölüm Başlıkları, Etkileşim &amp; Lokal SFX
          </h2>
        </div>

        {/* Row 1: Kinetik Altyazı */}
        <div className="rounded-lg border border-white/[0.07] bg-[#0B0F17]/75">
          <input
            ref={customSrtInputRef}
            type="file"
            accept=".srt,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadCustomSelectiveSrt(file);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <button
              type="button"
              onClick={() => setShowSubtitlePanel((v) => !v)}
              className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-left text-xs font-medium transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              <Subtitles
                className={`h-4 w-4 shrink-0 ${
                  effectiveKineticSubtitles || effectiveBurnSubtitles
                    ? 'text-[#F5C451]'
                    : 'text-[#64748B]'
                }`}
              />
              <span className="text-xs font-semibold text-[#F1F5F9]">Kinetik Altyazı</span>
              <span className="rounded-full border border-white/[0.08] bg-[#131924] px-2 py-0.5 font-mono text-[10.5px] text-[#FDE68A]">
                {subtitleStatusBadge}
              </span>
              {showSubtitlePanel ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
              )}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              {kineticSubtitleMode === 'highlights' && hasKineticAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    setShowSubtitlePanel(true);
                    setShowKineticHighlightEditor((v) => !v);
                  }}
                  className="rounded-md border border-[#F5C451]/40 bg-[#F5C451]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FEF3C7] transition-colors hover:bg-[#F5C451]/20"
                >
                  🎯 Vurgulanacak Kilit Cümleler ({kineticCueGroups.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSubtitlePanel((v) => !v)}
                className="rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-white"
              >
                {showSubtitlePanel ? 'Kapat' : 'Ayarla'}
              </button>
            </div>
          </div>

          {showSubtitlePanel && (
            <div className="space-y-3 border-t border-white/[0.06] px-4 py-3.5">
              {/* 3-Mode Kinetic Selector + Custom SRT */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => {
                    onChangeKineticSubtitleMode?.('off');
                    onToggleSubtitles(false);
                  }}
                  className={`rounded-md border px-3 py-2 text-left transition-colors ${
                    kineticSubtitleMode === 'off' && !effectiveBurnSubtitles
                      ? 'border-white/30 bg-[#1A2230] text-[#F1F5F9]'
                      : 'border-white/[0.08] bg-[#131924]/70 text-[#94A3B8] hover:border-white/[0.16] hover:text-[#E2E8F0]'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>Kapalı</span>
                    {kineticSubtitleMode === 'off' && !effectiveBurnSubtitles && (
                      <Check className="h-3.5 w-3.5 text-[#D99B26]" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#64748B]">Videoya altyazı gömülmez</p>
                </button>

                <button
                  type="button"
                  disabled={!hasKineticAvailable}
                  onClick={() => onChangeKineticSubtitleMode?.('highlights')}
                  className={`rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    kineticSubtitleMode === 'highlights'
                      ? 'border-[#F5C451]/70 bg-[#F5C451]/15 text-[#FEF3C7]'
                      : 'border-white/[0.08] bg-[#131924]/70 text-[#CBD5E1] hover:border-[#F5C451]/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                    <span>✨ Kinetik Vurgu Anları</span>
                    <span className="rounded bg-[#F5C451]/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#F5C451]">
                      Önerilen
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                    Yalnızca çarpıcı kilit cümleler (~12–22 vurgu)
                  </p>
                </button>

                <button
                  type="button"
                  disabled={!hasKineticAvailable}
                  onClick={() => onChangeKineticSubtitleMode?.('all')}
                  className={`rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    kineticSubtitleMode === 'all'
                      ? 'border-[#F5C451]/70 bg-[#F5C451]/15 text-[#FEF3C7]'
                      : 'border-white/[0.08] bg-[#131924]/70 text-[#CBD5E1] hover:border-[#F5C451]/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>🎬 Tam Kinetik Altyazı</span>
                    {kineticSubtitleMode === 'all' && (
                      <Check className="h-3.5 w-3.5 text-[#F5C451]" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                    Belgesel boyunca akıcı kelime vurgusu
                  </p>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                <span>
                  {effectiveKineticSubtitles
                    ? kineticTimingMeta.hasNativeWordTimestamps
                      ? 'Deepgram milisaniye kelime senkronu aktif'
                      : 'Ağırlıklı kelime-zaman dağıtıcısı aktif'
                    : 'İsterseniz klasik özel .SRT dosyası da yükleyebilirsiniz.'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => customSrtInputRef.current?.click()}
                    className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                  >
                    <Upload className="h-3 w-3 text-[#D99B26]" />
                    <span>Özel .SRT Yükle</span>
                  </button>
                  {hasSubtitlesAvailable && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectiveBurnSubtitles}
                      onClick={() => {
                        onToggleSubtitles(!burnSubtitles);
                      }}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        effectiveBurnSubtitles
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
                      }`}
                    >
                      {effectiveBurnSubtitles
                        ? `${isUsingSelective ? 'Seçme Altyazılar (.SRT)' : 'Klasik .SRT'}: Açık (${activeSubtitleSegments.length})`
                        : `${isUsingSelective ? 'Seçme Altyazılar (.SRT)' : 'Klasik .SRT'}: Kapalı`}
                    </button>
                  )}
                </div>
              </div>

              {/* v5.0.3: Compact Single-Row Ear-Sync Fine-Tuning (Kinetik & Seçme · Bölüm başlıkları etkilenmez) */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-white/[0.08] bg-[#101622]/90 px-3 py-2">
                <div className="flex items-center gap-2 text-[11px] font-medium text-[#E2E8F0]">
                  <span>⏱️ Altyazı Senkron Ayarı</span>
                  <span
                    className="rounded border border-[#F5C451]/30 bg-[#F5C451]/10 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[#FDE68A]"
                    title="Deepgram ön-tetik + MP3 23ms gecikmesi ve kulak algısını dengeler. Bölüm başlıkları (chapters.ass) etkilenmez."
                  >
                    {safeSubtitleSyncOffsetSec >= 0 ? '+' : ''}
                    {safeSubtitleSyncOffsetSec.toFixed(2)} sn
                  </span>
                </div>
                <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
                  <input
                    type="range"
                    aria-label="Altyazı Senkron Ayarı"
                    min={MIN_SUBTITLE_SYNC_OFFSET_SEC}
                    max={MAX_SUBTITLE_SYNC_OFFSET_SEC}
                    step={SUBTITLE_SYNC_OFFSET_STEP_SEC}
                    value={safeSubtitleSyncOffsetSec}
                    onChange={(e) => {
                      const next = clampSubtitleSyncOffsetSec(Number(e.target.value));
                      onChangeSubtitleSyncOffsetSec?.(next);
                    }}
                    className="h-1.5 w-32 cursor-pointer accent-[#F5B82E] sm:w-40"
                  />
                  <span
                    className="hidden font-mono text-[10px] tabular-nums text-[#94A3B8] md:inline"
                    title="Canlı zamanlama önizlemesi (Kinetik & Seçme · Bölüm başlıkları etkilenmez)"
                  >
                    {formatSyncPreviewTs(syncPreviewSampleRawSec)} →{' '}
                    {formatSyncPreviewTs(syncPreviewSampleShiftedSec)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeSubtitleSyncOffsetSec?.(DEFAULT_SUBTITLE_SYNC_OFFSET_SEC)
                    }
                    disabled={
                      Math.abs(safeSubtitleSyncOffsetSec - DEFAULT_SUBTITLE_SYNC_OFFSET_SEC) <
                      0.001
                    }
                    title="Varsayılan kulak-senkron ayarına (+0.22 sn) sıfırla"
                    className="rounded-md border border-white/[0.12] bg-[#161F2E] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[#E2E8F0] transition-colors hover:border-[#F5C451]/45 hover:text-[#FEF3C7] disabled:cursor-default disabled:opacity-45"
                  >
                    ↺ +0.22 sn
                  </button>
                </div>
              </div>

              {/* Expandable Kinetic Highlight Sentence Editor */}
              {kineticSubtitleMode === 'highlights' && hasKineticAvailable && (
                <div className="rounded-md border border-white/[0.08] bg-[#101622]/90">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <button
                      type="button"
                      onClick={() => setShowKineticHighlightEditor((v) => !v)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-left text-xs font-medium text-[#FEF3C7] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F5C451] active:scale-[0.98]"
                    >
                      <span>
                        🎯 Vurgulanacak Kilit Cümleler ({kineticCueGroups.length} seçili)
                      </span>
                      <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[#94A3B8]">
                        {kineticHighlightCandidates.length} aday
                      </span>
                      {showKineticHighlightEditor ? (
                        <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
                      )}
                    </button>

                    <div className="flex items-center gap-2">
                      {kineticHighlightOverrideCount > 0 && (
                        <button
                          type="button"
                          onClick={handleResetKineticHighlights}
                          className="rounded border border-white/[0.1] bg-[#161F2E] px-2 py-0.5 text-[10px] font-medium text-[#CBD5E1] hover:border-[#F5C451]/40"
                        >
                          Sıfırla
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowKineticHighlightEditor((v) => !v)}
                        className="rounded border border-[#F5C451]/35 bg-[#F5C451]/10 px-2.5 py-0.5 text-[10px] font-semibold text-[#FDE68A] hover:bg-[#F5C451]/20"
                      >
                        {showKineticHighlightEditor ? 'Gizle' : 'Düzenle'}
                      </button>
                    </div>
                  </div>

                  {showKineticHighlightEditor && (
                    <div className="space-y-2 border-t border-white/[0.06] px-3 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <p className="text-[#94A3B8]">
                          Render öncesi istediğiniz kilit cümleyi tek tıkla açıp kapatabilirsiniz.
                        </p>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-white/[0.09] bg-[#141C2B] px-2 py-0.5 text-[11px] font-medium text-[#E2E8F0]">
                          <input
                            type="checkbox"
                            checked={showAllShortCompleteSentences}
                            onChange={(e) => setShowAllShortCompleteSentences(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#F5B82E]"
                          />
                          <span>Tüm Adayları Göster ({kineticHighlightCandidates.length})</span>
                        </label>
                      </div>

                      {visibleKineticCandidates.length === 0 ? (
                        <p className="rounded border border-white/[0.05] bg-[#0B0F17]/60 px-3 py-2 text-[11px] text-[#94A3B8]">
                          Bu transkriptte 2–8 kelimelik tam vurgu cümlesi bulunamadı.
                        </p>
                      ) : (
                        <div className="max-h-60 space-y-1 overflow-y-auto pr-1">
                          {visibleKineticCandidates.map((cand) => {
                            const reasonLabelMap: Record<string, string> = {
                              ilk_donum: 'İlk / Dönüm',
                              alinti: 'Alıntı',
                              soru: 'Soru',
                              tarih_sayi: 'Tarih / Sayı',
                              keskin_tez: 'Keskin Tez',
                              kisa_tez: 'Kısa Tez',
                              animasyon_ani: 'Animasyon',
                              sahne_zorunlu: 'Sahne Zorunlu',
                            };
                            const topReasons = cand.highlightReasons
                              .slice(0, 2)
                              .map((r) => reasonLabelMap[r] || r);
                            const isManualOn = !cand.isAutoSelected && cand.isSelected;
                            return (
                              <label
                                key={cand.key}
                                className={`flex cursor-pointer items-center gap-2.5 rounded border px-2.5 py-1.5 text-[11px] transition-colors ${
                                  cand.isSelected
                                    ? 'border-[#F5B82E]/35 bg-[#F5B82E]/[0.08] text-[#F8FAFC]'
                                    : 'border-white/[0.05] bg-[#0B0F17]/55 text-[#94A3B8] hover:border-white/[0.12] hover:text-[#CBD5E1]'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={cand.isSelected}
                                  onChange={(e) =>
                                    handleToggleKineticHighlight(cand.key, e.target.checked)
                                  }
                                  className="h-3.5 w-3.5 shrink-0 accent-[#F5B82E]"
                                />
                                <span
                                  className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#F5C451]"
                                  title={
                                    safeSubtitleSyncOffsetSec !== 0
                                      ? `Ham: ${formatSyncPreviewTs(cand.startSec)} → Senkronlu (${safeSubtitleSyncOffsetSec >= 0 ? '+' : ''}${safeSubtitleSyncOffsetSec.toFixed(2)} sn): ${formatSyncPreviewTs(applySubtitleSyncOffsetSec(cand.startSec, safeSubtitleSyncOffsetSec))}`
                                      : undefined
                                  }
                                >
                                  {formatMMSS(
                                    applySubtitleSyncOffsetSec(
                                      cand.startSec,
                                      safeSubtitleSyncOffsetSec
                                    )
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  &ldquo;{cand.text}&rdquo;
                                </span>
                                <span className="flex shrink-0 items-center gap-1">
                                  {isManualOn && (
                                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                                      Elle Eklendi
                                    </span>
                                  )}
                                  {topReasons.map((lbl) => (
                                    <span
                                      key={lbl}
                                      className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[9px] text-[#CBD5E1]"
                                    >
                                      {lbl}
                                    </span>
                                  ))}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* v4.9.8: Compact Inline Selective Subtitles (subtitles.srt) Accordion Editor */}
              <div className="rounded-md border border-white/[0.08] bg-[#101622]/90">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nextOpen = !showSelectiveSrtEditor;
                      setShowSelectiveSrtEditor(nextOpen);
                      if (nextOpen) {
                        setSelectiveError(null);
                        setSelectiveNotice(null);
                        const slugClean = String(projectSlug || '').trim();
                        if (slugClean && selectiveLoadedSlugRef.current !== slugClean) {
                          setSelectiveLoading(true);
                          void fetchSelectiveSubtitles(slugClean)
                            .then((res) => {
                              selectiveLoadedSlugRef.current = slugClean;
                              if (res.exists && Array.isArray(res.entries) && res.entries.length > 0) {
                                setSelectiveDrafts(res.entries);
                              } else {
                                setSelectiveDrafts(
                                  selectiveSubtitles.map((d, idx) => ({
                                    id: d.id || `sub_${idx + 1}`,
                                    startSec: Number(d.startSec.toFixed(2)),
                                    endSec: Number(d.endSec.toFixed(2)),
                                    text: d.source ? `${d.source}: ${d.text}` : d.text,
                                  }))
                                );
                              }
                              setSelectiveDirty(false);
                            })
                            .catch((err) => {
                              setSelectiveDrafts(
                                selectiveSubtitles.map((d, idx) => ({
                                  id: d.id || `sub_${idx + 1}`,
                                  startSec: Number(d.startSec.toFixed(2)),
                                  endSec: Number(d.endSec.toFixed(2)),
                                  text: d.source ? `${d.source}: ${d.text}` : d.text,
                                }))
                              );
                              setSelectiveError(
                                err instanceof Error ? err.message : 'subtitles.srt okunamadı.'
                              );
                            })
                            .finally(() => setSelectiveLoading(false));
                        } else if (!selectiveDirty) {
                          setSelectiveDrafts(
                            selectiveSubtitles.map((d, idx) => ({
                              id: d.id || `sub_${idx + 1}`,
                              startSec: Number(d.startSec.toFixed(2)),
                              endSec: Number(d.endSec.toFixed(2)),
                              text: d.source ? `${d.source}: ${d.text}` : d.text,
                            }))
                          );
                        }
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-left text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F5C451] active:scale-[0.98]"
                  >
                    <span>📝 Seçme Altyazılar (subtitles.srt)</span>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[#94A3B8]">
                      {selectiveDirty ? selectiveDrafts.length : selectiveSubtitles.length} satır
                    </span>
                    {showSelectiveSrtEditor ? (
                      <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const nextOpen = !showSelectiveSrtEditor;
                      setShowSelectiveSrtEditor(nextOpen);
                      if (nextOpen && !selectiveDirty) {
                        const slugClean = String(projectSlug || '').trim();
                        if (slugClean && selectiveLoadedSlugRef.current !== slugClean) {
                          setSelectiveLoading(true);
                          void fetchSelectiveSubtitles(slugClean)
                            .then((res) => {
                              selectiveLoadedSlugRef.current = slugClean;
                              if (res.exists && Array.isArray(res.entries) && res.entries.length > 0) {
                                setSelectiveDrafts(res.entries);
                              } else {
                                setSelectiveDrafts(
                                  selectiveSubtitles.map((d, idx) => ({
                                    id: d.id || `sub_${idx + 1}`,
                                    startSec: Number(d.startSec.toFixed(2)),
                                    endSec: Number(d.endSec.toFixed(2)),
                                    text: d.source ? `${d.source}: ${d.text}` : d.text,
                                  }))
                                );
                              }
                            })
                            .catch(() => {
                              setSelectiveDrafts(
                                selectiveSubtitles.map((d, idx) => ({
                                  id: d.id || `sub_${idx + 1}`,
                                  startSec: Number(d.startSec.toFixed(2)),
                                  endSec: Number(d.endSec.toFixed(2)),
                                  text: d.source ? `${d.source}: ${d.text}` : d.text,
                                }))
                              );
                            })
                            .finally(() => setSelectiveLoading(false));
                        } else {
                          setSelectiveDrafts(
                            selectiveSubtitles.map((d, idx) => ({
                              id: d.id || `sub_${idx + 1}`,
                              startSec: Number(d.startSec.toFixed(2)),
                              endSec: Number(d.endSec.toFixed(2)),
                              text: d.source ? `${d.source}: ${d.text}` : d.text,
                            }))
                          );
                        }
                      }
                    }}
                    className="rounded border border-white/[0.12] bg-[#161F2E] px-2.5 py-0.5 text-[10px] font-semibold text-[#E2E8F0] hover:border-[#D99B26]/50 hover:text-[#FDE68A]"
                  >
                    {showSelectiveSrtEditor ? 'Gizle' : 'Düzenle'}
                  </button>
                </div>

                {showSelectiveSrtEditor && (
                  <div className="space-y-2.5 border-t border-white/[0.06] px-3 py-3">
                    {selectiveLoading ? (
                      <div className="flex items-center gap-2 py-2 text-[11px] text-[#94A3B8]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                        <span>subtitles.srt yükleniyor…</span>
                      </div>
                    ) : (
                      <>
                        {selectiveDrafts.length === 0 ? (
                          <p className="rounded border border-white/[0.05] bg-[#0B0F17]/60 px-3 py-2 text-[11px] text-[#94A3B8]">
                            Henüz seçme altyazı satırı yok. Aşağıdan yeni satır ekleyip kaydedebilirsiniz.
                          </p>
                        ) : (
                          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                            {selectiveDrafts.map((row, idx) => (
                              <div
                                key={row.id || `row_${idx}`}
                                className="flex items-center gap-1.5 rounded border border-white/[0.07] bg-[#0B0F17]/75 px-2 py-1.5"
                              >
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0"
                                  aria-label={`Satır ${idx + 1} başlangıç saniyesi`}
                                  value={Number.isFinite(row.startSec) ? row.startSec : 0}
                                  onChange={(e) => {
                                    const val = Math.max(0, Number(e.target.value) || 0);
                                    setSelectiveDrafts((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, startSec: val } : item
                                      )
                                    );
                                    setSelectiveDirty(true);
                                    setSelectiveNotice(null);
                                  }}
                                  className="w-[64px] shrink-0 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-1 text-right font-mono text-[11px] tabular-nums text-[#F5C451] focus:border-[#D99B26] focus:outline-none"
                                  title="Başlangıç (saniye)"
                                />
                                <span className="text-[10px] text-[#64748B]">→</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0.1"
                                  aria-label={`Satır ${idx + 1} bitiş saniyesi`}
                                  value={Number.isFinite(row.endSec) ? row.endSec : 0}
                                  onChange={(e) => {
                                    const val = Math.max(0, Number(e.target.value) || 0);
                                    setSelectiveDrafts((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, endSec: val } : item
                                      )
                                    );
                                    setSelectiveDirty(true);
                                    setSelectiveNotice(null);
                                  }}
                                  className="w-[64px] shrink-0 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-1 text-right font-mono text-[11px] tabular-nums text-[#CBD5E1] focus:border-[#D99B26] focus:outline-none"
                                  title="Bitiş (saniye)"
                                />
                                <input
                                  type="text"
                                  aria-label={`Satır ${idx + 1} altyazı metni`}
                                  value={row.text}
                                  onChange={(e) => {
                                    const nextText = e.target.value;
                                    setSelectiveDrafts((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, text: nextText } : item
                                      )
                                    );
                                    setSelectiveDirty(true);
                                    setSelectiveNotice(null);
                                  }}
                                  placeholder="Altyazı metni..."
                                  className="min-w-0 flex-1 rounded border border-white/[0.08] bg-[#131924] px-2 py-1 text-[11px] text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26] focus:outline-none"
                                />
                                <button
                                  type="button"
                                  aria-label="Satırı sil"
                                  title="Satırı sil"
                                  onClick={() => {
                                    setSelectiveDrafts((prev) => prev.filter((_, i) => i !== idx));
                                    setSelectiveDirty(true);
                                    setSelectiveNotice(null);
                                  }}
                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#161F2E] text-[#94A3B8] hover:border-rose-500/50 hover:text-rose-300"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {selectiveError && (
                          <p className="text-[11px] text-rose-300">{selectiveError}</p>
                        )}
                        {selectiveNotice && (
                          <p className="text-[11px] text-emerald-300">{selectiveNotice}</p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              const lastEnd =
                                selectiveDrafts.length > 0
                                  ? Math.max(...selectiveDrafts.map((r) => Number(r.endSec) || 0))
                                  : 0;
                              const nextStart = Number((lastEnd > 0 ? lastEnd + 0.5 : 5).toFixed(2));
                              const maxDur =
                                totalAudioDuration > 0 ? Math.max(nextStart + 1, totalAudioDuration) : nextStart + 3.5;
                              const nextEnd = Number(Math.min(maxDur, nextStart + 3.5).toFixed(2));
                              setSelectiveDrafts((prev) => [
                                ...prev,
                                {
                                  id: `sub_${Date.now()}_${prev.length + 1}`,
                                  startSec: nextStart,
                                  endSec: nextEnd > nextStart ? nextEnd : Number((nextStart + 3).toFixed(2)),
                                  text: '',
                                },
                              ]);
                              setSelectiveDirty(true);
                              setSelectiveNotice(null);
                              setSelectiveError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-white/[0.12] bg-[#161F2E] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] hover:border-[#D99B26]/50 hover:text-[#FDE68A]"
                          >
                            <Plus className="h-3 w-3 text-[#D99B26]" />
                            <span>Satır Ekle</span>
                          </button>

                          <button
                            type="button"
                            disabled={selectiveSaving}
                            onClick={async () => {
                              setSelectiveError(null);
                              setSelectiveNotice(null);
                              for (let i = 0; i < selectiveDrafts.length; i++) {
                                const r = selectiveDrafts[i];
                                if (!r.text.trim()) {
                                  setSelectiveError(`${i + 1}. satırın metni boş bırakılamaz.`);
                                  return;
                                }
                                if (!Number.isFinite(r.startSec) || r.startSec < 0) {
                                  setSelectiveError(`${i + 1}. satırın başlangıç saniyesi geçersiz.`);
                                  return;
                                }
                                if (!Number.isFinite(r.endSec) || r.endSec <= r.startSec) {
                                  setSelectiveError(
                                    `${i + 1}. satırın bitiş saniyesi başlangıçtan büyük olmalıdır.`
                                  );
                                  return;
                                }
                              }
                              setSelectiveSaving(true);
                              try {
                                let targetSlug = String(projectSlug || '').trim();
                                if (!targetSlug && onEnsureProjectSlug) {
                                  targetSlug = await onEnsureProjectSlug();
                                }
                                const cleaned = selectiveDrafts.map((r, idx) => ({
                                  id: r.id || `sub_${idx + 1}`,
                                  startSec: Number(r.startSec.toFixed(2)),
                                  endSec: Number(r.endSec.toFixed(2)),
                                  text: r.text.trim(),
                                }));
                                let savedEntries = cleaned;
                                if (targetSlug) {
                                  const res = await saveSelectiveSubtitles(targetSlug, cleaned);
                                  savedEntries = res.entries;
                                  selectiveLoadedSlugRef.current = targetSlug;
                                }
                                setSelectiveDrafts(savedEntries);
                                setSelectiveDirty(false);
                                const dialogueSynced: DialogueSubtitleEntry[] = savedEntries.map((r) => ({
                                  id: r.id,
                                  startSec: r.startSec,
                                  endSec: r.endSec,
                                  source: '',
                                  text: r.text,
                                  kind: 'alinti',
                                }));
                                onChangeSelectiveSubtitles?.(dialogueSynced);
                                setSelectiveNotice(
                                  `✓ Kaydedildi (${savedEntries.length} satır · subtitles.srt)`
                                );
                              } catch (err) {
                                setSelectiveError(
                                  err instanceof Error
                                    ? err.message
                                    : 'subtitles.srt kaydedilemedi.'
                                );
                              } finally {
                                setSelectiveSaving(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded border border-[#D99B26]/60 bg-[#D99B26]/20 px-3 py-1 text-[11px] font-semibold text-[#FEF3C7] hover:bg-[#D99B26]/30 disabled:opacity-50"
                          >
                            {selectiveSaving ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3 text-[#F5C451]" />
                            )}
                            <span>{selectiveSaving ? 'Kaydediliyor…' : 'Kaydet'}</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Classic SRT options if active */}
              {effectiveBurnSubtitles && (
                <div className="space-y-3 border-t border-white/[0.06] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex flex-wrap rounded-md border border-white/[0.08] bg-[#131924] p-0.5">
                      {selectiveSubtitles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onChangeSubtitleSourceMode('selective')}
                          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                            isUsingSelective
                              ? 'bg-[#D99B26]/20 text-[#F1F5F9]'
                              : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                          }`}
                        >
                          Seçme ({selectiveSubtitles.length})
                        </button>
                      )}
                      {transcriptSegments.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onChangeSubtitleSourceMode('full')}
                          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                            !isUsingSelective
                              ? 'bg-[#D99B26]/20 text-[#F1F5F9]'
                              : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                          }`}
                        >
                          Tam Transkript ({transcriptSegments.length})
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowStyleEditor((v) => !v)}
                      className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#D99B26]/50"
                    >
                      <Palette className="h-3.5 w-3.5 text-[#D99B26]" />
                      <span>Altyazı Stili</span>
                      {showStyleEditor ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  {showStyleEditor && (
                    <SubtitleStyleEditor
                      style={subtitleStyle}
                      onChange={onChangeSubtitleStyle}
                      showSourceToggle={isUsingSelective}
                      sampleSource={
                        isUsingSelective ? selectiveSubtitles[0]?.source || 'Kral' : ''
                      }
                      sampleText={
                        isUsingSelective
                          ? selectiveSubtitles[0]?.text ||
                            '"Bu topraklarda hakikat, kılıçtan daha uzun yaşar."'
                          : activeSubtitleSegments[0]?.text ||
                            'Tarihin en kritik dönemeçlerinden biri bu topraklarda yaşandı.'
                      }
                      compact
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Row 2: Bölüm Başlıkları */}
        <div className="rounded-lg border border-white/[0.07] bg-[#0B0F17]/75">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <button
              type="button"
              onClick={() => setShowChapterPanel((v) => !v)}
              className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-left text-xs font-medium transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
            >
              <Bookmark
                className={`h-4 w-4 shrink-0 ${
                  effectiveBurnChapters ? 'text-[#D99B26]' : 'text-[#64748B]'
                }`}
              />
              <span className="text-xs font-semibold text-[#F1F5F9]">Bölüm Başlıkları</span>
              <span className="rounded-full border border-white/[0.08] bg-[#131924] px-2 py-0.5 font-mono text-[10.5px] text-[#CBD5E1]">
                {hasChaptersAvailable
                  ? `${chapterTitles.length} başlık · ${(chFadeInMs / 1000).toFixed(1)}s/${(chFadeOutMs / 1000).toFixed(1)}s fade`
                  : 'Başlık yok'}
              </span>
              {showChapterPanel ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
              )}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              {hasChaptersAvailable && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setShowChapterPanel(true);
                      setShowChapterStyleEditor((v) => !v);
                    }}
                    className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#FDE68A]"
                  >
                    <Palette className="h-3 w-3 text-[#D99B26]" />
                    <span>Stil Seç</span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={effectiveBurnChapters}
                    onClick={() => onToggleChapterTitles(!burnChapterTitles)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      effectiveBurnChapters
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                        : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {effectiveBurnChapters ? 'Açık' : 'Kapalı'}
                  </button>
                </>
              )}
              {!hasChaptersAvailable && (
                <button
                  type="button"
                  onClick={handleQuickAddChapter}
                  className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                >
                  <Plus className="h-3 w-3 text-[#D99B26]" />
                  <span>Bölüm Ekle</span>
                </button>
              )}
            </div>
          </div>

          {showChapterPanel && (
            <div className="space-y-3 border-t border-white/[0.06] px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddIntroChapter}
                    className="flex items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Giriş Ekle (00:00)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickAddChapter}
                    className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                  >
                    <Plus className="h-3 w-3 text-[#D99B26]" />
                    <span>Bölüm Ekle</span>
                  </button>
                  {chapterTitles.length > 1 && (
                    <button
                      type="button"
                      onClick={handleSortChaptersByTime}
                      className="rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                    >
                      ↕️ Zamana Göre Sırala
                    </button>
                  )}
                </div>

                {hasChaptersAvailable && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowChapterListEditor((v) => !v)}
                      className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        showChapterListEditor
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                          : 'border-white/[0.1] bg-[#131924] text-[#CBD5E1] hover:border-[#D99B26]/50'
                      }`}
                    >
                      <Pencil className="h-3 w-3 text-[#D99B26]" />
                      <span>Başlıkları Düzenle ({chapterTitles.length})</span>
                    </button>
                    {effectiveBurnChapters && (
                      <button
                        type="button"
                        onClick={() => setShowChapterStyleEditor((v) => !v)}
                        className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          showChapterStyleEditor
                            ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                            : 'border-white/[0.1] bg-[#131924] text-[#CBD5E1] hover:border-[#D99B26]/50'
                        }`}
                      >
                        <Palette className="h-3 w-3 text-[#D99B26]" />
                        <span>Başlık Stili &amp; Fade</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {hasChaptersAvailable && !showChapterListEditor && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {chapterTitles.slice(0, 6).map((ch, i) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setShowChapterListEditor(true)}
                      className="rounded border border-white/[0.07] bg-[#131924] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                    >
                      {formatMMSS(ch.startSec)} · {ch.title}
                      {i === 5 && chapterTitles.length > 6 ? ` +${chapterTitles.length - 6}` : ''}
                    </button>
                  ))}
                </div>
              )}

              {showChapterListEditor && hasChaptersAvailable && (
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border border-white/[0.08] bg-[#131924]/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                    <span>Bölüm isimlerini ve başlangıç zamanlarını düzenleyin.</span>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          'bolum_basliklari.txt',
                          chaptersToTxt(chapterTitles),
                          'text/plain;charset=utf-8'
                        )
                      }
                      className="flex items-center gap-1 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50"
                    >
                      <Download className="h-3 w-3 text-[#D99B26]" />
                      <span>.TXT İndir</span>
                    </button>
                  </div>
                  {chapterTitles.map((entry, idx) => {
                    const timeVal =
                      chapterTimeDrafts[entry.id] !== undefined
                        ? chapterTimeDrafts[entry.id]
                        : formatMMSS(entry.startSec);
                    const isDragging = draggedChapterId === entry.id;
                    const isDragOver =
                      dragOverChapterId === entry.id && draggedChapterId !== entry.id;
                    const nextChapter = chapterTitles[idx + 1];
                    const prevChapter = idx > 0 ? chapterTitles[idx - 1] : undefined;
                    const isFirstOutOfOrder = Boolean(
                      idx === 0 && nextChapter && entry.startSec > nextChapter.startSec
                    );
                    const isRowOutOfOrder = Boolean(
                      isFirstOutOfOrder ||
                        (prevChapter && entry.startSec < prevChapter.startSec)
                    );

                    return (
                      <div
                        key={entry.id}
                        data-chapter-card
                        draggable
                        onDragStart={(e) => {
                          const tag = (e.target as HTMLElement | null)?.tagName;
                          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
                            e.preventDefault();
                            return;
                          }
                          setDraggedChapterId(entry.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', entry.id);
                        }}
                        onDragOver={(e) => {
                          if (!draggedChapterId || draggedChapterId === entry.id) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverChapterId !== entry.id) {
                            setDragOverChapterId(entry.id);
                          }
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setDragOverChapterId((prev) => (prev === entry.id ? null : prev));
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropChapterOnId(entry.id);
                        }}
                        onDragEnd={() => {
                          setDraggedChapterId(null);
                          setDragOverChapterId(null);
                        }}
                        className={`space-y-2 rounded-md border p-2.5 transition-colors ${
                          isDragOver
                            ? 'border-[#D99B26] bg-[#D99B26]/[0.08] ring-1 ring-[#D99B26]/40'
                            : 'border-white/[0.08] bg-[#0B0F17]'
                        } ${isDragging ? 'opacity-50' : ''}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="flex cursor-grab items-center rounded p-0.5 text-[#64748B] hover:text-[#CBD5E1]">
                              <GripVertical className="h-3.5 w-3.5" />
                            </span>
                            <span className="font-mono text-[11px] font-semibold tabular-nums text-[#D99B26]">
                              #{idx + 1}
                            </span>
                            <div className="flex items-center gap-1.5 font-mono text-[11px]">
                              <span className="text-[#64748B]">Başlangıç:</span>
                              <input
                                type="text"
                                aria-label="Bölüm başlangıç zamanı"
                                value={timeVal}
                                onChange={(e) =>
                                  setChapterTimeDrafts((prev) => ({
                                    ...prev,
                                    [entry.id]: e.target.value,
                                  }))
                                }
                                onBlur={() => handleCommitChapterTime(entry.id)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') e.currentTarget.blur();
                                }}
                                className="w-20 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                            </div>
                            <div className="flex items-center gap-1 font-mono text-[11px]">
                              <span className="text-[#64748B]">Süre:</span>
                              <input
                                type="number"
                                aria-label="Bölüm başlığı görünme süresi"
                                min={2}
                                max={15}
                                step={0.5}
                                value={entry.durationSec}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  if (Number.isFinite(val)) {
                                    handleUpdateChapterRow(entry.id, {
                                      durationSec: Math.max(2, Math.min(15, val)),
                                    });
                                  }
                                }}
                                className="w-14 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                              <span className="text-[#64748B]">sn</span>
                            </div>
                            {isRowOutOfOrder && (
                              <span className="rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                                ⚠️ Sıra dışı ({formatMMSS(entry.startSec)})
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveChapter(idx, idx - 1)}
                              aria-label="Bölümü yukarı taşı"
                              className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98] disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === chapterTitles.length - 1}
                              onClick={() => handleMoveChapter(idx, idx + 1)}
                              aria-label="Bölümü aşağı taşı"
                              className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98] disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteChapterRow(entry.id)}
                              title="Bu bölüm başlığını sil"
                              className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-400 active:scale-[0.98]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                          <div className="sm:col-span-4">
                            <input
                              type="text"
                              value={entry.eyebrow || ''}
                              onChange={(e) =>
                                handleUpdateChapterRow(entry.id, { eyebrow: e.target.value })
                              }
                              placeholder="Üst etiket (örn. BÖLÜM 1)"
                              className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#FDE68A] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                            />
                          </div>
                          <div className="sm:col-span-8">
                            <input
                              type="text"
                              value={entry.title}
                              onChange={(e) =>
                                handleUpdateChapterRow(entry.id, { title: e.target.value })
                              }
                              placeholder="Bölüm başlığı adı"
                              className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {effectiveBurnChapters && showChapterStyleEditor && (
                <ChapterTitleStyleEditor
                  style={chapterTitleStyle}
                  onChange={onChangeChapterTitleStyle}
                  onApplyDurationToAll={(sec) =>
                    onChangeChapterTitles(chapterTitles.map((c) => ({ ...c, durationSec: sec })))
                  }
                  sampleEyebrow={chapterTitles[0]?.eyebrow || 'BÖLÜM 1'}
                  sampleTitle={chapterTitles[0]?.title || 'İslam Öncesi Hicaz'}
                  compact
                />
              )}
            </div>
          )}
        </div>

        {/* Row 3: YouTube Etkileşim Animasyonları (Beğen · Hype'la · Paylaş · Abone Ol) */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/75 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <ThumbsUp
              className={`h-4 w-4 shrink-0 ${
                youtubeCtaEnabled ? 'text-emerald-400' : 'text-[#64748B]'
              }`}
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#F1F5F9]">
                YouTube Etkileşim Animasyonları{' '}
                <span className="font-normal text-[#94A3B8]">
                  (Beğen · Hype&apos;la · Paylaş · Abone Ol)
                </span>
              </p>
              <p className="text-[10.5px] text-[#64748B]">
                {youtubeCtaPlacements.length > 0
                  ? `${youtubeCtaPlacements.length} özel zamanlı & konumlandırılmış kart aktif (6 şablon · 9 bölge / özel X-Y)`
                  : 'Özel kart eklemezseniz videonun %22 ve %72 noktalarında otomatik hatırlatma şeridi çalışır'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {onOpenYoutubeCtaModal && (
              <button
                type="button"
                data-testid="step3-youtube-cta-btn"
                disabled={isLocalRenderRunning}
                onClick={onOpenYoutubeCtaModal}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/14 px-3 py-1 text-xs font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/24 disabled:opacity-50"
              >
                <span aria-hidden="true">📺</span>
                <span>YouTube Etkileşimleri ({youtubeCtaPlacements.length})</span>
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={youtubeCtaEnabled}
              disabled={isLocalRenderRunning}
              onClick={handleToggleYoutubeCta}
              className={`shrink-0 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                youtubeCtaEnabled
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {youtubeCtaEnabled ? 'Açık' : 'Kapalı'}
            </button>
          </div>
        </div>

        {/* Row 4: Gerçek Lokal SFX, Atmosfer Ortam Sesleri & Geçiş Micro-SFX */}
        <div className="rounded-lg border border-white/[0.07] bg-[#0B0F17]/75">
          {/* 4a. Gerçek Lokal SFX (sfx-library/) */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <Volume2
                className={`h-4 w-4 shrink-0 ${
                  realSfxEnabled && matchedRealSfxEvents.length > 0
                    ? 'text-[#D99B26]'
                    : 'text-[#64748B]'
                }`}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[#F1F5F9]">
                    Gerçek Lokal SFX (<span className="font-mono text-[#CBD5E1]">sfx-library/</span>)
                  </span>
                  <span className="rounded-full border border-white/[0.08] bg-[#131924] px-2 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
                    {realSfxReadyCats}/{realSfxTotalCats} kategori
                  </span>
                </div>
                <p className="text-[10.5px] text-[#94A3B8]">
                  {realSfxReadyCats === 0
                    ? 'Kütüphane henüz boş — sfx-library/ içine gerçek .mp3/.wav sesler eklediğinizde sahnelere otomatik yerleşir.'
                    : matchedRealSfxEvents.length > 0
                      ? `${matchedRealSfxEvents.length} sahneye eşleşti · ${realSfxSummary}`
                      : `${realSfxReadyCats} kategori hazır (mevcut sahnelerle eşleşme bekleniyor).`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isLocalRenderRunning}
                onClick={() => setSfxLibraryModalOpen(true)}
                className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#FDE68A]"
              >
                <FolderOpen className="h-3 w-3 text-[#D99B26]" />
                <span>Kütüphane</span>
              </button>
              {((realSfxReadyCats > 0 && realSfxEnabled) || activeExtraSfxEntries.length > 0) && (
                <button
                  type="button"
                  onClick={() => setShowRealSfxDetails((v) => !v)}
                  className="cursor-pointer rounded-md border border-white/[0.12] bg-[#131924] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] transition-all hover:border-amber-400/50 hover:bg-[#192231] hover:text-[#FDE68A] active:scale-[0.98]"
                >
                  {showRealSfxDetails
                    ? '🎛️ Listeyi Gizle'
                    : `🎛️ Aktif SFX'leri Gör (${matchedRealSfxEvents.length} sahne${
                        activeExtraSfxEntries.length > 0 ? ` · +${activeExtraSfxEntries.length} ek` : ''
                      })`}
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={realSfxEnabled}
                disabled={isLocalRenderRunning}
                onClick={() => handleToggleRealSfx(!realSfxEnabled)}
                className={`rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                  realSfxEnabled
                    ? 'border-amber-400/60 bg-amber-500/20 text-[#FDE68A]'
                    : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                {realSfxEnabled ? 'Açık' : 'Kapalı'}
              </button>
            </div>
          </div>

          {showRealSfxDetails && ((realSfxEnabled && realSfxReadyCats > 0) || activeExtraSfxEntries.length > 0) && (
            <div className="space-y-2.5 border-t border-white/[0.06] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#94A3B8]">SFX Seviyesi:</span>
                  {([-10, -14, -18] as const).map((presetDb) => (
                    <button
                      key={presetDb}
                      type="button"
                      onClick={() => handleChangeRealSfxDb(presetDb)}
                      className={`rounded border px-2 py-0.5 font-mono text-[10.5px] ${
                        realSfxMasterDb === presetDb
                          ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#FDE68A]'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8]'
                      }`}
                    >
                      {presetDb} dB
                    </button>
                  ))}
                  <input
                    type="range"
                    min={-24}
                    max={-6}
                    step={1}
                    value={realSfxMasterDb}
                    onChange={(e) => handleChangeRealSfxDb(Number(e.target.value))}
                    className="studio-slider w-24 accent-amber-400"
                  />
                  <span className="font-mono text-[#FDE68A]">{realSfxMasterDb} dB</span>
                </div>
                <button
                  type="button"
                  disabled={isRefreshingRealSfx}
                  onClick={() => void handleRefreshAndAutoPlaceRealSfx()}
                  className="flex cursor-pointer items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-100 transition-all hover:bg-emerald-500/25 active:scale-[0.98] disabled:opacity-50"
                >
                  {isRefreshingRealSfx ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  <span>Yenile &amp; Eşleştir</span>
                </button>
              </div>

              {matchedRealSfxEvents.length > 0 ? (
                <div className="max-h-60 space-y-1.5 overflow-y-auto rounded-md border border-white/[0.08] bg-[#131924]/70 p-2">
                  {matchedRealSfxEvents.map((ev, idx) => {
                    const key = `${ev.sceneIndex}-${ev.categoryId}-${idx}`;
                    const isPlaying = playingRealSfxKey === key;
                    const targetScene = scenes[ev.sceneIndex];
                    const sceneOrder = ev.orderNumber ?? targetScene?.orderNumber ?? ev.sceneIndex + 1;
                    const sceneTitle =
                      targetScene?.cleanTitle || `Sahne #${sceneOrder}`;
                    return (
                      <div
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0B0F17] px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[#D99B26]">
                            #{sceneOrder} · {formatMMSS(ev.startSec)}
                          </span>
                          <span
                            className="max-w-[180px] truncate text-[11px] font-medium text-[#E2E8F0]"
                            title={sceneTitle}
                          >
                            {sceneTitle}
                          </span>
                          <span className="shrink-0 rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
                            {ev.fileName || ev.categoryId}
                          </span>
                          <span className="min-w-0 truncate text-[10.5px] text-[#94A3B8]" title={ev.reasonTr}>
                            {ev.reasonTr}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePreviewRealSfxEvent(key, ev)}
                            title={isPlaying ? 'Durdur' : `${ev.fileName || ev.categoryId} önizle`}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-all active:scale-[0.98] ${
                              isPlaying
                                ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                                : 'border-white/[0.12] bg-[#131924] text-[#CBD5E1] hover:border-amber-400/50 hover:text-[#FDE68A]'
                            }`}
                          >
                            {isPlaying ? (
                              <>
                                <Square className="h-2.5 w-2.5 fill-current" />
                                <span>Dur</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-2.5 w-2.5 fill-current" />
                                <span>Dinle</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleMuteRealSfxScene(ev.sceneIndex, sceneOrder)}
                            title={`Sahne #${sceneOrder} için otomatik SFX'i sustur ve kilitle`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 text-[10.5px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.98]"
                          >
                            <span>🔇 Sustur</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="rounded-md border border-white/[0.06] bg-[#0B0F17]/70 px-3 py-2 text-[11px] text-[#94A3B8]">
                  Aktif otomatik gerçek SFX bulunmuyor (susturulmuş veya özel SFX atanmış sahneler listeden çıkarılır).
                </p>
              )}

              {activeExtraSfxEntries.length > 0 && (
                <div
                  data-testid="step3-active-extra-sfx-list"
                  className="space-y-1.5 rounded-md border border-cyan-400/25 bg-[#131924]/75 p-2"
                >
                  <div className="flex items-center justify-between px-1 text-[10.5px] font-semibold text-cyan-200">
                    <span>Ek Ses Katmanları · Multi-SFX ({activeExtraSfxEntries.length})</span>
                    <span className="font-normal text-[#94A3B8]">Ana sesle aynı anda mikslenir</span>
                  </div>
                  {activeExtraSfxEntries.map((entry) => {
                    const isPlaying = playingRealSfxKey === entry.key;
                    return (
                      <div
                        key={entry.key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-cyan-400/20 bg-[#0B0F17] px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-cyan-300">
                            #{entry.orderNumber} · {formatMMSS(entry.startSec)}
                          </span>
                          <span
                            className="max-w-[180px] truncate text-[11px] font-medium text-[#E2E8F0]"
                            title={entry.sceneTitle}
                          >
                            {entry.sceneTitle}
                          </span>
                          <span className="shrink-0 rounded border border-cyan-400/35 bg-cyan-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                            +Ek: {entry.label}
                          </span>
                          <span className="font-mono text-[10px] text-[#94A3B8]">
                            {entry.volumeDb} dB
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handlePreviewRealSfxEvent(entry.key, {
                                categoryId: 'extra',
                                relPath: entry.relPath,
                                fileName: entry.label,
                              })
                            }
                            title={isPlaying ? 'Durdur' : `${entry.label} önizle`}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-all active:scale-[0.98] ${
                              isPlaying
                                ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                                : 'border-white/[0.12] bg-[#131924] text-[#CBD5E1] hover:border-cyan-400/50 hover:text-cyan-100'
                            }`}
                          >
                            {isPlaying ? (
                              <>
                                <Square className="h-2.5 w-2.5 fill-current" />
                                <span>Dur</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-2.5 w-2.5 fill-current" />
                                <span>Dinle</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRemoveExtraSfxFromScene(
                                entry.sceneIndex,
                                entry.extraIndex,
                                entry.orderNumber
                              )
                            }
                            title={`Sahne #${entry.orderNumber} üzerindeki ${entry.label} ek katmanını çıkar`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 text-[10.5px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.98]"
                          >
                            <span>× Çıkar</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 4b. Atmosfer Ortam Sesleri (sfx-library/ambience/): X/7 hazır */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Volume2
                className={`h-3.5 w-3.5 shrink-0 ${
                  ambienceAudioEnabled && ambienceReadyCount > 0
                    ? 'text-emerald-400'
                    : 'text-[#64748B]'
                }`}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-[#E2E8F0]">
                    Atmosfer Ortam Sesleri (
                    <span className="font-mono text-[#CBD5E1]">sfx-library/ambience/</span>):
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                      ambienceReadyCount > 0
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border-white/[0.08] bg-[#131924] text-[#94A3B8]'
                    }`}
                  >
                    {ambienceReadyCount}/{ambienceTotalProfiles} hazır
                  </span>
                </div>
                <p className="text-[10.5px] text-[#94A3B8]">
                  {ambienceReadyCount === 0
                    ? 'fire.mp3, sea.mp3, river.mp3, wind.mp3, rain.mp3, temple.mp3, crowd.mp3 eklendiğinde otomatik mikslenir.'
                    : `Hazır profiller: ${ambienceReadyLabels.join(', ')} — eşleşen sahnelere yumuşak fade ile otomatik mikslenir.`}
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={ambienceAudioEnabled}
              disabled={isLocalRenderRunning}
              onClick={handleToggleAmbienceAudio}
              className={`shrink-0 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                ambienceAudioEnabled
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {ambienceAudioEnabled ? 'Açık' : 'Kapalı'}
            </button>
          </div>

          {/* 4c. Geçiş Micro-SFX (sfx-library/): X/4 hazır */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Sparkles
                className={`h-3.5 w-3.5 shrink-0 ${
                  enableMicroSfx && microSfxReadyCount > 0 ? 'text-[#D99B26]' : 'text-[#64748B]'
                }`}
              />
              <span className="text-xs font-medium text-[#E2E8F0]">
                Geçiş Micro-SFX (<span className="font-mono text-[#CBD5E1]">sfx-library/</span>):
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                  microSfxReadyCount > 0
                    ? 'border-[#D99B26]/40 bg-[#D99B26]/15 text-[#FDE68A]'
                    : 'border-white/[0.08] bg-[#131924] text-[#94A3B8]'
                }`}
              >
                {microSfxReadyCount}/{microSfxTotalCategories} hazır
              </span>
              <span className="text-[10.5px] text-[#64748B]">
                Bölüm · İnfografik · CTA · Intro
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={enableMicroSfx}
              disabled={isLocalRenderRunning}
              onClick={handleToggleMicroSfx}
              className={`shrink-0 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                enableMicroSfx
                  ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                  : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {enableMicroSfx ? 'Açık' : 'Kapalı'}
            </button>
          </div>
        </div>

        {/* Row 5: Atmosfer Efektleri (v4.2-E) */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/75 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles
              className={`h-4 w-4 shrink-0 ${
                atmosphereFxMode !== 'off' ? 'text-[#D99B26]' : 'text-[#64748B]'
              }`}
            />
            <div className="min-w-0">
              <span className="text-xs font-semibold text-[#F1F5F9]">Atmosfer Efektleri</span>
              <p className="text-[10.5px] text-[#94A3B8]">
                Ateş, ışık hüzmesi, yağmur, rüzgâr ve su sahnelerine göz yormayan sinematik doku ekler; infografiklere dokunmaz.
              </p>
            </div>
          </div>

          <div
            role="radiogroup"
            aria-label="Atmosfer Efektleri"
            className="flex shrink-0 items-center gap-1 rounded-md border border-white/[0.08] bg-[#131924] p-0.5"
          >
            {(
              [
                { value: 'off', label: 'Kapalı' },
                { value: 'subtle', label: 'Sade (Önerilen)' },
                { value: 'vivid', label: 'Belirgin' },
              ] as const
            ).map((opt) => {
              const active = atmosphereFxMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={isLocalRenderRunning}
                  onClick={() => handleChangeAtmosphereFxMode(opt.value)}
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    active
                      ? opt.value === 'off'
                        ? 'bg-white/[0.1] text-[#F1F5F9]'
                        : 'bg-[#D99B26]/25 text-[#FDE68A]'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <SfxLibraryModal
        open={sfxLibraryModalOpen}
        status={sfxLibraryStatus}
        onClose={() => setSfxLibraryModalOpen(false)}
        onStatusChange={(next) => {
          setSfxLibraryStatus(next);
          if (next.ambienceStatus) {
            setAmbienceStatus(next.ambienceStatus);
          }
        }}
      />

      {musicPromptModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeMusicPromptModal();
          }}
        >
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#0E131D] shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="text-base" aria-hidden="true">🎼</span>
                <div>
                  <h3 className="text-sm font-semibold text-[#F1F5F9]">
                    Belgesel Fon Müziği Promptu (Lyria 4 / Lyria 3.5 / Suno / Udio)
                  </h3>
                  <p className="text-[11px] text-[#94A3B8]">
                    Sözsüz · 200Hz–4kHz anlatıcı korumalı · -24 dB &amp; Chapter Swell (+5 dB) uyumlu 2 tema
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeMusicPromptModal}
                aria-label="Kapat"
                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1.5 text-[#94A3B8] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-white active:scale-[0.98]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 overflow-y-auto px-5 py-4">
              <label className="block space-y-1">
                <span className="block text-[11px] font-medium text-[#CBD5E1]">
                  Belgesel Başlığı / Konu
                </span>
                <input
                  type="text"
                  value={musicTopicInput}
                  onChange={(e) => setMusicTopicInput(e.target.value)}
                  placeholder="Örn: Antik Mezopotamya ve Kayıp Bronz Çağı"
                  className="w-full rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-2 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="block text-[11px] font-medium text-[#CBD5E1]">
                  Dönem / Coğrafya / Etnisite Notu <span className="text-[#64748B]">(Opsiyonel)</span>
                </span>
                <input
                  type="text"
                  value={musicEraNoteInput}
                  onChange={(e) => setMusicEraNoteInput(e.target.value)}
                  placeholder="Örn: Antik Kenan / Mezopotamya (lir, ney, bendir, çello) veya Modern Uzay (analog synth, piyano)"
                  className="w-full rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-2 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={musicPromptCopying || musicPromptGenerating}
                  onClick={() => void handleCopyMusicMasterPrompt()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[#D99B26]/60 bg-[#D99B26]/20 px-3 py-2 text-xs font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/30 disabled:opacity-50"
                >
                  {musicPromptCopying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>📋 Neon High İçin Müzik Promptu Kopyala (0 Kota)</span>
                </button>

                {musicPromptGenerating ? (
                  <button
                    type="button"
                    onClick={() => {
                      musicPromptAbortRef.current?.abort();
                      setMusicPromptGenerating(false);
                    }}
                    className="flex items-center gap-1.5 rounded-md border border-rose-400/50 bg-rose-500/15 px-3 py-2 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/25"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Durdur</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={musicPromptCopying}
                    onClick={() => void handleGenerateMusicPromptInStudio()}
                    className="flex items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>✨ Stüdyo İçi Üret</span>
                  </button>
                )}
              </div>

              {musicPromptCopiedMsg && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-500/35 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>{musicPromptCopiedMsg}</span>
                </div>
              )}

              {musicPromptError && (
                <div className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{musicPromptError}</span>
                </div>
              )}

              {musicPromptResult && (
                <div className="space-y-2 rounded-lg border border-white/[0.1] bg-[#0B0F17] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#CBD5E1]">
                      Üretilen Müzik Promptları
                      {musicPromptModelUsed ? (
                        <span className="ml-2 font-mono text-[10px] text-[#94A3B8]">
                          ({musicPromptModelUsed})
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyMusicText(musicPromptResult);
                        if (ok) {
                          setMusicResultCopied(true);
                          window.setTimeout(() => setMusicResultCopied(false), 2000);
                        }
                      }}
                      className="flex items-center gap-1 rounded border border-white/[0.12] bg-[#131924] px-2 py-1 text-[11px] font-medium text-[#E2E8F0] hover:border-emerald-400/50 hover:text-emerald-200"
                    >
                      {musicResultCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{musicResultCopied ? 'Kopyalandı' : 'Kopyala'}</span>
                    </button>
                  </div>
                  <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                    {musicPromptResult}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
