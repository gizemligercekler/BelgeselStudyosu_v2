import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Subtitles,
  RefreshCw,
  AlertCircle,
  Bookmark,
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
  Volume2,
  Bot,
  Copy,
  Terminal,
} from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  CameraMotionType,
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  FIXED_DISSOLVE_SEC,
  SceneMediaType,
  SceneMotionSpec,
  SfxEvent,
  StockMediaCandidate,
  StudioFlowSettings,
  SubtitleStyleConfig,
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
  resolveSceneCameraMotion,
  resolveSceneMediaType,
  validateTimelineEditorialRules,
} from '../utils/timelineMath';
import { segmentsToSrt } from '../utils/mediaUtils';
import {
  buildTimelineJson,
  downloadTextFile,
  generateChaptersAss,
} from '../utils/exportBundle';
import {
  ALL_CAMERA_MOTIONS,
  buildProjectMediaUrl,
  CAMERA_MOTION_LABEL_MAP,
  evalCameraMotionCssTransform,
  isVideoPath,
  MOTION_TEMPLATE_LABELS,
  SCENE_MEDIA_TYPE_META,
} from '../utils/sceneMediaMeta';
import {
  autoFillProjectStock,
  loadProjectTimeline,
  renderProjectMotionGraphics,
  RetryNotice,
  saveProjectTimeline,
  StockDownloadResponse,
} from '../services/editorApi';
import { getSubtitlePreviewPresentation } from './SubtitleStyleEditor';
import {
  ChapterTitleVisual,
  evalChapterTitleAtTime,
  getChapterFadeTiming,
} from './ChapterTitleStyleEditor';
import { EditorialSummaryBar } from './EditorialSummaryBar';
import { StockMediaPickerDrawer } from './StockMediaPickerDrawer';
import { MotionEditorDrawer } from './MotionEditorDrawer';

interface Step2TimelineProps {
  projectSlug: string;
  audioFileName: string;
  audioObjectUrl: string | null;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  subtitleStyle: SubtitleStyleConfig;
  subtitleSourceLabel?: string;
  burnChapterTitles: boolean;
  chapterTitles: ChapterTitleEntry[];
  chapterTitleStyle: ChapterTitleStyleConfig;
  alignmentModelUsed: string;
  isRealigning: boolean;
  realignRetryNotice: RetryNotice | null;
  realignError: string | null;
  transcriptSegments: TranscriptSegment[];
  activeSubtitleSegments: TranscriptSegment[];
  scenes: TimelineScene[];
  sfxTrack: SfxEvent[];
  studioFlow: StudioFlowSettings;
  images: UploadedImage[];
  onChangeZoomSpeed: (nextSpeed: number) => void;
  onToggleSubtitles: (enabled: boolean) => void;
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
  onReattachImages: (files: File[]) => void;
  onProceedToExport: () => void;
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

function findSubtitleAtTime(segments: TranscriptSegment[], t: number): string {
  if (segments.length === 0) return '';
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (t >= seg.startSec && t <= seg.endSec + 0.15) {
      return seg.text;
    }
    if (seg.startSec > t) break;
  }
  return '';
}

interface ResolvedSceneVideoTarget {
  url: string;
  clipIndex: number;
  clipCount: number;
  localOffsetSec: number;
}

