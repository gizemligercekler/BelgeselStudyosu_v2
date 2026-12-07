import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logAction } from '../utils/clientLogger';
import {
  Download,
  ArrowLeft,
  FileCode2,
  FileJson,
  BookOpen,
  ShieldCheck,
  Check,
  Copy,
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
  Square,
  Sparkles,
  Rocket,
  Cpu,
  FolderOpen,
  Terminal,
  Loader2,
  AlertCircle,
  CheckCircle2,
  GripVertical,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import {
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  DialogueSubtitleEntry,
  KineticSubtitleMode,
  SfxEvent,
  StudioFlowSettings,
  SubtitleSourceMode,
  SubtitleStyleConfig,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  buildTimelineJson,
  downloadKurguPaketiZip,
  downloadTextFile,
  generateChaptersAss,
  generateExportReadme,
  generateRenderPy,
} from '../utils/exportBundle';
import {
  buildKineticCueGroups,
  extractTimedWordsFromSegments,
  generateKineticAss,
} from '../utils/kineticSubtitles';
import { chaptersToTxt, segmentsToSrt } from '../utils/mediaUtils';
import {
  formatMMSS,
  formatZoomSpeedPct,
  moveChapterInList,
  renumberChapterEyebrows,
  sortChaptersByStartSec,
} from '../utils/timelineMath';
import { DEFAULT_SFX_CATALOG } from '../utils/sfxPlanner';
import {
  fetchAvailableSfxList,
  fetchFinalRenderStatus,
  fetchLatestRenderScript,
  FinalRenderJobStatus,
  openProjectOutputFolder,
  saveProjectAudio,
  SfxAssetInfo,
  startFinalProjectRender,
} from '../services/editorApi';
import { SubtitleStyleEditor } from './SubtitleStyleEditor';
import {
  ChapterTitleStyleEditor,
  getChapterFadeTiming,
} from './ChapterTitleStyleEditor';
import { notifyError, notifySuccess } from '../utils/soundNotifier';

interface Step3ExportProps {
  projectSlug?: string;
  audioFile?: File | null;
  audioFileName: string;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  kineticSubtitleMode?: KineticSubtitleMode;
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
  onEnsureProjectSlug?: (preferredName?: string) => Promise<string>;
  onReattachAudio?: (file: File) => void;
  onChangeAudioFileName: (name: string) => void;
  onToggleSubtitles: (enabled: boolean) => void;
  onChangeKineticSubtitleMode?: (mode: KineticSubtitleMode) => void;
  onChangeSubtitleSourceMode: (mode: SubtitleSourceMode) => void;
  onChangeSubtitleStyle: (style: SubtitleStyleConfig) => void;
  onToggleChapterTitles: (enabled: boolean) => void;
  onChangeChapterTitleStyle: (style: ChapterTitleStyleConfig) => void;
  onChangeChapterTitles: (next: ChapterTitleEntry[]) => void;
  onChangeSfxTrack: (next: SfxEvent[]) => void;
  onAutoGenerateSfx: () => SfxEvent[];
  onToggleEnableSfx: (enabled: boolean) => void;
  onChangeSfxVolumeDb: (volumeDb: number) => void;
  onToggleEnableAiVideoAudio?: (enabled: boolean) => void;
  onChangeAiVideoAudioVolumeDb?: (volumeDb: number) => void;
  onUploadCustomSelectiveSrt: (file: File) => void;
  onBackToTimeline: () => void;
}

type PreviewTab = 'readme' | 'render' | 'timeline' | 'subtitles' | 'kinetic' | 'chapters';

export const Step3Export: React.FC<Step3ExportProps> = ({
  projectSlug = '',
  audioFile = null,
  audioFileName,
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  kineticSubtitleMode = 'off',
  transcriptSegments,
  selectiveSubtitles,
  subtitleSourceMode,
  subtitleStyle,
  activeSubtitleSegments,
  burnChapterTitles,
  chapterTitles,
  chapterTitleStyle,
  scenes,
  sfxTrack = [],
  studioFlow,
  onEnsureProjectSlug,
  onReattachAudio,
  onChangeAudioFileName,
  onToggleSubtitles,
  onChangeKineticSubtitleMode,
  onChangeSubtitleSourceMode,
  onChangeSubtitleStyle,
  onToggleChapterTitles,
  onChangeChapterTitleStyle,
  onChangeChapterTitles,
  onChangeSfxTrack,
  onAutoGenerateSfx,
  onToggleEnableSfx,
  onChangeSfxVolumeDb,
  onToggleEnableAiVideoAudio,
  onChangeAiVideoAudioVolumeDb,
  onUploadCustomSelectiveSrt,
  onBackToTimeline,
}) => {
  const customSrtInputRef = useRef<HTMLInputElement>(null);
  const localAudioReattachRef = useRef<HTMLInputElement>(null);
  const sfxAudioRef = useRef<HTMLAudioElement | null>(null);
  const renderPollRef = useRef<number | null>(null);
  const renderLogEndRef = useRef<HTMLDivElement | null>(null);
  const uploadedAudioSigRef = useRef<{ sig: string; savedFilename: string } | null>(null);
  const [activeTab, setActiveTab] = useState<PreviewTab>('readme');
  const [showStyleEditor, setShowStyleEditor] = useState(true);
  const [showChapterListEditor, setShowChapterListEditor] = useState(false);
  const [chapterTimeDrafts, setChapterTimeDrafts] = useState<Record<string, string>>({});
  const [draggedChapterId, setDraggedChapterId] = useState<string | null>(null);
  const [dragOverChapterId, setDragOverChapterId] = useState<string | null>(null);
  const [showChapterStyleEditor, setShowChapterStyleEditor] = useState(true);
  const [showSfxList, setShowSfxList] = useState(true);
  const [availableSfxFiles, setAvailableSfxFiles] = useState<SfxAssetInfo[]>([]);
  const [playingSfxId, setPlayingSfxId] = useState<string | null>(null);
  const [serverRenderPy, setServerRenderPy] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadedOnce, setDownloadedOnce] = useState(false);
  const [copiedTab, setCopiedTab] = useState<PreviewTab | null>(null);

  // Faz 4B: 1-Click Local Final Render states
  const [renderUseCpu, setRenderUseCpu] = useState(false);
  const [renderIncludeSfx, setRenderIncludeSfx] = useState<boolean>(
    studioFlow?.enableSfx === true
  );
  const [isPreparingFinalRender, setIsPreparingFinalRender] = useState(false);
  const [finalRenderPrepStep, setFinalRenderPrepStep] = useState<string>('');
  const [finalRenderJob, setFinalRenderJob] = useState<FinalRenderJobStatus | null>(null);
  const [finalRenderError, setFinalRenderError] = useState<string | null>(null);
  const [activeRenderSlug, setActiveRenderSlug] = useState<string>(projectSlug);
  const [openingFolderMsg, setOpeningFolderMsg] = useState<string | null>(null);

  const sfxEnabled = studioFlow?.enableSfx === true;
  const defaultSfxDb =
    typeof studioFlow?.sfxVolumeDb === 'number' ? studioFlow.sfxVolumeDb : -20;
  const aiVideoAudioEnabled = studioFlow?.enableAiVideoAudio !== false;
  const aiVideoAudioVolumeDb =
    typeof studioFlow?.aiVideoAudioVolumeDb === 'number' ? studioFlow.aiVideoAudioVolumeDb : -22;
  const aiVideoSceneCount = useMemo(
    () => scenes.filter((sc) => sc.mediaType === 'ai_video').length,
    [scenes]
  );

  useEffect(() => {
    setRenderIncludeSfx(sfxEnabled);
  }, [sfxEnabled]);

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

  const lastNotifiedRenderSigRef = useRef<string>('');

  const startRenderPolling = (slug: string) => {
    stopRenderPolling();
    const pollOnce = async () => {
      try {
        const res = await fetchFinalRenderStatus(slug);
        setFinalRenderJob(res.job);
        if (res.job.status === 'done' || res.job.status === 'error') {
          stopRenderPolling();
          const sig = `${res.job.projectSlug}:${res.job.status}:${res.job.finishedAt || ''}`;
          if (lastNotifiedRenderSigRef.current !== sig) {
            lastNotifiedRenderSigRef.current = sig;
            if (res.job.status === 'done') {
              notifySuccess(
                'Final GPU Render tamamlandı!',
                res.job.outputFile
                  ? `Çıktı hazır: ${res.job.outputFile}`
                  : 'Belgesel videonuz başarıyla dışa aktarıldı.'
              );
            } else {
              notifyError(
                'Final GPU Render hatası',
                res.job.error || 'Render işlemi hata ile sonlandı.'
              );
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
    void fetchAvailableSfxList().then((files) => {
      if (active) setAvailableSfxFiles(files);
    });
    void fetchLatestRenderScript().then((script) => {
      if (active && script) setServerRenderPy(script);
    });
    if (projectSlug) {
      void fetchFinalRenderStatus(projectSlug)
        .then((res) => {
          if (!active) return;
          setFinalRenderJob(res.job);
          if (res.job.status === 'running') {
            startRenderPolling(projectSlug);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
      stopRenderPolling();
      if (sfxAudioRef.current) {
        sfxAudioRef.current.pause();
        sfxAudioRef.current = null;
      }
    };
  }, [projectSlug]);

  useEffect(() => {
    if (finalRenderJob?.logs && finalRenderJob.logs.length > 0) {
      renderLogEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [finalRenderJob?.logs?.length]);

  const sfxFileChoices = useMemo(() => {
    const names = new Set<string>(DEFAULT_SFX_CATALOG.map((c) => c.file));
    for (const f of availableSfxFiles) names.add(f.name);
    for (const ev of sfxTrack) {
      if (ev.file) names.add(ev.file);
    }
    return Array.from(names).sort();
  }, [availableSfxFiles, sfxTrack]);

  const handlePreviewSfx = (eventId: string, filename: string) => {
    if (sfxAudioRef.current) {
      sfxAudioRef.current.pause();
      sfxAudioRef.current = null;
    }
    if (playingSfxId === eventId) {
      setPlayingSfxId(null);
      return;
    }
    const audio = new Audio(`/api/sfx/file/${encodeURIComponent(filename)}`);
    audio.onended = () => {
      setPlayingSfxId((prev) => (prev === eventId ? null : prev));
    };
    audio.onerror = () => {
      setPlayingSfxId((prev) => (prev === eventId ? null : prev));
    };
    sfxAudioRef.current = audio;
    setPlayingSfxId(eventId);
    void audio.play().catch(() => {
      setPlayingSfxId(null);
    });
  };

  const handleUpdateSfxEvent = (id: string, patch: Partial<SfxEvent>) => {
    onChangeSfxTrack(sfxTrack.map((ev) => (ev.id === id ? { ...ev, ...patch } : ev)));
  };

  const handleDeleteSfxEvent = (id: string) => {
    if (playingSfxId === id && sfxAudioRef.current) {
      sfxAudioRef.current.pause();
      setPlayingSfxId(null);
    }
    onChangeSfxTrack(sfxTrack.filter((ev) => ev.id !== id));
  };

  const kineticSourceSegments = useMemo(
    () => (transcriptSegments.length > 0 ? transcriptSegments : activeSubtitleSegments),
    [transcriptSegments, activeSubtitleSegments]
  );

  const kineticTimingMeta = useMemo(
    () => extractTimedWordsFromSegments(kineticSourceSegments),
    [kineticSourceSegments]
  );

  const kineticCueGroups = useMemo(() => {
    if (kineticSubtitleMode === 'off' || kineticSourceSegments.length === 0) return [];
    return buildKineticCueGroups(kineticSourceSegments, {
      mode: kineticSubtitleMode,
      scenes,
      chapterTitles,
    });
  }, [kineticSubtitleMode, kineticSourceSegments, scenes, chapterTitles]);

  const kineticAssStr = useMemo(
    () => (kineticCueGroups.length > 0 ? generateKineticAss(kineticCueGroups) : ''),
    [kineticCueGroups]
  );

  const hasSubtitlesAvailable = activeSubtitleSegments.length > 0;
  const hasKineticAvailable = kineticSourceSegments.length > 0;
  const effectiveKineticSubtitles =
    kineticSubtitleMode !== 'off' && kineticAssStr.trim().length > 0;
  const effectiveBurnSubtitles = !effectiveKineticSubtitles && burnSubtitles && hasSubtitlesAvailable;
  const hasChaptersAvailable = chapterTitles.length > 0;
  const effectiveBurnChapters = burnChapterTitles && hasChaptersAvailable;
  const { fadeInMs: chFadeInMs, fadeOutMs: chFadeOutMs } = getChapterFadeTiming(chapterTitleStyle);
  const packageFileCount =
    3 +
    (effectiveBurnSubtitles ? 1 : 0) +
    (effectiveKineticSubtitles ? 1 : 0) +
    (effectiveBurnChapters ? 1 : 0);
  const isUsingSelective =
    subtitleSourceMode === 'selective' && selectiveSubtitles.length > 0;

  const isLosslessAudio = /\.(wav|aif|aiff|flac)$/i.test(audioFileName);
  const outputVideoName = isLosslessAudio ? 'belgesel_1080p.mov' : 'belgesel_1080p.mp4';

  const timelineJsonStr = useMemo(
    () =>
      JSON.stringify(
        buildTimelineJson(
          audioFileName,
          totalAudioDuration,
          zoomSpeedPerSec,
          scenes,
          effectiveBurnSubtitles,
          subtitleStyle,
          effectiveBurnChapters,
          chapterTitles,
          chapterTitleStyle,
          sfxTrack,
          studioFlow,
          effectiveKineticSubtitles ? kineticSubtitleMode : 'off',
          effectiveKineticSubtitles
        ),
        null,
        2
      ),
    [
      audioFileName,
      totalAudioDuration,
      zoomSpeedPerSec,
      scenes,
      effectiveBurnSubtitles,
      subtitleStyle,
      effectiveBurnChapters,
      chapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow,
      effectiveKineticSubtitles,
      kineticSubtitleMode,
    ]
  );

  const renderPyStr = useMemo(
    () => serverRenderPy || generateRenderPy(),
    [serverRenderPy]
  );

  const subtitlesSrtStr = useMemo(
    () => (hasSubtitlesAvailable ? segmentsToSrt(activeSubtitleSegments) : ''),
    [hasSubtitlesAvailable, activeSubtitleSegments]
  );

  const chaptersAssStr = useMemo(
    () => (effectiveBurnChapters ? generateChaptersAss(chapterTitles, chapterTitleStyle) : ''),
    [effectiveBurnChapters, chapterTitles, chapterTitleStyle]
  );

  const readmeStr = useMemo(
    () =>
      generateExportReadme(
        audioFileName,
        totalAudioDuration,
        scenes.length,
        zoomSpeedPerSec,
        effectiveBurnSubtitles,
        effectiveBurnChapters,
        effectiveKineticSubtitles ? kineticSubtitleMode : 'off',
        effectiveKineticSubtitles
      ),
    [
      audioFileName,
      totalAudioDuration,
      scenes.length,
      zoomSpeedPerSec,
      effectiveBurnSubtitles,
      effectiveBurnChapters,
      effectiveKineticSubtitles,
      kineticSubtitleMode,
    ]
  );

  const currentTab: PreviewTab =
    activeTab === 'subtitles' && !effectiveBurnSubtitles
      ? 'readme'
      : activeTab === 'kinetic' && !effectiveKineticSubtitles
        ? 'readme'
        : activeTab === 'chapters' && !effectiveBurnChapters
          ? 'readme'
          : activeTab;

  const activeContent =
    currentTab === 'timeline'
      ? timelineJsonStr
      : currentTab === 'render'
        ? renderPyStr
        : currentTab === 'subtitles'
          ? subtitlesSrtStr
          : currentTab === 'kinetic'
            ? kineticAssStr
            : currentTab === 'chapters'
              ? chaptersAssStr
              : readmeStr;

  const activeFileName =
    currentTab === 'timeline'
      ? 'timeline.json'
      : currentTab === 'render'
        ? 'render.py'
        : currentTab === 'subtitles'
          ? 'subtitles.srt'
          : currentTab === 'kinetic'
            ? 'kinetic_subtitles.ass'
            : currentTab === 'chapters'
              ? 'chapters.ass'
              : 'README.md';

  const handleDownloadZip = async () => {
    setIsDownloading(true);
    try {
      await downloadKurguPaketiZip(
        audioFileName,
        totalAudioDuration,
        zoomSpeedPerSec,
        scenes,
        effectiveBurnSubtitles,
        activeSubtitleSegments,
        subtitleStyle,
        effectiveBurnChapters,
        chapterTitles,
        chapterTitleStyle,
        sfxTrack,
        studioFlow,
        serverRenderPy,
        effectiveKineticSubtitles ? kineticSubtitleMode : 'off',
        effectiveKineticSubtitles ? kineticAssStr : ''
      );
      setDownloadedOnce(true);
    } finally {
      setIsDownloading(false);
    }
  };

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

  const handleCopyActive = async () => {
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopiedTab(currentTab);
      window.setTimeout(() => setCopiedTab(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const isLocalRenderRunning =
    isPreparingFinalRender || finalRenderJob?.status === 'running';
  const hasReadyLocalOutput = Boolean(
    finalRenderJob &&
      (finalRenderJob.status === 'done' || finalRenderJob.outputFile)
  );

  const handleStartLocalFinalRender = async () => {
    if (isLocalRenderRunning || scenes.length === 0) return;
    setIsPreparingFinalRender(true);
    setFinalRenderError(null);
    setOpeningFolderMsg(null);
    logAction('FinalRender', `Final 1080p belgesel render başlatıldı (${scenes.length} sahne)`, {
      projectSlug: activeRenderSlug.trim() || projectSlug.trim() || undefined,
      sceneCount: scenes.length,
    });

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

      setFinalRenderPrepStep('timeline.json kaydediliyor ve render_v2.py başlatılıyor...');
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
        renderIncludeSfx ? sfxTrack : [],
        studioFlow
          ? {
              ...studioFlow,
              enableSfx: renderIncludeSfx && sfxEnabled,
              enableAiVideoAudio: aiVideoAudioEnabled,
              aiVideoAudioVolumeDb,
            }
          : undefined,
        effectiveKineticSubtitles ? kineticSubtitleMode : 'off',
        effectiveKineticSubtitles
      );

      const startedRes = await startFinalProjectRender(slug, {
        timeline: timelinePayload,
        subtitlesSrt: effectiveBurnSubtitles ? subtitlesSrtStr : null,
        chaptersAss: effectiveBurnChapters ? chaptersAssStr : null,
        kineticSubtitlesAss: effectiveKineticSubtitles ? kineticAssStr : null,
        cpu: renderUseCpu,
        noSfx: !renderIncludeSfx || !sfxEnabled || sfxTrack.length === 0,
        noAiAudio: !aiVideoAudioEnabled,
      });

      setFinalRenderJob(startedRes.job);
      startRenderPolling(slug);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Yerel 1080p final render başlatılamadı.';
      setFinalRenderError(msg);
      notifyError('Final GPU Render hatası', msg);
    } finally {
      setIsPreparingFinalRender(false);
      setFinalRenderPrepStep('');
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

  return (
    <div className="mx-auto max-w-[1160px] space-y-8 px-4 py-8 sm:px-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-6 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <p className="font-mono text-xs uppercase tracking-widest text-[#D99B26]">
            Adım 03 / 03
          </p>
          <h1 className="font-display text-2xl font-medium tracking-tight text-[#F1F5F9] sm:text-3xl">
            16:9 1080p Render Paketini İndir
          </h1>
          <p className="max-w-2xl text-sm text-[#94A3B8]">
            Büyük medya dosyaları yeniden indirilmez. Paket yalnızca {packageFileCount} hafif dosya içerir:{' '}
            <span className="font-mono text-[#CBD5E1]">timeline.json</span>,{' '}
            <span className="font-mono text-[#CBD5E1]">render.py</span>
            {effectiveBurnSubtitles && (
              <>
                , <span className="font-mono text-[#CBD5E1]">subtitles.srt</span>
              </>
            )}
            {effectiveKineticSubtitles && (
              <>
                , <span className="font-mono text-[#F5C451]">kinetic_subtitles.ass</span>
              </>
            )}
            {effectiveBurnChapters && (
              <>
                , <span className="font-mono text-[#CBD5E1]">chapters.ass</span>
              </>
            )}{' '}
            ve <span className="font-mono text-[#CBD5E1]">README.md</span>.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToTimeline}
          className="flex shrink-0 items-center gap-1.5 self-start rounded-md border border-white/[0.1] bg-[#131924] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:bg-[#1A2230] hover:text-[#F1F5F9] sm:self-auto"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Zaman Çizelgesine Dön</span>
        </button>
      </div>

      {/* Faz 4B: One-Click Local 1080p Final Documentary Render Card */}
      <section className="space-y-5 rounded-xl border border-[#D99B26]/35 bg-gradient-to-br from-[#161E2E] via-[#131924] to-[#0E1420] p-6 shadow-lg shadow-black/25">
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

        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-4 lg:flex-row lg:items-center">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D99B26]/40 bg-[#D99B26]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#FDE68A]">
                <Rocket className="h-3 w-3 text-[#D99B26]" />
                Tek-Tık Stüdyo Motoru
              </span>
              {(activeRenderSlug || projectSlug) && (
                <span className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#94A3B8]">
                  projects/{activeRenderSlug || projectSlug}
                </span>
              )}
            </div>
            <h2 className="font-display text-xl font-semibold tracking-tight text-[#F8FAFC]">
              Yerel 1080p Final Belgesel Render (Tek Tık)
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-[#94A3B8]">
              ZIP açmadan ve terminal yazmadan doğrudan bilgisayarınızda{' '}
              <span className="font-mono text-[#E2E8F0]">render_v2.py</span> çalıştırır:
              orijinal sesi proje klasörüne kaydeder, tüm görsel/video/animasyon sahnelerini
              1920×1080 @ 30fps CFR olarak birleştirir ve canlı ilerlemeyi burada gösterir.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasReadyLocalOutput && (
              <button
                type="button"
                onClick={() => void handleOpenOutputFolder()}
                className="flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25"
              >
                <FolderOpen className="h-4 w-4 text-emerald-300" />
                <span>Çıktı Klasörünü Aç (Filmora&apos;ya Sürükle)</span>
              </button>
            )}

            <button
              type="button"
              disabled={isLocalRenderRunning || scenes.length === 0}
              onClick={() => void handleStartLocalFinalRender()}
              className="flex items-center gap-2 rounded-md bg-[#D99B26] px-5 py-2.5 text-xs font-bold text-[#0B0F17] shadow-md shadow-[#D99B26]/15 transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-55"
            >
              {isLocalRenderRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Render Devam Ediyor...</span>
                </>
              ) : (
                <>
                  <Rocket className="h-4 w-4" />
                  <span>Final Belgeseli Şimdi Render Et</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Render Options Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* GPU / CPU Toggle */}
            <div className="inline-flex items-center rounded-md border border-white/[0.1] bg-[#0B0F17] p-0.5 text-xs">
              <button
                type="button"
                disabled={isLocalRenderRunning}
                onClick={() => setRenderUseCpu(false)}
                className={`flex items-center gap-1.5 rounded px-3 py-1 font-medium transition-colors ${
                  !renderUseCpu
                    ? 'bg-[#D99B26]/20 text-[#FDE68A]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>GPU (Otomatik)</span>
              </button>
              <button
                type="button"
                disabled={isLocalRenderRunning}
                onClick={() => setRenderUseCpu(true)}
                className={`flex items-center gap-1.5 rounded px-3 py-1 font-medium transition-colors ${
                  renderUseCpu
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>CPU (libx264)</span>
              </button>
            </div>

            {/* AI Video Natural Ambient Audio Quick Toggle */}
            <button
              type="button"
              disabled={isLocalRenderRunning}
              onClick={() => onToggleEnableAiVideoAudio?.(!aiVideoAudioEnabled)}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                aiVideoAudioEnabled
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>
                {aiVideoAudioEnabled
                  ? `🎬 AI Ortam Sesi Açık (${aiVideoAudioVolumeDb} dB)`
                  : '🎬 AI Ortam Sesi Kapalı'}
              </span>
            </button>

            {/* SFX Include / Exclude */}
            <button
              type="button"
              disabled={isLocalRenderRunning}
              onClick={() => {
                const next = !(renderIncludeSfx && sfxEnabled);
                setRenderIncludeSfx(next);
                onToggleEnableSfx(next);
              }}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                renderIncludeSfx && sfxEnabled && sfxTrack.length > 0
                  ? 'border-sky-400/50 bg-sky-500/15 text-sky-100'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>
                {renderIncludeSfx && sfxEnabled && sfxTrack.length > 0
                  ? `Sentetik SFX Dahil (${sfxTrack.length})`
                  : 'Sentetik SFX Kapalı'}
              </span>
            </button>
          </div>

          {/* Audio attachment status */}
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {audioFile ? (
              <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-1 text-emerald-200">
                <Check className="h-3 w-3 text-emerald-400" />
                Ses hazır: <span className="font-mono">{audioFile.name}</span>
              </span>
            ) : audioFileName.trim() ? (
              <div className="flex items-center gap-2">
                <span className="text-[#94A3B8]">
                  Ses: <span className="font-mono text-[#CBD5E1]">{audioFileName}</span>
                </span>
                {onReattachAudio && (
                  <button
                    type="button"
                    disabled={isLocalRenderRunning}
                    onClick={() => localAudioReattachRef.current?.click()}
                    className="rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-[#FDE68A] hover:border-[#D99B26]/50"
                  >
                    Ses Dosyasını Tekrar Seç
                  </button>
                )}
              </div>
            ) : (
              <span className="text-[#64748B]">Ses dosyası seçilmedi (sessiz 1080p render)</span>
            )}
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
            finalRenderJob.status === 'done' ||
            finalRenderJob.status === 'error' ||
            finalRenderJob.outputFile) && (
            <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#090D14] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  {finalRenderJob.status === 'running' ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
                  ) : finalRenderJob.status === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : finalRenderJob.status === 'error' ? (
                    <AlertCircle className="h-4 w-4 text-rose-400" />
                  ) : (
                    <Terminal className="h-4 w-4 text-[#94A3B8]" />
                  )}
                  <span className="font-medium text-[#F1F5F9]">
                    {finalRenderJob.currentStage}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                  {finalRenderJob.etaText && (
                    <span className="rounded bg-white/[0.05] px-2 py-0.5 text-[#FDE68A]">
                      {finalRenderJob.etaText}
                    </span>
                  )}
                  <span className="tabular-nums font-semibold text-[#D99B26]">
                    %{Math.round(finalRenderJob.progressPct)}
                  </span>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className={`h-full transition-all duration-500 ${
                    finalRenderJob.status === 'done'
                      ? 'bg-emerald-400'
                      : finalRenderJob.status === 'error'
                        ? 'bg-rose-500'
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

              {/* Output File Ready Summary */}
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
                    <span>Klasörü Aç</span>
                  </button>
                </div>
              )}

              {/* Live Terminal Logs */}
              {finalRenderJob.logs.length > 0 && (
                <div className="max-h-52 overflow-y-auto rounded border border-white/[0.06] bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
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

      {/* Main Export Card */}
      <section className="rounded-lg border border-white/[0.08] bg-[#131924] p-6">
        <div className="grid grid-cols-2 gap-4 border-b border-white/[0.07] pb-6 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <p className="text-[11px] text-[#64748B]">Ses Dosyası</p>
            <p
              className="mt-1 truncate font-mono text-xs text-[#F1F5F9]"
              title={audioFileName || 'Sadece görüntü (ses belirtilmedi)'}
            >
              {audioFileName || 'Sadece görüntü'}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Toplam Süre</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-[#F1F5F9]">
              {formatMMSS(totalAudioDuration)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Görsel Sayısı</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-[#F1F5F9]">
              {scenes.length} adet
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Sabit Zoom Hızı</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-[#D99B26]">
              {formatZoomSpeedPct(zoomSpeedPerSec)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Altyazı</p>
            <p className="mt-1 font-mono text-xs text-[#F1F5F9]">
              {effectiveKineticSubtitles
                ? `${kineticSubtitleMode === 'highlights' ? '✨ Kinetik Vurgu' : '🎬 Kinetik Tam'} (${kineticCueGroups.length} grup)`
                : effectiveBurnSubtitles
                  ? `${isUsingSelective ? 'Seçme .SRT' : 'Tam .SRT'} (${activeSubtitleSegments.length} satır)`
                  : 'Kapalı'}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Çıktı Dosyası</p>
            <p className="mt-1 font-mono text-xs text-[#F1F5F9]">{outputVideoName}</p>
          </div>
        </div>

        {/* Optional Burn Subtitles Switch + Source Picker + Visual Style Editor */}
        <div className="mt-5 space-y-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4">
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

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Subtitles
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  effectiveKineticSubtitles
                    ? 'text-[#F5C451]'
                    : effectiveBurnSubtitles
                      ? 'text-[#D99B26]'
                      : 'text-[#64748B]'
                }`}
              />
              <div>
                <p className="text-xs font-medium text-[#E2E8F0]">
                  Videoya Altyazı Göm (Kinetik Kelime Vurgulu veya Özel .SRT)
                </p>
                <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                  Kinetik mod seçildiğinde <span className="font-mono text-[#FDE68A]">kinetic_subtitles.ass</span> otomatik
                  üretilir ve söylenen kelime 1080p videoda altın vurgulu olarak işlenir.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => customSrtInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
              >
                <Upload className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>Özel .SRT Yükle</span>
              </button>

              {hasSubtitlesAvailable && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={effectiveBurnSubtitles}
                  onClick={() => {
                    if (effectiveBurnSubtitles) {
                      onToggleSubtitles(false);
                    } else {
                      onChangeKineticSubtitleMode?.('off');
                      onToggleSubtitles(true);
                    }
                  }}
                  className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    effectiveBurnSubtitles
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                      : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                  }`}
                >
                  <span>{effectiveBurnSubtitles ? 'Klasik .SRT Açık' : 'Klasik .SRT'}</span>
                </button>
              )}
            </div>
          </div>

          {/* 3-Mode Kinetic Documentary Subtitle Selector */}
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
              <p className="mt-0.5 text-[10px] text-[#64748B]">
                Videoya altyazı gömülmez
              </p>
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
                Alıntı, soru, tarih ve vurucu anlarda altın kelime vurgusu (~%20–30)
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
                Belgesel boyunca 3–6 kelimelik akıcı kelime vurgusu
              </p>
            </button>
          </div>

          {effectiveKineticSubtitles && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#F5C451]/30 bg-[#F5C451]/[0.07] px-3 py-2 text-[11px] text-[#FDE68A]">
              <span>
                <strong>kinetic_subtitles.ass</strong> hazır ·{' '}
                <span className="font-mono">{kineticCueGroups.length}</span> temiz belgesel grubu ·{' '}
                {kineticTimingMeta.hasNativeWordTimestamps
                  ? 'Deepgram milisaniye kelime senkronu aktif'
                  : '0-AI ağırlıklı kelime-zaman dağıtıcısı aktif'}
              </span>
              <span className="text-[10px] text-[#CBD5E1]">
                Alt-orta hizalama (chapters.ass ile çakışmasız)
              </span>
            </div>
          )}

          {effectiveBurnSubtitles && (
            <div className="space-y-3 border-t border-white/[0.06] pt-3">
              {/* Source Switcher + Style Editor Toggle */}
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
                      Seçme Diyalog &amp; Ayet ({selectiveSubtitles.length} satır)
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
                      Tam Transkript ({transcriptSegments.length} satır)
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowStyleEditor((v) => !v)}
                  className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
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

        {/* Optional Burn Documentary Chapter Titles (Lower-Left Box + <1s Fade) */}
        <div className="mt-4 space-y-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Bookmark
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  effectiveBurnChapters ? 'text-[#D99B26]' : 'text-[#64748B]'
                }`}
              />
              <div>
                <p className="text-xs font-medium text-[#E2E8F0]">
                  Videoya Bölüm Başlıkları Göm (Sol Alt · Giriş {(chFadeInMs / 1000).toFixed(2)} sn / Çıkış {(chFadeOutMs / 1000).toFixed(2)} sn)
                </p>
                <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                  {hasChaptersAvailable ? (
                    <>
                      {chapterTitles.length} bölüm başlığı hazır. Açık olduğunda pakete{' '}
                      <span className="font-mono text-[#CBD5E1]">chapters.ass</span> eklenir ve{' '}
                      <span className="font-mono text-[#CBD5E1]">render.py</span> tek geçişte sol alt
                      köşeye yumuşak fade ile işler.
                    </>
                  ) : (
                    <>
                      Henüz bölüm başlığı yok. Ön Hazırlık Stüdyosu → 4. Bölüm Başlıkları sekmesinden
                      Hydrogen ile otomatik bulabilir veya buradan hızlıca ekleyebilirsiniz.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddIntroChapter}
                title="00:00 başlangıçlı giriş bölümünü en başa ekle ve bölüm numaralarını güncelle"
                className="flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-400/55 hover:bg-emerald-500/18"
              >
                <Plus className="h-3.5 w-3.5 text-emerald-300" />
                <span>Giriş Ekle (00:00)</span>
              </button>

              <button
                type="button"
                onClick={handleQuickAddChapter}
                className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
              >
                <Plus className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>Bölüm Ekle</span>
              </button>

              {chapterTitles.length > 1 && (
                <button
                  type="button"
                  onClick={handleSortChaptersByTime}
                  title="Tüm bölüm başlıklarını başlangıç zamanına göre artan sıraya diz ve BÖLÜM N numaralarını güncelle"
                  className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                >
                  <span>↕️ Zamana Göre Sırala</span>
                </button>
              )}

              {hasChaptersAvailable && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={effectiveBurnChapters}
                  onClick={() => onToggleChapterTitles(!burnChapterTitles)}
                  className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    effectiveBurnChapters
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                      : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                  }`}
                >
                  <span>
                    {effectiveBurnChapters
                      ? `Bölüm Başlıkları Açık (${chapterTitles.length})`
                      : 'Bölüm Başlıkları Kapalı'}
                  </span>
                </button>
              )}
            </div>
          </div>

          {hasChaptersAvailable && (
            <div className="space-y-3 border-t border-white/[0.06] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#94A3B8]">
                  {chapterTitles.slice(0, 5).map((ch, i) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setShowChapterListEditor(true)}
                      title="Bölüm isimlerini düzenlemek için tıklayın"
                      className="rounded border border-white/[0.07] bg-[#131924] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                    >
                      {formatMMSS(ch.startSec)} · {ch.title}
                      {i === 4 && chapterTitles.length > 5 ? ` +${chapterTitles.length - 5}` : ''}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowChapterListEditor((v) => !v)}
                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      showChapterListEditor
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                        : 'border-white/[0.1] bg-[#131924] text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Başlıkları Düzenle ({chapterTitles.length})</span>
                    {showChapterListEditor ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {effectiveBurnChapters && (
                    <button
                      type="button"
                      onClick={() => setShowChapterStyleEditor((v) => !v)}
                      className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                    >
                      <Palette className="h-3.5 w-3.5 text-[#D99B26]" />
                      <span>Başlık Stili &amp; Fade</span>
                      {showChapterStyleEditor ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>

              {showChapterListEditor && (
                <div className="max-h-80 space-y-2 overflow-y-auto rounded-md border border-white/[0.08] bg-[#131924]/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                    <span>
                      Bölüm isimlerini, üst etiketleri ve başlangıç saniyelerini doğrudan buradan düzenleyebilirsiniz.
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          'bolum_basliklari.txt',
                          chaptersToTxt(chapterTitles),
                          'text/plain;charset=utf-8'
                        )
                      }
                      className="flex items-center gap-1 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                    >
                      <Download className="h-3 w-3 text-[#D99B26]" />
                      <span>Başlıkları İndir (.TXT)</span>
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
                            <span
                              title="Sürükleyerek sırayı değiştir"
                              onMouseDown={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = true;
                              }}
                              className="flex cursor-grab items-center rounded p-0.5 text-[#64748B] transition-colors hover:bg-white/[0.06] hover:text-[#CBD5E1] active:cursor-grabbing"
                            >
                              <GripVertical className="h-3.5 w-3.5" />
                            </span>

                            <span className="font-mono text-[11px] font-semibold tabular-nums text-[#D99B26]">
                              #{idx + 1}
                            </span>

                            <div
                              className="flex items-center gap-1.5 font-mono text-[11px]"
                              onMouseDown={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = false;
                              }}
                              onMouseUp={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = true;
                              }}
                            >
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
                                onBlur={(e) => {
                                  const card = e.currentTarget.closest(
                                    '[data-chapter-card]'
                                  ) as HTMLElement | null;
                                  if (card) card.draggable = true;
                                  handleCommitChapterTime(entry.id);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') e.currentTarget.blur();
                                }}
                                className="w-20 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                            </div>

                            <div
                              className="flex items-center gap-1 font-mono text-[11px]"
                              onMouseDown={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = false;
                              }}
                              onMouseUp={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = true;
                              }}
                            >
                              <span className="text-[#64748B]">Süre:</span>
                              <input
                                type="number"
                                aria-label="Bölüm başlığı görünme süresi (saniye)"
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
                                onBlur={(e) => {
                                  const card = e.currentTarget.closest(
                                    '[data-chapter-card]'
                                  ) as HTMLElement | null;
                                  if (card) card.draggable = true;
                                }}
                                className="w-14 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                              <span className="text-[#64748B]">sn</span>
                            </div>

                            {isRowOutOfOrder && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  title="Bu bölümün başlangıç zamanı sırasıyla uyuşmuyor; videoda chapters.ass zamana göre sıralanır."
                                  className="rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-200"
                                >
                                  ⚠️ Zaman sırası dışı ({formatMMSS(entry.startSec)})
                                </span>
                                {isFirstOutOfOrder && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setChapterTimeDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[entry.id];
                                        return next;
                                      });
                                      onChangeChapterTitles(
                                        sortChaptersByStartSec(
                                          chapterTitles.map((ch) =>
                                            ch.id === entry.id ? { ...ch, startSec: 0 } : ch
                                          )
                                        )
                                      );
                                    }}
                                    className="rounded border border-emerald-400/45 bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25"
                                  >
                                    00:00 Yap
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveChapter(idx, idx - 1)}
                              title="Yukarı taşı"
                              aria-label="Bölümü yukarı taşı"
                              className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === chapterTitles.length - 1}
                              onClick={() => handleMoveChapter(idx, idx + 1)}
                              title="Aşağı taşı"
                              aria-label="Bölümü aşağı taşı"
                              className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteChapterRow(entry.id)}
                              title="Bu bölüm başlığını sil"
                              className="rounded p-1 text-[#64748B] transition-colors hover:bg-rose-500/10 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div
                          className="grid grid-cols-1 gap-2 sm:grid-cols-12"
                          onMouseDown={(e) => {
                            const card = e.currentTarget.closest(
                              '[data-chapter-card]'
                            ) as HTMLElement | null;
                            if (card) card.draggable = false;
                          }}
                          onMouseUp={(e) => {
                            const card = e.currentTarget.closest(
                              '[data-chapter-card]'
                            ) as HTMLElement | null;
                            if (card) card.draggable = true;
                          }}
                        >
                          <div className="sm:col-span-4">
                            <input
                              type="text"
                              value={entry.eyebrow || ''}
                              onChange={(e) =>
                                handleUpdateChapterRow(entry.id, { eyebrow: e.target.value })
                              }
                              onBlur={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = true;
                              }}
                              placeholder="Üst etiket (örn. BÖLÜM 1 — boş bırakılabilir)"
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
                              onBlur={(e) => {
                                const card = e.currentTarget.closest(
                                  '[data-chapter-card]'
                                ) as HTMLElement | null;
                                if (card) card.draggable = true;
                              }}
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

        {/* AI Video Natural Ambient Audio Card (Google Flow) */}
        <div className="mt-4 space-y-3 rounded-md border border-emerald-500/25 bg-emerald-950/15 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Volume2
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  aiVideoAudioEnabled ? 'text-emerald-400' : 'text-[#64748B]'
                }`}
              />
              <div>
                <p className="text-xs font-medium text-[#E2E8F0]">
                  🎬 AI Video Ortam Sesleri (Flow Ateş / Rüzgâr / Doğa)
                </p>
                <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                  {aiVideoSceneCount > 0 ? (
                    <>
                      {aiVideoSceneCount} adet AI Video sahnesinin kendi doğal ortam sesi (ateş, rüzgâr,
                      kalabalık, doğa) anlatıcı sesinin altına{' '}
                      <span className="font-mono text-emerald-300">{aiVideoAudioVolumeDb} dB</span>{' '}
                      seviyesinde yumuşak fade-in/out ile mikslenir.
                    </>
                  ) : (
                    <>
                      AI Video (Google Flow) sahneleri eklendiğinde kliplerin kendi doğal ortam sesleri
                      anlatıcı sesinin altına otomatik mikslenir.
                    </>
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={aiVideoAudioEnabled}
              onClick={() => onToggleEnableAiVideoAudio?.(!aiVideoAudioEnabled)}
              className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                aiVideoAudioEnabled
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
              }`}
            >
              <span>{aiVideoAudioEnabled ? 'Ortam Sesleri Açık' : 'Ortam Sesleri Kapalı'}</span>
            </button>
          </div>

          {aiVideoAudioEnabled && (
            <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-3">
              <label className="flex items-center gap-2 text-[11px] text-[#94A3B8]">
                <span>Ortam Sesi Seviyesi:</span>
                <input
                  type="range"
                  min={-30}
                  max={-12}
                  step={1}
                  value={aiVideoAudioVolumeDb}
                  onChange={(e) => onChangeAiVideoAudioVolumeDb?.(Number(e.target.value))}
                  className="studio-slider w-32 accent-emerald-400"
                />
                <span className="w-12 font-mono text-xs tabular-nums text-emerald-300">
                  {aiVideoAudioVolumeDb} dB
                </span>
              </label>
              <span className="text-[11px] text-[#64748B]">
                (Önerilen: -22 dB · Ses kanalı olmayan klipler güvenle atlanır)
              </span>
            </div>
          )}
        </div>

        {/* Sound Effects (SFX) Layer Card */}
        <div className="mt-4 space-y-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Volume2
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  sfxEnabled && sfxTrack.length > 0 ? 'text-sky-400' : 'text-[#64748B]'
                }`}
              />
              <div>
                <p className="text-xs font-medium text-[#E2E8F0]">
                  Sentetik Ses Efektleri (SFX · İsteğe Bağlı / Varsayılan Kapalı)
                </p>
                <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                  {sfxTrack.length > 0 ? (
                    <>
                      {sfxTrack.length} adet ses efekti planlandı (varsayılan seviye{' '}
                      <span className="font-mono text-[#CBD5E1]">{defaultSfxDb} dB</span>). Tek tıkla
                      dinleyebilir, dB seviyesini değiştirebilir veya tekil efekt silebilirsiniz.
                    </>
                  ) : (
                    <>
                      Henüz SFX eklenmedi. Bölüm başlıkları, animasyonlar ve sahne geçişleri için tek
                      tıkla otomatik SFX katmanı oluşturabilirsiniz.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onAutoGenerateSfx();
                  setShowSfxList(true);
                }}
                className="flex items-center gap-1.5 rounded-md border border-sky-400/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:bg-sky-500/25"
              >
                <Sparkles className="h-3.5 w-3.5 text-sky-300" />
                <span>
                  {sfxTrack.length > 0 ? 'Otomatik Yeniden Oluştur' : 'SFX Otomatik Oluştur'}
                </span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={sfxEnabled}
                onClick={() => onToggleEnableSfx(!sfxEnabled)}
                className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  sfxEnabled
                    ? 'border-sky-400/60 bg-sky-500/15 text-[#F1F5F9]'
                    : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                }`}
              >
                <span>
                  {sfxEnabled ? `SFX Açık (${sfxTrack.length})` : 'SFX Kapalı'}
                </span>
              </button>
            </div>
          </div>

          {sfxEnabled && (
            <div className="space-y-3 border-t border-white/[0.06] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-[11px] text-[#94A3B8]">
                    <span>Genel SFX Seviyesi:</span>
                    <input
                      type="range"
                      min={-35}
                      max={-6}
                      step={1}
                      value={defaultSfxDb}
                      onChange={(e) => onChangeSfxVolumeDb(Number(e.target.value))}
                      className="studio-slider w-28"
                    />
                    <span className="w-12 font-mono text-xs tabular-nums text-sky-300">
                      {defaultSfxDb} dB
                    </span>
                  </label>
                  {sfxTrack.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onChangeSfxTrack(sfxTrack.map((ev) => ({ ...ev, volumeDb: defaultSfxDb })))
                      }
                      className="rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-sky-400/50 hover:text-[#F1F5F9]"
                    >
                      Tümüne Uygula
                    </button>
                  )}
                </div>

                {sfxTrack.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSfxList((v) => !v)}
                    className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-sky-400/50 hover:text-[#F1F5F9]"
                  >
                    <span>SFX Listesi ({sfxTrack.length})</span>
                    {showSfxList ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>

              {showSfxList && sfxTrack.length > 0 && (
                <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-md border border-white/[0.08] bg-[#131924]/70 p-2.5">
                  {sfxTrack.map((ev, idx) => {
                    const isPlayingThis = playingSfxId === ev.id;
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0B0F17] px-2.5 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handlePreviewSfx(ev.id, ev.file)}
                            title={isPlayingThis ? 'Durdur' : 'Tarayıcıda dinle'}
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border transition-colors ${
                              isPlayingThis
                                ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                                : 'border-white/[0.1] bg-[#131924] text-[#CBD5E1] hover:border-sky-400/50 hover:text-sky-200'
                            }`}
                          >
                            {isPlayingThis ? (
                              <Square className="h-3 w-3 fill-current" />
                            ) : (
                              <Play className="h-3 w-3 fill-current" />
                            )}
                          </button>

                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#D99B26]">
                            #{idx + 1} · {formatMMSS(ev.atSec)}
                          </span>

                          <span
                            className="truncate text-xs text-[#E2E8F0]"
                            title={ev.label || ev.file}
                          >
                            {ev.label || ev.file}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label="SFX dosyası"
                            value={ev.file}
                            onChange={(e) => handleUpdateSfxEvent(ev.id, { file: e.target.value })}
                            className="rounded border border-white/[0.1] bg-[#131924] px-2 py-1 font-mono text-[11px] text-[#CBD5E1] focus:border-sky-400/60 focus:outline-none"
                          >
                            {sfxFileChoices.map((fname) => (
                              <option key={fname} value={fname}>
                                {fname}
                              </option>
                            ))}
                          </select>

                          <div className="flex items-center gap-1 font-mono text-[11px]">
                            <input
                              type="number"
                              aria-label="SFX ses seviyesi (dB)"
                              min={-40}
                              max={0}
                              step={1}
                              value={ev.volumeDb}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (Number.isFinite(val)) {
                                  handleUpdateSfxEvent(ev.id, {
                                    volumeDb: Math.max(-40, Math.min(0, Math.round(val))),
                                  });
                                }
                              }}
                              className="w-14 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-1 text-center tabular-nums text-sky-200 focus:border-sky-400/60 focus:outline-none"
                            />
                            <span className="text-[#64748B]">dB</span>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDeleteSfxEvent(ev.id)}
                            title="Bu SFX efektini sil"
                            className="rounded p-1 text-[#64748B] transition-colors hover:bg-rose-500/10 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Optional Local Audio Filename Input (helpful when user uploaded SRT/TXT or wants silent video-only render) */}
        <div className="mt-5 flex flex-col justify-between gap-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/70 px-4 py-3 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <label htmlFor="export-audio-filename" className="block text-xs font-medium text-[#E2E8F0]">
              Medya Klasöründeki Ses Dosyası Adı <span className="font-normal text-[#64748B]">(İsteğe bağlı)</span>
            </label>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Boş bırakırsanız veya klasörde ses dosyası yoksa <span className="font-mono text-[#CBD5E1]">render.py</span> hata vermez;
              otomatik olarak sessiz 16:9 1080p video (<span className="font-mono text-[#CBD5E1]">belgesel_1080p.mp4</span>) üretir.
            </p>
          </div>
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
            <input
              id="export-audio-filename"
              type="text"
              value={audioFileName}
              onChange={(e) => onChangeAudioFileName(e.target.value)}
              placeholder="Sessiz render için boş bırakın"
              className="w-full rounded-md border border-white/[0.1] bg-[#131924] px-3 py-1.5 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none sm:w-56"
            />
            {audioFileName.trim() && (
              <button
                type="button"
                onClick={() => onChangeAudioFileName('')}
                className="shrink-0 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
              >
                Sessiz Yap
              </button>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-col items-start justify-between gap-5 lg:flex-row lg:items-center">
          <div className="space-y-2 text-xs text-[#94A3B8]">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#D99B26]" />
              <p className="leading-relaxed">
                {audioFileName.trim() ? (
                  <>
                    <strong className="font-medium text-[#E2E8F0]">Orijinal ses dokunulmadan korunur:</strong>{' '}
                    {isLosslessAudio
                      ? 'Ses dosyanız kayıpsız (.wav/.flac) olduğu için betik sesi sıkıştırmadan (-c:a copy) doğrudan Filmora uyumlu belgesel_1080p.mov oluşturur.'
                      : 'Betik sesi yeniden kodlamadan (-c:a copy) doğrudan Filmora uyumlu belgesel_1080p.mp4 oluşturur.'}
                  </>
                ) : (
                  <>
                    <strong className="font-medium text-[#E2E8F0]">Ses dosyası belirtilmedi:</strong>{' '}
                    Betik yalnızca 16:9 1080p görsel akışını (<span className="font-mono text-[#CBD5E1]">belgesel_1080p.mp4</span>) üretir; Filmora&apos;da doğrudan ses kanalınızın üzerine bırakabilirsiniz.
                  </>
                )}
              </p>
            </div>
            <p className="pl-6 text-[#64748B]">
              ZIP içindeki <span className="font-mono text-[#94A3B8]">timeline.json</span>,{' '}
              <span className="font-mono text-[#94A3B8]">render.py</span>
              {effectiveBurnSubtitles && (
                <>
                  , <span className="font-mono text-[#94A3B8]">subtitles.srt</span>
                </>
              )}
              {effectiveKineticSubtitles && (
                <>
                  , <span className="font-mono text-[#F5C451]">kinetic_subtitles.ass</span>
                </>
              )}
              {effectiveBurnChapters && (
                <>
                  , <span className="font-mono text-[#94A3B8]">chapters.ass</span>
                </>
              )}{' '}
              dosyalarını ses ve görsellerinizin olduğu klasöre bırakıp{' '}
              <span className="font-mono text-[#CBD5E1]">python render.py</span> komutunu çalıştırmanız yeterli.
            </p>
          </div>

          <button
            type="button"
            disabled={isDownloading}
            onClick={handleDownloadZip}
            className="flex w-full shrink-0 items-center justify-center gap-2 rounded-md bg-[#D99B26] px-6 py-3 text-sm font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:opacity-60 lg:w-auto"
          >
            {downloadedOnce ? (
              <Check className="h-4 w-4" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>
              {isDownloading
                ? 'Paket Hazırlanıyor...'
                : downloadedOnce
                  ? `kurgu_paketi.zip Tekrar İndir (${packageFileCount} Dosya)`
                  : `kurgu_paketi.zip İndir (${packageFileCount} Dosya)`}
            </span>
          </button>
        </div>
      </section>

      {/* File Inspector Tabs */}
      <section className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#131924]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('readme')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                currentTab === 'readme'
                  ? 'bg-[#1A2230] text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 text-[#D99B26]" />
              <span>README.md</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('render')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                currentTab === 'render'
                  ? 'bg-[#1A2230] text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5 text-[#D99B26]" />
              <span>render.py</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('timeline')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                currentTab === 'timeline'
                  ? 'bg-[#1A2230] text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <FileJson className="h-3.5 w-3.5 text-[#D99B26]" />
              <span>timeline.json</span>
            </button>
            {effectiveBurnSubtitles && (
              <button
                type="button"
                onClick={() => setActiveTab('subtitles')}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  currentTab === 'subtitles'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Subtitles className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>subtitles.srt</span>
              </button>
            )}
            {effectiveKineticSubtitles && (
              <button
                type="button"
                onClick={() => setActiveTab('kinetic')}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  currentTab === 'kinetic'
                    ? 'bg-[#1A2230] text-[#FEF3C7]'
                    : 'text-[#94A3B8] hover:text-[#FEF3C7]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 text-[#F5C451]" />
                <span>kinetic_subtitles.ass</span>
              </button>
            )}
            {effectiveBurnChapters && (
              <button
                type="button"
                onClick={() => setActiveTab('chapters')}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  currentTab === 'chapters'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Bookmark className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>chapters.ass</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyActive}
              className="flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#94A3B8] transition-colors hover:border-white/[0.16] hover:text-[#F1F5F9]"
            >
              {copiedTab === currentTab ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Kopyalandı</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Kopyala</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => downloadTextFile(activeFileName, activeContent)}
              className="flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#94A3B8] transition-colors hover:border-white/[0.16] hover:text-[#F1F5F9]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Tekil İndir</span>
            </button>
          </div>
        </div>

        <pre className="max-h-[440px] overflow-auto bg-[#0B0F17] p-5 font-mono text-xs leading-relaxed text-[#CBD5E1]">
          {activeContent}
        </pre>
      </section>
    </div>
  );
};