function resolveSceneVideoTarget(
  scene: TimelineScene | null,
  elapsedInSceneSec: number,
  projectSlug: string,
  cacheBust: number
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
      return {
        url: cacheBust > 0 ? `${base}?v=${cacheBust}` : base,
        durationSec: Math.max(2, Number(c.durationSec) || 8),
        trimStartSec: Math.max(0, Number(c.trimStartSec) || 0),
      };
    })
    .filter((x): x is { url: string; durationSec: number; trimStartSec: number } => Boolean(x));

  if (resolvedUrls.length === 0) return null;

  const totalClipsDur = resolvedUrls.reduce((acc, c) => acc + c.durationSec, 0);
  const safeElapsed = Math.max(0, elapsedInSceneSec);
  const wrapped = totalClipsDur > 0 ? safeElapsed % totalClipsDur : 0;

  let cursor = 0;
  for (let i = 0; i < resolvedUrls.length; i++) {
    const clip = resolvedUrls[i];
    if (wrapped < cursor + clip.durationSec || i === resolvedUrls.length - 1) {
      return {
        url: clip.url,
        clipIndex: i,
        clipCount: resolvedUrls.length,
        localOffsetSec: clip.trimStartSec + Math.max(0, wrapped - cursor),
      };
    }
    cursor += clip.durationSec;
  }

  return {
    url: resolvedUrls[0].url,
    clipIndex: 0,
    clipCount: resolvedUrls.length,
    localOffsetSec: resolvedUrls[0].trimStartSec,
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

export const Step2Timeline: React.FC<Step2TimelineProps> = ({
  projectSlug,
  audioFileName,
  audioObjectUrl,
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  subtitleStyle,
  subtitleSourceLabel,
  burnChapterTitles,
  chapterTitles,
  chapterTitleStyle,
  alignmentModelUsed,
  isRealigning,
  realignRetryNotice,
  realignError,
  transcriptSegments,
  activeSubtitleSegments,
  scenes,
  sfxTrack,
  studioFlow,
  images,
  onChangeZoomSpeed,
  onToggleSubtitles,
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
  onReattachImages,
  onProceedToExport,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const playerWrapperRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const reattachAudioInputRef = useRef<HTMLInputElement>(null);
  const reattachImagesInputRef = useRef<HTMLInputElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [showTranscript, setShowTranscript] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editingDraft, setEditingDraft] = useState<Record<string, string>>({});

  // Faz 2 & 3B Hybrid UI states
  const [openStockPickerSceneId, setOpenStockPickerSceneId] = useState<string | null>(null);
  const [openMotionEditorSceneId, setOpenMotionEditorSceneId] = useState<string | null>(null);
  const [mediaCacheBust, setMediaCacheBust] = useState<number>(0);

  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [autoFillBanner, setAutoFillBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [isRenderingAllMotion, setIsRenderingAllMotion] = useState(false);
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

  const [isSyncingAiBot, setIsSyncingAiBot] = useState(false);
  const [aiSyncBanner, setAiSyncBanner] = useState<{
    kind: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [copiedBotCmd, setCopiedBotCmd] = useState(false);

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

  const stockScenesStats = useMemo(() => {
    let totalStock = 0;
    let missingStock = 0;
    for (const sc of scenes) {
      const mt = resolveSceneMediaType(sc);
      if (mt === 'stock_video') {
        totalStock += 1;
        const hasClip = Boolean(
          sc.videoClips && sc.videoClips.some((c) => c.path && c.path.startsWith('media/'))
        );
        if (!hasClip) missingStock += 1;
      } else if (mt === 'stock_image') {
        totalStock += 1;
        const hasImg = Boolean(
          imageUrlByFilename.has(sc.filename) ||
            (sc.filename && sc.filename.startsWith('media/') && sc.status === 'ready')
        );
        if (!hasImg) missingStock += 1;
      }
    }
    return { totalStock, missingStock };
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

  const totalAiScenesCount = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        return mt === 'ai_image' || mt === 'ai_video';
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
  const activeImgUrl = resolveSceneImageUrl(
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
  const activeVideoTarget = resolveSceneVideoTarget(
    activeScene,
    activeElapsedSec,
    projectSlug,
    mediaCacheBust
  );

  // Synchronize HTML5 <video> element with narration timeline & play/pause state
  useEffect(() => {
    const vid = activeVideoRef.current;
    if (!vid || !activeVideoTarget) return;

    const syncTimeAndPlayback = () => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
      const targetTime =
        dur > 0 ? activeVideoTarget.localOffsetSec % dur : activeVideoTarget.localOffsetSec;
      if (Math.abs(vid.currentTime - targetTime) > 0.35) {
        try {
          vid.currentTime = targetTime;
        } catch {
          // Video metadata not loaded yet
        }
      }
      if (isPlaying) {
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
  }, [activeVideoTarget?.url, activeVideoTarget?.localOffsetSec, isPlaying]);

  const activeSubtitleText = useMemo(() => {
    if (!burnSubtitles || activeSubtitleSegments.length === 0) return '';
    return findSubtitleAtTime(activeSubtitleSegments, playheadSec);
  }, [burnSubtitles, activeSubtitleSegments, playheadSec]);

  const subtitlePresentation = useMemo(
    () => getSubtitlePreviewPresentation(subtitleStyle, isFullscreen ? 1.45 : 1.0),
    [subtitleStyle, isFullscreen]
  );

  const { fadeInMs: chapterFadeInMs, fadeOutMs: chapterFadeOutMs } = useMemo(
    () => getChapterFadeTiming(chapterTitleStyle),
    [chapterTitleStyle]
  );

  const activeChapterOverlay = useMemo(() => {
    if (!burnChapterTitles || chapterTitles.length === 0) return null;
    return evalChapterTitleAtTime(chapterTitles, playheadSec, chapterFadeInMs, chapterFadeOutMs);
  }, [burnChapterTitles, chapterTitles, playheadSec, chapterFadeInMs, chapterFadeOutMs]);

  const handleStepScene = useCallback(
    (delta: number) => {
      if (scenes.length === 0) return;
      const nextIdx = clamp((activeIdx < 0 ? 0 : activeIdx) + delta, 0, scenes.length - 1);
      seekTo(scenes[nextIdx].startSec, isPlaying);
    },
    [scenes, activeIdx, seekTo, isPlaying]
  );

  // Keyboard shortcuts while in Full Screen
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void exitFullscreen();
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepScene(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepScene(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, exitFullscreen, togglePlayPause, handleStepScene]);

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

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await autoFillProjectStock(slug, scenes, studioFlow);

      if (res.results.length > 0) {
        const resultById = new Map(res.results.map((r) => [r.sceneId, r]));
        onBatchUpdateScenes((prev) =>
          prev.map((sc) => {
            const match = resultById.get(sc.id);
            if (!match || !match.ok) return sc;
            if (match.mediaType === 'stock_video') {
              return {
                ...sc,
                filename: match.filename || sc.filename,
                videoClips: match.videoClips || sc.videoClips,
                status: 'ready',
              };
            }
            return {
              ...sc,
              filename: match.filename || sc.filename,
              status: 'ready',
            };
          })
        );
        setMediaCacheBust(Date.now());
      }

      if (res.filledCount > 0 && res.failedCount === 0) {
        setAutoFillBanner({
          kind: 'success',
          message: `${res.filledCount} doğal medya sahnesi otomatik olarak indirildi ve eşleştirildi (${res.skippedCount} sahne zaten hazırdı).`,
        });
      } else if (res.filledCount > 0 && res.failedCount > 0) {
        setAutoFillBanner({
          kind: 'warning',
          message: `${res.filledCount} sahne indirildi, ${res.failedCount} sahne doldurulamadı.${
            res.warnings.length > 0 ? ` ${res.warnings[0]}` : ''
          }`,
        });
      } else if (res.failedCount > 0) {
        setAutoFillBanner({
          kind: 'warning',
          message:
            res.warnings[0] ||
            `${res.failedCount} stok sahnesi için uygun medya bulunamadı veya API anahtarı eksik.`,
        });
      } else {
        setAutoFillBanner({
          kind: 'success',
          message: 'Tüm doğal video ve doğal resim sahneleri zaten hazır durumda.',
        });
      }
    } catch (err) {
      setAutoFillBanner({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Otomatik doğal medya indirme sırasında bir hata oluştu.',
      });
    } finally {
      setIsAutoFilling(false);
    }
  };

  const buildCurrentTimelinePayload = (scenesOverride?: TimelineScene[]) => {
    const effectiveAudioName = audioFileName || 'anlatim.mp3';
    return buildTimelineJson(
      effectiveAudioName,
      totalAudioDuration,
      zoomSpeedPerSec,
      scenesOverride ?? scenes,
      burnSubtitles && activeSubtitleSegments.length > 0,
      subtitleStyle,
      burnChapterTitles && chapterTitles.length > 0,
      chapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow
    );
  };

  // Faz 3B: Render all missing motion_graphic scenes in one click
  const handleRenderAllMotionGraphics = async () => {
    if (isRenderingAllMotion || renderingMotionSceneId || motionScenesStats.totalMotion === 0) return;
    setIsRenderingAllMotion(true);
    setMotionBanner(null);

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const timelinePayload = buildCurrentTimelinePayload();
      const res = await renderProjectMotionGraphics(slug, {
        timeline: timelinePayload,
        force: false,
      });

      if (res.renderedScenes.length > 0) {
        const byOrder = new Map(res.renderedScenes.map((r) => [r.orderNumber, r]));
        const byId = new Map(
          res.renderedScenes.filter((r) => r.id).map((r) => [String(r.id), r])
        );
        onBatchUpdateScenes((prev) =>
          prev.map((sc) => {
            const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
            if (!match) return sc;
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
            };
          })
        );
        setMediaCacheBust(Date.now());
        setMotionBanner({
          kind: 'success',
          message: `${res.renderedScenes.length} animasyon sahnesi 1080p 30fps olarak hazırlandı ve oynatıcıya bağlandı.`,
        });
      } else {
        setMotionBanner({
          kind: 'warning',
          message: 'Render edilecek animasyon sahnesi bulunamadı.',
        });
      }
    } catch (err) {
      setMotionBanner({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Animasyonlar render edilirken bir hata oluştu.',
      });
    } finally {
      setIsRenderingAllMotion(false);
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

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const nextScenes = scenes.map((sc, idx) =>
        idx === sceneIdx ? { ...sc, motionSpec: updatedSpec } : sc
      );
      const timelinePayload = buildCurrentTimelinePayload(nextScenes);
      const res = await renderProjectMotionGraphics(slug, {
        timeline: timelinePayload,
        sceneId: scene.orderNumber,
        force: true,
      });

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
      });
      setMediaCacheBust(Date.now());
      seekTo(scene.startSec, false);
    } finally {
      setRenderingMotionSceneId(null);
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

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const timelinePayload = buildCurrentTimelinePayload();

      const subtitlesSrt =
        burnSubtitles && activeSubtitleSegments.length > 0
          ? segmentsToSrt(activeSubtitleSegments)
          : null;
      const chaptersAss =
        burnChapterTitles && chapterTitles.length > 0
          ? generateChaptersAss(chapterTitles, chapterTitleStyle)
          : null;

      const saved = await saveProjectTimeline(slug, {
        timeline: timelinePayload,
        subtitlesSrt,
        chaptersAss,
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

  // Faz 4B: Sync newly generated ai_image & ai_video media from AIStudioBot / disk
  const handleSyncAiBotMedia = async () => {
    if (isSyncingAiBot || scenes.length === 0) return;
    setIsSyncingAiBot(true);
    setAiSyncBanner(null);

    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await loadProjectTimeline(slug);

      if (!res.exists) {
        setAiSyncBanner({
          kind: 'warning',
          message: `projects/${slug}/timeline.json henüz yok. Önce "timeline.json'ı Proje Klasörüne Kaydet" butonuna basıp AIStudioBot'u çalıştırın.`,
        });
        return;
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
          if (!match || !match.existsOnDisk) return sc;
          totalMatchedOnDisk += 1;

          const mt = resolveSceneMediaType(sc);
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
            const nextPath = match.imagePath || match.filename;
            if (nextPath && (sc.filename !== nextPath || sc.status !== 'ready')) {
              newlyImportedCount += 1;
            }
            return {
              ...sc,
              filename: nextPath || sc.filename,
              status: 'ready',
            };
          }

          return sc;
        })
      );

      setMediaCacheBust(Date.now());

      if (newlyImportedCount > 0) {
        setAiSyncBanner({
          kind: 'success',
          message: `AIStudioBot senkronizasyonu tamamlandı: ${newlyImportedCount} yeni medya sahnelere bağlandı ve 16:9 önizlemeye aktarıldı (Diskte hazır: ${res.readyAiImageCount} YZ Resim, ${res.readyAiVideoCount} YZ Video).`,
        });
      } else if (totalMatchedOnDisk > 0) {
        setAiSyncBanner({
          kind: 'success',
          message: `Tüm mevcut AIStudioBot medyaları güncel (Diskte hazır: ${res.readyAiImageCount} YZ Resim, ${res.readyAiVideoCount} YZ Video).`,
        });
      } else {
        setAiSyncBanner({
          kind: 'warning',
          message: `projects/${slug}/media/ klasöründe yeni üretilmiş YZ resim veya YZ video dosyası bulunamadı.`,
        });
      }
    } catch (err) {
      setAiSyncBanner({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'AIStudioBot medyaları senkronize edilirken hata oluştu.',
      });
    } finally {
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

  const handleStockCandidateSelected = (
    sceneIdx: number,
    scene: TimelineScene,
    downloaded: StockDownloadResponse,
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ) => {
    if (candidate.mediaKind === 'video') {
      const newClip = {
        path: downloaded.relativePath,
        durationSec: candidate.durationSec,
      };
      const nextClips =
        mode === 'append_clip' && scene.videoClips && scene.videoClips.length > 0
          ? [...scene.videoClips, newClip]
          : [newClip];
      onUpdateScene(sceneIdx, {
        filename: nextClips[0].path,
        videoClips: nextClips,
        status: 'ready',
      });
    } else {
      onUpdateScene(sceneIdx, {
        filename: downloaded.relativePath,
        status: 'ready',
      });
    }
    setMediaCacheBust(Date.now());
  };

  const handleRemoveSubClip = (sceneIdx: number, scene: TimelineScene, clipIdx: number) => {
    const existing = scene.videoClips || [];
    const nextClips = existing.filter((_, idx) => idx !== clipIdx);
    onUpdateScene(sceneIdx, {
      videoClips: nextClips,
      filename: nextClips[0]?.path || scene.filename,
      status: nextClips.length > 0 ? 'ready' : 'pending',
    });
  };

  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-4 py-6 sm:px-6">
      {/* Hidden native audio element — never modifies or re-encodes the user's audio */}
      {audioObjectUrl && (
        <audio
          ref={audioRef}
          src={audioObjectUrl}
          preload="auto"
          onEnded={() => setIsPlaying(false)}
          className="hidden"
        />
      )}

      {/* TOP HYBRID STUDIO CONTROL BAR */}
      <section className="space-y-4 rounded-lg border border-white/[0.08] bg-[#131924] p-4 sm:p-5">
        {/* Row 1: Project Folder + Auto-Fill Stock + Save timeline.json */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1.5 text-xs">
              <FolderOpen className="h-3.5 w-3.5 text-[#D99B26]" />
              <span className="text-[#64748B]">Proje:</span>
              <span className="font-mono font-medium text-[#F1F5F9]">
                {projectSlug ? `projects/${projectSlug}` : '(Otomatik oluşturulacak)'}
              </span>
            </div>
            {!projectSlug && (
              <button
                type="button"
                onClick={() => void onEnsureProjectSlug()}
                className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
              >
                Klasör Oluştur
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isAutoFilling || stockScenesStats.totalStock === 0}
              onClick={() => void handleAutoFillAllStock()}
              title={
                stockScenesStats.totalStock === 0
                  ? 'Zaman çizelgesinde Doğal Video veya Doğal Resim tipinde sahne yok'
                  : 'Eksik tüm Doğal Video ve Doğal Resim sahnelerini Pexels/Pixabay/Wikimedia üzerinden otomatik indir'
              }
              className="flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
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
                    Tüm Doğal Video &amp; Resimleri Otomatik Bul ve İndir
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
                isRenderingAllMotion ||
                Boolean(renderingMotionSceneId) ||
                motionScenesStats.totalMotion === 0
              }
              onClick={() => void handleRenderAllMotionGraphics()}
              title={
                motionScenesStats.totalMotion === 0
                  ? 'Zaman çizelgesinde Animasyon (motion_graphic) tipinde sahne yok'
                  : 'Eksik tüm Animasyon sahnelerini deterministik 1080p 30fps MP4 olarak render et'
              }
              className="flex items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/25 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isRenderingAllMotion ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300" />
                  <span>Animasyonlar Render Ediliyor...</span>
                </>
              ) : (
                <>
                  <Wand2 className="h-3.5 w-3.5 text-violet-300" />
                  <span>
                    Tüm Animasyonları Render Et
                    {motionScenesStats.missingMotion > 0
                      ? ` (${motionScenesStats.missingMotion})`
                      : ''}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={scenes.length === 0}
              onClick={handleAutoPlaceSfx}
              title="Bölüm geçişleri, animasyonlar ve büyük sahne geçişleri için telifsiz yerel SFX katmanını otomatik oluştur"
              className="flex items-center gap-1.5 rounded-md border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-100 transition-colors hover:bg-sky-500/25 disabled:opacity-45"
            >
              <Volume2 className="h-3.5 w-3.5 text-sky-300" />
              <span>
                SFX&apos;leri Otomatik Yerleştir
                {sfxTrack.length > 0 ? ` (${sfxTrack.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              disabled={isSyncingAiBot || scenes.length === 0}
              onClick={() => void handleSyncAiBotMedia()}
              title="AIStudioBot tarafından üretilen yeni YZ Resim (media/images) ve YZ Video (media/ai_video) dosyalarını diskten okuyup sahnelere bağla"
              className="flex items-center gap-1.5 rounded-md border border-cyan-400/45 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:opacity-45"
            >
              {isSyncingAiBot ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                  <span>Senkronize Ediliyor...</span>
                </>
              ) : (
                <>
                  <Bot className="h-3.5 w-3.5 text-cyan-300" />
                  <span>
                    AIStudioBot Medyalarını Senkronize Et
                    {missingAiImagesCount + missingAiVideosCount > 0
                      ? ` (${missingAiImagesCount + missingAiVideosCount})`
                      : ''}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={isSavingTimeline || scenes.length === 0}
              onClick={() => void handleSaveTimelineToProject()}
              className="flex items-center gap-1.5 rounded-md border border-[#D99B26]/50 bg-[#D99B26]/15 px-3 py-1.5 text-xs font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25 disabled:opacity-45"
            >
              {isSavingTimeline ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                  <span>Kaydediliyor...</span>
                </>
              ) : (
                <>
                  <Save className="h-3.5 w-3.5 text-[#D99B26]" />
                  <span>timeline.json&apos;ı Proje Klasörüne Kaydet</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Auto-Fill / Save Feedback Strips */}
        {aiSyncBanner && (
          <div
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              aiSyncBanner.kind === 'success'
                ? 'border-cyan-400/35 bg-cyan-950/25 text-cyan-100'
                : aiSyncBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            {aiSyncBanner.kind === 'success' ? (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-300" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{aiSyncBanner.message}</span>
          </div>
        )}

        {totalAiScenesCount > 0 && (missingAiImagesCount > 0 || missingAiVideosCount > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-cyan-500/20 bg-[#0B0F17]/80 px-3 py-2 text-[11px] text-[#94A3B8]">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
              <span className="text-[#CBD5E1]">
                Eksik YZ medya ({missingAiImagesCount} Resim, {missingAiVideosCount} Video) için{' '}
                <span className="font-mono text-cyan-200">AIStudioBot</span> komutu:
              </span>
              <code className="max-w-full truncate rounded border border-white/[0.08] bg-[#131924] px-2 py-0.5 font-mono text-[11px] text-[#FDE68A]">
                {aiBotCliCommand}
              </code>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyAiBotCommand()}
              title="AIStudioBot CLI komutunu panoya kopyala (önce timeline.json'ı proje klasörüne kaydedin)"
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
                  <span>Komutu Kopyala</span>
                </>
              )}
            </button>
          </div>
        )}

        {isAutoFilling && (
          <div className="space-y-1.5 rounded-md border border-emerald-500/25 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-200">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              <span>
                {studioFlow.preferLocalLibrary !== false
                  ? 'Önce ⭐ Kendi Arşivim, ardından Pexels, Pixabay ve Wikimedia Commons üzerinden yatay HD adaylar eşleştiriliyor...'
                  : 'Pexels, Pixabay ve Wikimedia Commons üzerinden yatay HD adaylar aranıp proje klasörüne indiriliyor...'}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[#0B0F17]">
              <div className="h-full w-2/3 animate-pulse bg-emerald-400" />
            </div>
          </div>
        )}

        {autoFillBanner && (
          <div
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              autoFillBanner.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                : autoFillBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            {autoFillBanner.kind === 'success' ? (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{autoFillBanner.message}</span>
          </div>
        )}

        {isRenderingAllMotion && (
          <div className="space-y-1.5 rounded-md border border-violet-500/25 bg-violet-950/20 px-3 py-2 text-xs text-violet-200">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
              <span>
                Deterministik 1080p 30fps Motion Graphic motoru tüm animasyon sahnelerini render ediyor...
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[#0B0F17]">
              <div className="h-full w-2/3 animate-pulse bg-violet-400" />
            </div>
          </div>
        )}

        {motionBanner && (
          <div
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              motionBanner.kind === 'success'
                ? 'border-violet-400/35 bg-violet-950/25 text-violet-100'
                : motionBanner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            {motionBanner.kind === 'success' ? (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <span>{motionBanner.message}</span>
          </div>
        )}

        {sfxBanner && (
          <div
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              sfxBanner.kind === 'success'
                ? 'border-sky-400/35 bg-sky-950/25 text-sky-100'
                : 'border-amber-500/30 bg-amber-950/25 text-amber-200'
            }`}
          >
            {sfxBanner.kind === 'success' ? (
              <Volume2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-300" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            )}
            <span>{sfxBanner.message}</span>
          </div>
        )}

        {saveTimelineBanner && (
          <div
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
              saveTimelineBanner.kind === 'success'
                ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            {saveTimelineBanner.kind === 'success' ? (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <span>{saveTimelineBanner.message}</span>
          </div>
        )}

        {/* Row 2: Editorial Validation Summary Bar */}
        <EditorialSummaryBar report={editorialReport} compact />

        {/* Row 3: Zoom Speed Slider + Timeline Stats + Transcript + Export */}
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          {/* 1. Global Constant Zoom Speed Slider + 5 Presets */}
          <div className="flex flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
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
                          : 'border-white/[0.07] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.18] hover:text-[#F1F5F9]'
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
              <span className="font-mono text-[11px] tabular-nums text-[#64748B]">%0.10</span>
              <input
                type="range"
                aria-label="Genel Zoom Hızı (%/sn)"
                min={0.001}
                max={0.01}
                step={0.0005}
                value={zoomSpeedPerSec}
                onChange={(e) => onChangeZoomSpeed(Number(e.target.value))}
                className="studio-slider flex-1"
              />
              <span className="font-mono text-[11px] tabular-nums text-[#64748B]">%1.00</span>
            </div>
          </div>

          {/* Divider */}
          <div className="hidden h-12 w-px bg-white/[0.08] xl:block" />

          {/* 2. Dissolve + Total Duration & Scene Count + Transcript Toggle + Export */}
          <div className="flex flex-wrap items-center justify-between gap-4 xl:justify-end">
            <div className="flex items-center gap-5 border-t border-white/[0.06] pt-3 xl:border-t-0 xl:pt-0">
              <div>
                <p className="text-[11px] text-[#64748B]">Geçiş</p>
                <p className="font-mono text-xs font-medium tabular-nums text-[#E2E8F0]">
                  {dissolveSec.toFixed(1)} sn Dissolve
                </p>
              </div>
              <div className="h-6 w-px bg-white/[0.08]" />
              <div>
                <p className="text-[11px] text-[#64748B]">Toplam Süre</p>
                <p className="font-mono text-xs font-medium tabular-nums text-[#E2E8F0]">
                  {formatMMSS(totalAudioDuration)}
                </p>
              </div>
              <div className="h-6 w-px bg-white/[0.08]" />
              <div>
                <p className="text-[11px] text-[#64748B]">Sahne</p>
                <p className="font-mono text-xs font-medium tabular-nums text-[#E2E8F0]">
                  {scenes.length} adet
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {transcriptSegments.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowTranscript((v) => !v)}
                  className={`flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                    showTranscript
                      ? 'border-[#D99B26]/40 bg-[#D99B26]/10 text-[#F1F5F9]'
                      : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.18] hover:text-[#F1F5F9]'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Transkript</span>
                  {showTranscript ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onProceedToExport}
                className="flex items-center gap-1.5 rounded-md bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
              >
                <span>Dışa Aktar</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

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

      {/* Gentle Local Blob Reattach Strip */}
      {(!audioObjectUrl || missingAiImagesCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D99B26]/25 bg-[#131924] px-4 py-3 text-xs text-[#CBD5E1]">
          <p>
            Canlı 16:9 önizleme için yerel anlatım sesini veya elinizdeki YZ görsellerini bağlayabilirsiniz:
          </p>
          <div className="flex items-center gap-2">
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

            {!audioObjectUrl && (
              <button
                type="button"
                onClick={() => reattachAudioInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:border-[#D99B26]/50"
              >
                <Upload className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>Sesi Bağla ({audioFileName || 'Ses'})</span>
              </button>
            )}
            {missingAiImagesCount > 0 && (
              <button
                type="button"
                onClick={() => reattachImagesInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:border-[#D99B26]/50"
              >
                <ImageIcon className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>YZ Görselleri Bağla ({missingAiImagesCount} bekliyor)</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* HYBRID LIVE 16:9 PREVIEW PLAYER */}
      <section
        ref={playerWrapperRef}
        className={
          isFullscreen
            ? 'fixed inset-0 z-50 flex flex-col justify-between bg-black p-3 sm:p-5'
            : 'overflow-hidden rounded-lg border border-white/[0.08] bg-[#131924]'
        }
      >
        <div
          className={
            isFullscreen
              ? 'mx-auto flex h-full w-full max-w-[1680px] flex-col justify-between gap-3'
              : 'mx-auto max-w-[920px] p-4 pb-3 sm:p-5 sm:pb-4'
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
              className={`relative aspect-video overflow-hidden bg-[#05070B] ${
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
              {isInDissolve && prevScene && prevImgUrl && (
                <img
                  src={prevImgUrl}
                  alt={prevScene.cleanTitle}
                  className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover will-change-transform"
                  style={{
                    transform: prevMotionEval.transform,
                    opacity: 1,
                  }}
                />
              )}

              {/* Active Clip: Real synchronized <video> OR 7-motion static <img> OR Sleek Pending Media Card */}
              {activeScene && activeVideoTarget ? (
                <video
                  ref={activeVideoRef}
                  key={activeVideoTarget.url}
                  src={activeVideoTarget.url}
                  muted
                  loop
                  playsInline
                  preload="auto"
                  className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover"
                  style={{
                    opacity: isInDissolve ? dissolveProgress : 1,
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
                  }}
                />
              ) : activeScene ? (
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
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[#64748B]">
                  <Clapperboard className="h-8 w-8 opacity-40" />
                  <p className="text-xs">Önizlenecek sahne yok</p>
                </div>
              )}

              {/* Subtle Top-Left Scene HUD */}
              {activeScene && (
                <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-2 rounded bg-black/60 px-2.5 py-1 backdrop-blur-sm">
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-[#D99B26]">
                    #{activeScene.orderNumber}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${SCENE_MEDIA_TYPE_META[activeMediaType].badgeClass}`}
                  >
                    {SCENE_MEDIA_TYPE_META[activeMediaType].shortLabel}
                  </span>
                  <span className="max-w-[180px] truncate font-mono text-[11px] text-[#F1F5F9] sm:max-w-[280px]">
                    {activeScene.cleanTitle || activeScene.filename}
                  </span>
                  {isStaticSceneMediaType(activeMediaType) ? (
                    <span className="hidden font-mono text-[11px] tabular-nums text-[#94A3B8] sm:inline">
                      · {CAMERA_MOTION_LABEL_MAP[activeCameraMotion]} {formatPct(activeMotionEval.scale)}
                    </span>
                  ) : activeVideoTarget ? (
                    <span className="hidden font-mono text-[11px] tabular-nums text-emerald-300 sm:inline">
                      · Klip {activeVideoTarget.clipIndex + 1}/{activeVideoTarget.clipCount}
                    </span>
                  ) : null}
                  {isInDissolve && (
                    <span className="font-mono text-[11px] text-[#D99B26]">· Dissolve</span>
                  )}
                </div>
              )}

              {/* Top-Right Quick Full Screen Button */}
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? 'Tam ekrandan çık (Esc)' : 'Tam ekran izle (Çift tıkla)'}
                className="absolute right-3 top-3 flex items-center gap-1.5 rounded bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] backdrop-blur-sm transition-colors hover:bg-black/80 hover:text-white"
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

              {/* Optional Live Synchronized Turkish Subtitles */}
              {burnSubtitles && activeSubtitleText && (
                <div
                  className={`pointer-events-none absolute inset-x-4 sm:inset-x-10 ${subtitlePresentation.containerPositionClass}`}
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

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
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
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {chapterTitles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onToggleChapterTitles(!burnChapterTitles)}
                    title="Sol alt köşedeki bölüm başlıklarını canlı önizleme ve dışa aktarımda aç/kapat"
                    className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                      burnChapterTitles
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                        : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.18] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Bookmark
                      className={`h-3.5 w-3.5 ${burnChapterTitles ? 'text-[#D99B26]' : ''}`}
                    />
                    <span>
                      Bölüm Başlığı: {burnChapterTitles ? `Açık (${chapterTitles.length})` : 'Kapalı'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={activeSubtitleSegments.length === 0}
                  onClick={() => onToggleSubtitles(!burnSubtitles)}
                  title="Canlı önizleme ve dışa aktarılan videoda isteğe bağlı Türkçe altyazıyı aç/kapat"
                  className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    burnSubtitles
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                      : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.18] hover:text-[#F1F5F9]'
                  }`}
                >
                  <Subtitles className={`h-3.5 w-3.5 ${burnSubtitles ? 'text-[#D99B26]' : ''}`} />
                  <span>
                    Altyazı:{' '}
                    {burnSubtitles
                      ? subtitleSourceLabel
                        ? `Açık (${subtitleSourceLabel})`
                        : 'Açık'
                      : 'Kapalı'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                >
                  {isFullscreen ? (
                    <>
                      <Minimize2 className="h-3.5 w-3.5 text-[#D99B26]" />
                      <span>Tam Ekrandan Çık</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-3.5 w-3.5 text-[#D99B26]" />
                      <span>Tam Ekran</span>
                    </>
                  )}
                </button>
              </div>
            </div>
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
            {transcriptSegments.length > 0 && (
              <button
                type="button"
                disabled={isRealigning}
                onClick={onRealignWithHydrogen}
                title="Mevcut transkripti yeniden çıkarmadan yalnızca sahneleri gemini-4-hydrogen ile tekrar eşleştir"
                className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#D99B26] ${isRealigning ? 'animate-spin' : ''}`}
                />
                <span>
                  {isRealigning ? 'Eşleştiriliyor...' : 'Hydrogen ile Yeniden Eşleştir'}
                </span>
              </button>
            )}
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
          {scenes.map((scene, idx) => {
            const isLast = idx === scenes.length - 1;
            const isActive = idx === activeIdx;
            const mediaType = resolveSceneMediaType(scene);
            const typeMeta = SCENE_MEDIA_TYPE_META[mediaType];
            const isStatic = isStaticSceneMediaType(mediaType);
            const cameraMotion = resolveSceneCameraMotion(scene);
            const isStockScene = mediaType === 'stock_video' || mediaType === 'stock_image';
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
                onClick={() => seekTo(scene.startSec)}
                className={`group px-4 py-3.5 transition-colors sm:px-5 ${
                  isActive ? 'bg-[#1A2230]/80' : 'hover:bg-white/[0.02]'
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
                      }}
                      title="Bu sahneden oynat"
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        isActive
                          ? 'border-[#D99B26]/50 bg-[#D99B26]/15 text-[#D99B26]'
                          : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-[#D99B26]/40 hover:text-[#D99B26]'
                      }`}
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                    </button>

                    {/* Media Thumbnail */}
                    {thumbImgUrl ? (
                      <img
                        src={thumbImgUrl}
                        alt={scene.cleanTitle}
                        className="h-12 w-20 shrink-0 rounded-sm border border-white/[0.08] object-cover"
                      />
                    ) : videoTarget ? (
                      <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-sm border border-emerald-500/35 bg-black">
                        <video
                          src={videoTarget.url}
                          muted
                          preload="metadata"
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 font-mono text-[9px] text-emerald-300">
                          {videoTarget.clipCount > 1 ? `${videoTarget.clipCount}x` : 'MP4'}
                        </span>
                      </div>
                    ) : (
                      <div className="flex h-12 w-20 shrink-0 flex-col items-center justify-center rounded-sm border border-white/[0.08] bg-[#0B0F17] font-mono text-[10px] text-[#64748B]">
                        <span>#{scene.orderNumber}</span>
                        <span className="text-[9px] opacity-75">Bekliyor</span>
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
                                  className="text-emerald-300/70 hover:text-rose-300"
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
                          nextMt !== 'stock_image'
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

                    {/* Stock Media Candidate Picker Drawer Toggle */}
                    {isStockScene && (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenStockPickerSceneId((prev) =>
                            prev === scene.id ? null : scene.id
                          )
                        }
                        className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          isPickerOpen
                            ? 'border-[#D99B26]/70 bg-[#D99B26]/20 text-[#FDE68A]'
                            : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#F1F5F9]'
                        }`}
                      >
                        <Search className="h-3.5 w-3.5 text-[#D99B26]" />
                        <span>Adayları Gör / Değiştir</span>
                      </button>
                    )}

                    {/* Motion Graphic Editor & Render Drawer Toggle */}
                    {isMotionScene && (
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
                    )}

                    {/* Editable Duration Control (Adjacent-Only) */}
                    {isLast ? (
                      <div
                        title="Son sahnenin bitişi orijinal ses dosyasının sonuna kilitlidir."
                        className="flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-[#0B0F17]/70 px-3 py-1.5 font-mono text-xs tabular-nums text-[#64748B]"
                      >
                        <Lock className="h-3 w-3" />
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
                            className="w-16 rounded border border-white/[0.12] bg-[#0B0F17] py-1.5 pl-2 pr-5 text-right font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                          />
                          <span className="pointer-events-none absolute right-1.5 font-mono text-[10px] text-[#64748B]">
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

                {/* Expandable Stock Media Picker Drawer */}
                {isStockScene && isPickerOpen && (
                  <StockMediaPickerDrawer
                    scene={scene}
                    mediaKind={mediaType === 'stock_video' ? 'video' : 'image'}
                    projectSlug={projectSlug}
                    studioFlow={studioFlow}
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
                    isRendering={isRenderingAllMotion || renderingMotionSceneId === scene.id}
                    onEnsureProjectSlug={() => onEnsureProjectSlug()}
                    onSaveSpec={(nextSpec) => onUpdateScene(idx, { motionSpec: nextSpec })}
                    onRenderScene={(nextSpec) =>
                      handleRenderSingleMotionScene(idx, scene, nextSpec)
                    }
                    onClose={() => setOpenMotionEditorSceneId(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
