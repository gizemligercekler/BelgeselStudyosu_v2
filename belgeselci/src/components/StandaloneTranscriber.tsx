import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logAction } from '../utils/clientLogger';
import {
  FileAudio,
  Upload,
  FileText,
  Download,
  Copy,
  Check,
  Loader2,
  AlertCircle,
  Search,
  Play,
  ArrowRight,
  Settings,
  X,
  ListOrdered,
  Clapperboard,
  MessageSquareQuote,
  Plus,
  Trash2,
  Palette,
  Bookmark,
  GripVertical,
  ArrowUp,
  ArrowDown,
  RefreshCw,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  CameraMotionType,
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  clampChapterSilenceThresholdSec,
  DialogueSubtitleEntry,
  DialogueSubtitleKind,
  EditorSettings,
  formatActiveLlmLabel,
  GeneratedScenePlanItem,
  PlanPreferences,
  SceneMediaType,
  StudioFlowSettings,
  SubtitleStyleConfig,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  chaptersToTxt,
  dialogueEntriesToSrt,
  formatHHMMSS,
  parseFlexibleTimeSec,
  parseSrtToSegments,
  readAudioDuration,
  scenePlanToPromptsOnlyTxt,
  scenePlanToUnifiedTxt,
  segmentsToSrt,
} from '../utils/mediaUtils';
import {
  formatMMSS,
  isStaticSceneMediaType,
  moveChapterInList,
  renumberChapterEyebrows,
  resolveSceneMediaType,
  sortChaptersByStartSec,
  validateTimelineEditorialRules,
} from '../utils/timelineMath';
import {
  CAMERA_MOTION_LABEL_MAP,
  MOTION_TEMPLATE_LABELS,
  SCENE_MEDIA_TYPE_META,
} from '../utils/sceneMediaMeta';
import { EditorialSummaryBar } from './EditorialSummaryBar';
import { downloadTextFile, generateChaptersAss } from '../utils/exportBundle';
import {
  auditSyncWithServer,
  ChapterTitleProgress,
  DialogueSubtitleProgress,
  extractChapterTitlesWithHydrogen,
  extractDialogueSubtitlesWithHydrogen,
  fetchProjectAudioAsFile,
  findCriticalAutoRepairRanges,
  findProblematicSceneRanges,
  generateScenePlanWithHydrogen,
  getScenePlanProgress,
  ProblematicSceneRange,
  regenerateSceneRangeWithServer,
  resolveSegmentRangeForWindow,
  RetryNotice,
  ScenePlanLiveProgressSnapshot,
  ScenePlanProgress,
  spliceRegeneratedSceneRange,
  SyncAuditIssueCode,
  SyncAuditResponse,
  TranscribeProgress,
  transcribeAudioInChunks,
} from '../services/editorApi';
import { SubtitleStyleEditor } from './SubtitleStyleEditor';
import {
  ChapterTitleStyleEditor,
  getChapterFadeTiming,
} from './ChapterTitleStyleEditor';
import { formatElapsedClock } from '../utils/autopilotProgress';
import {
  clampPercent,
  cleanStatusLogLine,
  computeProgressPercent,
  estimateEtaSecondsFromEma,
  formatEtaTurkish,
  formatStepCounterLabel,
  updateEmaDurationMs,
} from '../utils/progressEta';
import {
  notifyError,
  notifySuccess,
  notifyWarning,
} from '../utils/soundNotifier';

export const PREPROD_STORAGE_KEY = 'belgesel_on_hazirlik_v1';

interface PersistedPreprodState {
  sourceLabel?: string;
  audioDuration?: number;
  segments?: TranscriptSegment[];
  scenePlan?: GeneratedScenePlanItem[];
  planModelUsed?: string;
  selectiveEntries?: DialogueSubtitleEntry[];
  selectiveModelUsed?: string;
  chapterEntries?: ChapterTitleEntry[];
  chapterModelUsed?: string;
  activeRightTab?: 'transcript' | 'plan' | 'selective' | 'chapters';
}

function loadPreprodState(): PersistedPreprodState | null {
  try {
    const raw = window.localStorage.getItem(PREPROD_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedPreprodState;
  } catch {
    return null;
  }
}

export interface IncomingTranscribeAudioHandoff {
  file: File | null;
  serverAudioProjectSlug?: string;
  fileName: string;
  durationSec: number;
  autoStartTranscribe?: boolean;
  nonce: number;
}

interface StandaloneTranscriberProps {
  settings: EditorSettings;
  studioFlow: StudioFlowSettings;
  hasDeepgramKey: boolean;
  subtitleStyle: SubtitleStyleConfig;
  chapterTitleStyle: ChapterTitleStyleConfig;
  planPrefs: PlanPreferences;
  resetNonce: number;
  planResetNonce: number;
  incomingAudioHandoff?: IncomingTranscribeAudioHandoff | null;
  onHasDataChange: (hasData: boolean) => void;
  onRequestResetPlanMedia: () => void;
  onRequestClearAll: () => void;
  onChangeSubtitleStyle: (next: SubtitleStyleConfig) => void;
  onChangeChapterTitleStyle: (next: ChapterTitleStyleConfig) => void;
  onChangePlanPrefs: (next: PlanPreferences) => void;
  onChangeChapterSilenceThresholdSec?: (nextSec: number) => void;
  onOpenSettings: () => void;
  onUseTranscriptInEditor: (
    segments: TranscriptSegment[],
    sourceName: string,
    audioFile: File | null,
    durationSec: number,
    generatedPlan?: GeneratedScenePlanItem[],
    planFileName?: string,
    selectiveSubtitles?: DialogueSubtitleEntry[],
    chapterTitles?: ChapterTitleEntry[]
  ) => void;
  onTransferHybridPlanToTimeline: (
    generatedPlan: GeneratedScenePlanItem[],
    segments: TranscriptSegment[],
    sourceName: string,
    audioFile: File | null,
    durationSec: number,
    selectiveSubtitles?: DialogueSubtitleEntry[],
    chapterTitles?: ChapterTitleEntry[]
  ) => void;
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').trim() || 'belgesel';
}

export const StandaloneTranscriber: React.FC<StandaloneTranscriberProps> = ({
  settings,
  studioFlow,
  hasDeepgramKey,
  subtitleStyle,
  chapterTitleStyle,
  planPrefs,
  resetNonce,
  planResetNonce,
  incomingAudioHandoff = null,
  onHasDataChange,
  onRequestResetPlanMedia,
  onRequestClearAll,
  onChangeSubtitleStyle,
  onChangeChapterTitleStyle,
  onChangePlanPrefs,
  onChangeChapterSilenceThresholdSec,
  onOpenSettings,
  onUseTranscriptInEditor,
  onTransferHybridPlanToTimeline,
}) => {
  const initialSavedRef = useRef<PersistedPreprodState | null>(null);
  if (initialSavedRef.current === null) {
    initialSavedRef.current = loadPreprodState() ?? {};
  }
  const initialSaved = initialSavedRef.current;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);
  const audioElRef = useRef<HTMLAudioElement>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const selectiveAbortRef = useRef<AbortController | null>(null);
  const chapterAbortRef = useRef<AbortController | null>(null);
  const syncAuditAbortRef = useRef<AbortController | null>(null);
  const ttsScriptInputRef = useRef<HTMLInputElement>(null);

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioObjectUrl, setAudioObjectUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState<number>(
    typeof initialSaved.audioDuration === 'number' ? initialSaved.audioDuration : 0
  );
  const [sourceLabel, setSourceLabel] = useState<string>(initialSaved.sourceLabel || '');
  const [dragOver, setDragOver] = useState(false);

  // Deepgram transcription state
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [progress, setProgress] = useState<TranscribeProgress | null>(null);
  const [retryNotice, setRetryNotice] = useState<RetryNotice | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Transcript viewer state (hydrated from localStorage so refresh never wipes work!)
  const [segments, setSegments] = useState<TranscriptSegment[]>(
    Array.isArray(initialSaved.segments) ? initialSaved.segments : []
  );
  const [activeRightTab, setActiveRightTab] = useState<
    'transcript' | 'plan' | 'selective' | 'chapters'
  >(
    initialSaved.activeRightTab === 'plan' ||
      initialSaved.activeRightTab === 'selective' ||
      initialSaved.activeRightTab === 'chapters'
      ? initialSaved.activeRightTab
      : 'transcript'
  );
  const [viewMode, setViewMode] = useState<'timed' | 'plain'>('timed');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedType, setCopiedType] = useState<string | null>(null);
  const [currentPlaySec, setCurrentPlaySec] = useState<number>(-1);

  // Hydrogen Scene Plan + 16:9 2K Image Prompts state (persisted via planPrefs)
  const { styleDirection, targetScenesChoice, maxSceneSec } = planPrefs;
  const setStyleDirection = (val: string) => onChangePlanPrefs({ ...planPrefs, styleDirection: val });
  const setTargetScenesChoice = (val: number) =>
    onChangePlanPrefs({ ...planPrefs, targetScenesChoice: val });
  const setMaxSceneSec = (val: number) => onChangePlanPrefs({ ...planPrefs, maxSceneSec: val });
  const [chapterSilenceThresholdSec, setChapterSilenceThresholdSec] = useState<number>(() =>
    clampChapterSilenceThresholdSec(studioFlow.chapterSilenceThresholdSec)
  );
  useEffect(() => {
    setChapterSilenceThresholdSec(
      clampChapterSilenceThresholdSec(studioFlow.chapterSilenceThresholdSec)
    );
  }, [studioFlow.chapterSilenceThresholdSec]);
  const handleChapterSilenceThresholdInput = (rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    setChapterSilenceThresholdSec(parsed);
    if (parsed >= 1.0 && parsed <= 4.0) {
      onChangeChapterSilenceThresholdSec?.(clampChapterSilenceThresholdSec(parsed));
    }
  };
  const handleChapterSilenceThresholdBlur = () => {
    const clamped = clampChapterSilenceThresholdSec(chapterSilenceThresholdSec);
    setChapterSilenceThresholdSec(clamped);
    onChangeChapterSilenceThresholdSec?.(clamped);
  };
  const effectiveChapterSilenceThresholdSec = clampChapterSilenceThresholdSec(
    chapterSilenceThresholdSec
  );
  const silenceThresholdLabel = effectiveChapterSilenceThresholdSec.toFixed(2);
  const [isGeneratingPlan, setIsGeneratingPlan] = useState(false);
  const [planProgress, setPlanProgress] = useState<ScenePlanProgress | null>(null);
  const [planLiveSubProgress, setPlanLiveSubProgress] =
    useState<ScenePlanLiveProgressSnapshot | null>(null);
  const planJobIdRef = useRef<string | null>(null);
  const [planStartedAt, setPlanStartedAt] = useState<number | null>(null);
  const [planNowMs, setPlanNowMs] = useState<number>(() => Date.now());
  const [planRetryNotice, setPlanRetryNotice] = useState<RetryNotice | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [scenePlan, setScenePlan] = useState<GeneratedScenePlanItem[]>(
    Array.isArray(initialSaved.scenePlan) ? initialSaved.scenePlan : []
  );
  const [planModelUsed, setPlanModelUsed] = useState<string>(initialSaved.planModelUsed || '');
  const [planViewMode, setPlanViewMode] = useState<'cards' | 'txt'>('cards');
  const [planSearchQuery, setPlanSearchQuery] = useState('');

  // Hydrogen Selective Dialogue & Scripture Subtitle Extractor state
  const [isExtractingSelective, setIsExtractingSelective] = useState(false);
  const [selectiveProgress, setSelectiveProgress] = useState<DialogueSubtitleProgress | null>(null);
  const [selectiveRetryNotice, setSelectiveRetryNotice] = useState<RetryNotice | null>(null);
  const [selectiveError, setSelectiveError] = useState<string | null>(null);
  const [selectiveEntries, setSelectiveEntries] = useState<DialogueSubtitleEntry[]>(
    Array.isArray(initialSaved.selectiveEntries) ? initialSaved.selectiveEntries : []
  );
  const [selectiveModelUsed, setSelectiveModelUsed] = useState<string>(
    initialSaved.selectiveModelUsed || ''
  );
  const [selectiveViewMode, setSelectiveViewMode] = useState<'edit' | 'srt' | 'style'>('edit');
  const [selectiveTimeDrafts, setSelectiveTimeDrafts] = useState<
    Record<string, { start?: string; end?: string }>
  >({});

  // Hydrogen Documentary Chapter Titles (Lower-Left Box + <1s Fade) state
  const [isExtractingChapters, setIsExtractingChapters] = useState(false);
  const [chapterProgress, setChapterProgress] = useState<ChapterTitleProgress | null>(null);
  const [chapterRetryNotice, setChapterRetryNotice] = useState<RetryNotice | null>(null);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [chapterEntries, setChapterEntries] = useState<ChapterTitleEntry[]>(
    Array.isArray(initialSaved.chapterEntries) ? initialSaved.chapterEntries : []
  );
  const [chapterModelUsed, setChapterModelUsed] = useState<string>(
    initialSaved.chapterModelUsed || ''
  );
  const [chapterViewMode, setChapterViewMode] = useState<'edit' | 'style'>('edit');
  const [chapterTimeDrafts, setChapterTimeDrafts] = useState<Record<string, string>>({});
  const [draggedChapterId, setDraggedChapterId] = useState<string | null>(null);
  const [dragOverChapterId, setDragOverChapterId] = useState<string | null>(null);

  // 2-Layer Sync & Drift Audit state
  const [isAuditingSync, setIsAuditingSync] = useState(false);
  const [syncAuditReport, setSyncAuditReport] = useState<SyncAuditResponse | null>(null);
  const [showBoundaryNotes, setShowBoundaryNotes] = useState(false);
  const [syncAuditError, setSyncAuditError] = useState<string | null>(null);
  const [syncAuditSnapNotice, setSyncAuditSnapNotice] = useState<string | null>(null);
  const [isRegeneratingRanges, setIsRegeneratingRanges] = useState(false);
  const [regenRangesProgress, setRegenRangesProgress] = useState<string | null>(null);
  const [regenProgressState, setRegenProgressState] = useState<{
    completed: number;
    total: number;
    percent: number;
    etaSeconds: number | null;
    startedAt: number;
    isAutoRepair: boolean;
    currentLabel: string;
    statusLine: string;
  } | null>(null);
  const [regenNowMs, setRegenNowMs] = useState<number>(() => Date.now());
  const regenRangesAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setShowBoundaryNotes(false);
  }, [syncAuditReport]);

  // Manual Scene Range Regeneration panel state
  const [showManualRangePanel, setShowManualRangePanel] = useState(false);
  const [manualRangeStart, setManualRangeStart] = useState<string>('1');
  const [manualRangeEnd, setManualRangeEnd] = useState<string>('3');

  const audioUrlRef = useRef<string | null>(null);
  audioUrlRef.current = audioObjectUrl;

  useEffect(() => {
    return () => {
      transcribeAbortRef.current?.abort();
      planAbortRef.current?.abort();
      selectiveAbortRef.current?.abort();
      chapterAbortRef.current?.abort();
      syncAuditAbortRef.current?.abort();
      regenRangesAbortRef.current?.abort();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
  }, []);

  // Auto-save entire Pre-Production Studio workspace so browser reload NEVER wipes progress!
  useEffect(() => {
    const hasAnyStudioData = Boolean(
      sourceLabel ||
        segments.length > 0 ||
        scenePlan.length > 0 ||
        selectiveEntries.length > 0 ||
        chapterEntries.length > 0
    );
    onHasDataChange(hasAnyStudioData);
    try {
      if (!hasAnyStudioData) {
        window.localStorage.removeItem(PREPROD_STORAGE_KEY);
      } else {
        const payload: PersistedPreprodState = {
          sourceLabel,
          audioDuration,
          segments,
          scenePlan,
          planModelUsed,
          selectiveEntries,
          selectiveModelUsed,
          chapterEntries,
          chapterModelUsed,
          activeRightTab,
        };
        window.localStorage.setItem(PREPROD_STORAGE_KEY, JSON.stringify(payload));
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [
    sourceLabel,
    audioDuration,
    segments,
    scenePlan,
    planModelUsed,
    selectiveEntries,
    selectiveModelUsed,
    chapterEntries,
    chapterModelUsed,
    activeRightTab,
    onHasDataChange,
  ]);

  // Live 1-second timer + Pass 5 server progress poll while scene plan is generating
  useEffect(() => {
    if (!isGeneratingPlan) return;
    setPlanNowMs(Date.now());
    let active = true;
    const clockId = window.setInterval(() => setPlanNowMs(Date.now()), 1000);
    const pollId = window.setInterval(() => {
      const jobId = planJobIdRef.current;
      if (!jobId) return;
      void getScenePlanProgress(jobId).then((snap) => {
        if (!active || !snap) return;
        if (snap.active) {
          setPlanLiveSubProgress(snap);
        }
      });
    }, 1200);
    return () => {
      active = false;
      window.clearInterval(clockId);
      window.clearInterval(pollId);
    };
  }, [isGeneratingPlan]);

  // Live 1-second timer while auto-sync / range repair is running
  useEffect(() => {
    if (!isRegeneratingRanges) return;
    setRegenNowMs(Date.now());
    const id = window.setInterval(() => setRegenNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isRegeneratingRanges]);

  // Listen to global "Her Şeyi Temizle" reset trigger from TopBar
  const lastResetNonceRef = useRef(resetNonce);
  useEffect(() => {
    if (resetNonce !== lastResetNonceRef.current) {
      lastResetNonceRef.current = resetNonce;
      handleClearAll();
    }
  }, [resetNonce]);

  // Listen to safe "♻️ Plan & Medyayı Sıfırla" trigger (keeps transcript, chapters, selective subtitles & audio intact!)
  const lastPlanResetNonceRef = useRef(planResetNonce);
  useEffect(() => {
    if (planResetNonce !== lastPlanResetNonceRef.current) {
      lastPlanResetNonceRef.current = planResetNonce;
      planAbortRef.current?.abort();
      syncAuditAbortRef.current?.abort();
      regenRangesAbortRef.current?.abort();
      setScenePlan([]);
      setPlanModelUsed('');
      setSyncAuditReport(null);
      setSyncAuditError(null);
      setSyncAuditSnapNotice(null);
      setPlanError(null);
      setPlanSearchQuery('');
      setActiveRightTab((prev) => (prev === 'plan' ? 'transcript' : prev));
    }
  }, [planResetNonce]);

  const handleLoadSrtFile = async (file: File) => {
    setErrorMessage(null);
    setPlanError(null);
    setSelectiveError(null);
    setChapterError(null);
    try {
      const text = await file.text();
      const parsed = parseSrtToSegments(text);
      if (parsed.length === 0) {
        setErrorMessage('SRT dosyasında geçerli zaman damgalı satır bulunamadı.');
        return;
      }
      const lastEnd = parsed.reduce((max, s) => Math.max(max, s.endSec), 0);
      setSegments(parsed);
      setSourceLabel(file.name);
      if (!audioFile && lastEnd > 0) {
        setAudioDuration(Number(lastEnd.toFixed(2)));
      }
      setScenePlan([]);
      setPlanModelUsed('');
      setSelectiveEntries([]);
      setSelectiveModelUsed('');
      setChapterEntries([]);
      setChapterModelUsed('');
      setSyncAuditReport(null);
      setSyncAuditError(null);
      setSyncAuditSnapNotice(null);
      setActiveRightTab('transcript');
    } catch {
      setErrorMessage('SRT dosyası okunamadı.');
    }
  };

  const handleSelectFile = async (file: File) => {
    if (/\.srt$/i.test(file.name)) {
      await handleLoadSrtFile(file);
      return;
    }

    setErrorMessage(null);
    setPlanError(null);
    setSelectiveError(null);
    setChapterError(null);
    try {
      const { durationSec, objectUrl } = await readAudioDuration(file);
      if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
      setAudioFile(file);
      setAudioObjectUrl(objectUrl);
      setAudioDuration(durationSec);
      setSourceLabel(file.name);
      setSegments([]);
      setScenePlan([]);
      setPlanModelUsed('');
      setSelectiveEntries([]);
      setSelectiveModelUsed('');
      setChapterEntries([]);
      setChapterModelUsed('');
      setSyncAuditReport(null);
      setSyncAuditError(null);
      setSyncAuditSnapNotice(null);
      setSearchQuery('');
      setPlanSearchQuery('');
      setCurrentPlaySec(-1);
      setActiveRightTab('transcript');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Ses dosyası okunamadı.');
    }
  };

  const handleClearAll = () => {
    transcribeAbortRef.current?.abort();
    planAbortRef.current?.abort();
    selectiveAbortRef.current?.abort();
    chapterAbortRef.current?.abort();
    syncAuditAbortRef.current?.abort();
    if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
    setAudioFile(null);
    setAudioObjectUrl(null);
    setAudioDuration(0);
    setSourceLabel('');
    setSegments([]);
    setScenePlan([]);
    setPlanModelUsed('');
    setSelectiveEntries([]);
    setSelectiveModelUsed('');
    setChapterEntries([]);
    setChapterModelUsed('');
    setSyncAuditReport(null);
    setSyncAuditError(null);
    setSyncAuditSnapNotice(null);
    setSearchQuery('');
    setPlanSearchQuery('');
    setErrorMessage(null);
    setPlanError(null);
    setSelectiveError(null);
    setChapterError(null);
    setCurrentPlaySec(-1);
    setActiveRightTab('transcript');
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (isTranscribing || isGeneratingPlan || isExtractingSelective || isExtractingChapters) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void handleSelectFile(file);
  };

  const handleStartTranscribe = async (overrideFile?: File) => {
    const targetFile = overrideFile ?? audioFile;
    if (!targetFile) {
      setErrorMessage('Lütfen önce bir ses dosyası (.mp3, .wav, .m4a) seçin veya hazır .SRT yükleyin.');
      return;
    }

    const controller = new AbortController();
    transcribeAbortRef.current = controller;

    setIsTranscribing(true);
    setErrorMessage(null);
    setRetryNotice(null);
    logAction('Transkript', `Deepgram transkript başlatıldı: ${targetFile.name}`, {
      model: settings.deepgramModel,
    });

    try {
      const extracted = await transcribeAudioInChunks(targetFile, settings, {
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
        onRetryWait: (notice) => setRetryNotice(notice),
      });

      if (controller.signal.aborted) return;

      if (extracted.length === 0) {
        setErrorMessage('Ses kaydında çözümlenebilir konuşma metni bulunamadı.');
        notifyWarning('Transkript boş döndü', 'Ses kaydında çözümlenebilir konuşma metni bulunamadı.');
      } else {
        notifySuccess('Transkript tamamlandı', `${extracted.length} zaman damgalı segment çıkarıldı.`);
      }
      setSegments(extracted);
      setActiveRightTab('transcript');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setErrorMessage('Transkript işlemi iptal edildi.');
      } else {
        const msg =
          err instanceof Error ? err.message : 'Transkript çıkarılırken beklenmeyen bir hata oluştu.';
        setErrorMessage(msg);
        notifyError('Transkript hatası', msg);
      }
    } finally {
      setIsTranscribing(false);
      setProgress(null);
      setRetryNotice(null);
      transcribeAbortRef.current = null;
    }
  };

  // v4.8.3: Pre-attach Step 1 audio handoff so the director never has to select the audio file twice
  const lastHandoffNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!incomingAudioHandoff || incomingAudioHandoff.nonce === lastHandoffNonceRef.current) {
      return;
    }
    lastHandoffNonceRef.current = incomingAudioHandoff.nonce;
    let cancelled = false;

    const bindIncomingAudio = async () => {
      let incomingFile: File | null = incomingAudioHandoff.file;
      if (!incomingFile && incomingAudioHandoff.serverAudioProjectSlug) {
        try {
          setErrorMessage(null);
          incomingFile = await fetchProjectAudioAsFile(
            incomingAudioHandoff.serverAudioProjectSlug,
            incomingAudioHandoff.fileName
          );
          if (cancelled) return;
        } catch (err) {
          if (cancelled) return;
          const msg =
            err instanceof Error
              ? err.message
              : 'Sunucudaki proje sesi yüklenemedi.';
          setErrorMessage(msg);
          return;
        }
      }
      if (!incomingFile) {
        return;
      }

      const isSameFile =
        audioFile !== null &&
        audioFile.name === incomingFile.name &&
        audioFile.size === incomingFile.size &&
        audioFile.lastModified === incomingFile.lastModified;

      setErrorMessage(null);
      setPlanError(null);
      setSelectiveError(null);
      setChapterError(null);

      if (!isSameFile) {
        try {
          const { durationSec, objectUrl } = await readAudioDuration(incomingFile);
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
          setAudioFile(incomingFile);
          setAudioObjectUrl(objectUrl);
          setAudioDuration(durationSec > 0 ? durationSec : incomingAudioHandoff.durationSec);
          setSourceLabel(incomingAudioHandoff.fileName || incomingFile.name);
        } catch {
          if (cancelled) return;
          const fallbackUrl = URL.createObjectURL(incomingFile);
          if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
          setAudioFile(incomingFile);
          setAudioObjectUrl(fallbackUrl);
          setAudioDuration(incomingAudioHandoff.durationSec);
          setSourceLabel(incomingAudioHandoff.fileName || incomingFile.name);
        }
        setSegments([]);
        setScenePlan([]);
        setPlanModelUsed('');
        setSelectiveEntries([]);
        setSelectiveModelUsed('');
        setChapterEntries([]);
        setChapterModelUsed('');
        setSyncAuditReport(null);
        setSyncAuditError(null);
        setSyncAuditSnapNotice(null);
        setSearchQuery('');
        setPlanSearchQuery('');
        setCurrentPlaySec(-1);
        setActiveRightTab('transcript');
      }

      const canAutoTranscribe =
        incomingAudioHandoff.autoStartTranscribe === true &&
        !isTranscribing &&
        (!isSameFile || segments.length === 0) &&
        (hasDeepgramKey || Boolean(settings.deepgramApiKey.trim()));

      if (!cancelled && canAutoTranscribe) {
        void handleStartTranscribe(incomingFile);
      }
    };

    void bindIncomingAudio();
    return () => {
      cancelled = true;
    };
  }, [incomingAudioHandoff]);

  const handleGenerateScenePlan = async () => {
    if (segments.length === 0 || isGeneratingPlan) return;

    const controller = new AbortController();
    planAbortRef.current = controller;

    const startNow = Date.now();
    const nextPlanJobId = `plan_${startNow}_${Math.random().toString(36).slice(2, 8)}`;
    planJobIdRef.current = nextPlanJobId;
    setIsGeneratingPlan(true);
    setPlanLiveSubProgress(null);
    setPlanStartedAt(startNow);
    setPlanNowMs(startNow);
    setPlanError(null);
    setPlanRetryNotice(null);
    setScenePlan([]);
    setSyncAuditReport(null);
    setSyncAuditError(null);
    setSyncAuditSnapNotice(null);
    setActiveRightTab('plan');
    logAction('SahnePlanı', `Sahne planı üretimi başlatıldı (${segments.length} transkript segmenti)`, {
      provider: settings.llmProvider,
      maxSceneSec: planPrefs.maxSceneSec,
    });

    try {
      const effectiveDur =
        audioDuration > 0
          ? audioDuration
          : segments.reduce((m, s) => Math.max(m, s.endSec), 0);

      const { scenes, modelUsed } = await generateScenePlanWithHydrogen(
        segments,
        effectiveDur,
        settings,
        {
          planJobId: nextPlanJobId,
          signal: controller.signal,
          styleDirection,
          targetTotalScenes: targetScenesChoice,
          maxSceneDurationSec: maxSceneSec,
          studioFlow,
          onProgress: (p) => {
            setPlanProgress(p);
            // Reset stale sub-progress snapshot when advancing to a new block
            setPlanLiveSubProgress((prev) =>
              prev && prev.blockIndex !== p.currentBlock ? null : prev
            );
          },
          onRetryWait: (notice) => setPlanRetryNotice(notice),
          onPartialScenes: (partial) => setScenePlan(partial),
        }
      );

      if (controller.signal.aborted) return;

      setScenePlan(scenes);
      setPlanModelUsed(modelUsed);
      const hasFallbackSplit = scenes.some((s) => s.isFallbackSplit);
      if (hasFallbackSplit) {
        notifyWarning(
          'Sahne planı uyarı ile tamamlandı',
          `${scenes.length} sahne üretildi (${modelUsed}), bazı aralıklarda yedek bölme uygulandı.`
        );
      } else {
        notifySuccess(
          'Sahne planı hazır',
          `${scenes.length} sahne üretildi (${modelUsed}).`
        );
      }
      // Automatically run 0-AI Sync & Drift Audit right after scene plan completes,
      // and if genuine critical sync drift / time overlap / giant scene (excluding clone-only blocks)
      // is detected, automatically repair those ranges in at most 1 round without forcing a manual click.
      void (async () => {
        const auditReport = await handleRunSyncAudit('offline', scenes);
        if (!auditReport) return;
        const criticalRanges = findCriticalAutoRepairRanges(
          scenes,
          auditReport,
          segments,
          maxSceneSec
        );
        if (criticalRanges.length === 0) return;
        const rangeLabels = criticalRanges
          .map((r) =>
            r.firstOrderNumber === r.lastOrderNumber
              ? `#${r.firstOrderNumber}`
              : `#${r.firstOrderNumber}–#${r.lastOrderNumber}`
          )
          .join(', ');
        logAction(
          'SahnePlanı',
          `Plan sonrası kritik senkron/zaman/dev sahne tespit edildi (${rangeLabels}); otomatik 1 tur onarım başlatılıyor`,
          {
            rangeCount: criticalRanges.length,
            ranges: rangeLabels,
            reasons: Array.from(new Set(criticalRanges.flatMap((r) => r.reasons))).join(', '),
          }
        );
        await runRegenerateSceneRangesList(criticalRanges, {
          baseScenes: scenes,
          autoRepairRound: true,
        });
      })();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setPlanError('Sahne planı oluşturma işlemi iptal edildi.');
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Sahne planı oluşturulurken bir hata oluştu.';
        setPlanError(msg);
        notifyError('Sahne planı hatası', msg);
      }
    } finally {
      setIsGeneratingPlan(false);
      setPlanProgress(null);
      setPlanLiveSubProgress(null);
      setPlanStartedAt(null);
      setPlanRetryNotice(null);
      planJobIdRef.current = null;
      planAbortRef.current = null;
    }
  };

  const handleExtractSelectiveSubtitles = async (mode: 'offline' | 'ai' = 'offline') => {
    if (segments.length === 0 || isExtractingSelective) return;

    const controller = new AbortController();
    selectiveAbortRef.current = controller;

    setIsExtractingSelective(true);
    setSelectiveError(null);
    setSelectiveRetryNotice(null);
    setSelectiveEntries([]);
    setSelectiveTimeDrafts({});
    setActiveRightTab('selective');
    setSelectiveViewMode('edit');

    try {
      const effectiveDur =
        audioDuration > 0
          ? audioDuration
          : segments.reduce((m, s) => Math.max(m, s.endSec), 0);

      const { entries, modelUsed } = await extractDialogueSubtitlesWithHydrogen(
        segments,
        effectiveDur,
        settings,
        {
          mode,
          signal: controller.signal,
          onProgress: (p) => setSelectiveProgress(p),
          onRetryWait: (notice) => setSelectiveRetryNotice(notice),
          onPartialEntries: (partial) => setSelectiveEntries(partial),
        }
      );

      if (controller.signal.aborted) return;

      setSelectiveEntries(entries);
      setSelectiveModelUsed(modelUsed);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setSelectiveError('Seçme altyazı ayıklama işlemi iptal edildi.');
      } else {
        setSelectiveError(
          err instanceof Error
            ? err.message
            : 'Diyalog & ayet altyazısı çıkarılırken bir hata oluştu.'
        );
      }
    } finally {
      setIsExtractingSelective(false);
      setSelectiveProgress(null);
      setSelectiveRetryNotice(null);
      selectiveAbortRef.current = null;
    }
  };

  const handleUpdateSelectiveEntry = (
    id: string,
    patch: Partial<Omit<DialogueSubtitleEntry, 'id'>>
  ) => {
    setSelectiveEntries((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleCommitSelectiveTime = (id: string, field: 'start' | 'end') => {
    const draft = selectiveTimeDrafts[id]?.[field];
    setSelectiveTimeDrafts((prev) => {
      const next = { ...prev };
      if (next[id]) {
        const copy = { ...next[id] };
        delete copy[field];
        if (!copy.start && !copy.end) delete next[id];
        else next[id] = copy;
      }
      return next;
    });
    if (draft === undefined) return;
    const parsed = parseFlexibleTimeSec(draft);
    if (parsed === null) return;
    const maxCap = Math.max(audioDuration, 86400);
    const clamped = Math.max(0, Math.min(maxCap, parsed));
    setSelectiveEntries((prev) => {
      const updated = prev.map((item) => {
        if (item.id !== id) return item;
        if (field === 'start') {
          const nextEnd = Math.max(clamped + 0.5, item.endSec);
          return { ...item, startSec: clamped, endSec: nextEnd };
        }
        const nextEnd = Math.max(item.startSec + 0.5, clamped);
        return { ...item, endSec: nextEnd };
      });
      return [...updated].sort((a, b) => a.startSec - b.startSec);
    });
  };

  const handleDeleteSelectiveEntry = (id: string) => {
    setSelectiveEntries((prev) => prev.filter((item) => item.id !== id));
  };

  const handleAddManualSelectiveEntry = () => {
    const startSec =
      currentPlaySec >= 0
        ? Number(currentPlaySec.toFixed(2))
        : selectiveEntries.length > 0
          ? Number((selectiveEntries[selectiveEntries.length - 1].endSec + 1).toFixed(2))
          : 0;
    const endSec = Number((startSec + 4).toFixed(2));
    const newEntry: DialogueSubtitleEntry = {
      id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      startSec,
      endSec,
      kind: 'diyalog',
      source: 'Konuşmacı',
      text: '',
    };
    setSelectiveEntries((prev) => [...prev, newEntry].sort((a, b) => a.startSec - b.startSec));
    setSelectiveViewMode('edit');
  };

  const handleExtractChapterTitles = async (
    mode: 'offline' | 'ai' = 'offline',
    ttsCleanedScript?: string
  ) => {
    if (segments.length === 0) {
      setChapterError('Önce ses dosyasından transkript çıkarın veya hazır bir .SRT dosyası yükleyin.');
      return;
    }

    const effectiveDur =
      audioDuration > 0
        ? audioDuration
        : segments.reduce((max, s) => Math.max(max, s.endSec), 0);

    const controller = new AbortController();
    chapterAbortRef.current = controller;

    setIsExtractingChapters(true);
    setChapterError(null);
    setChapterRetryNotice(null);
    setActiveRightTab('chapters');
    setChapterViewMode('edit');

    try {
      const { chapters, modelUsed } = await extractChapterTitlesWithHydrogen(
        segments,
        effectiveDur,
        settings,
        {
          mode,
          defaultDurationSec: chapterTitleStyle.defaultDurationSec,
          chapterSilenceThresholdSec: effectiveChapterSilenceThresholdSec,
          ...(ttsCleanedScript ? { ttsCleanedScript } : {}),
          signal: controller.signal,
          onProgress: (p) => setChapterProgress(p),
          onRetryWait: (notice) => setChapterRetryNotice(notice),
        }
      );

      if (controller.signal.aborted) return;

      setChapterEntries(chapters);
      setChapterModelUsed(modelUsed);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setChapterError('Bölüm başlığı taraması iptal edildi.');
      } else {
        setChapterError(
          err instanceof Error
            ? err.message
            : 'Bölüm başlıkları çıkarılırken bir hata oluştu.'
        );
      }
    } finally {
      setIsExtractingChapters(false);
      setChapterProgress(null);
      setChapterRetryNotice(null);
      chapterAbortRef.current = null;
    }
  };

  const handleLoadTtsCleanedScriptFile = async (file: File) => {
    if (segments.length === 0) {
      setChapterError('Önce ses dosyasından transkript çıkarın veya hazır bir .SRT dosyası yükleyin.');
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) {
        setChapterError('Seçilen metin dosyası boş.');
        return;
      }
      await handleExtractChapterTitles('offline', text);
    } catch {
      setChapterError('script_tts_cleaned.txt dosyası okunamadı.');
    }
  };

  const handleUpdateChapterEntry = (
    id: string,
    patch: Partial<Omit<ChapterTitleEntry, 'id'>>
  ) => {
    setChapterEntries((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleCommitChapterTime = (id: string) => {
    const draft = chapterTimeDrafts[id];
    setChapterTimeDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (draft === undefined) return;
    const parsed = parseFlexibleTimeSec(draft);
    if (parsed === null) return;
    const maxCap = Math.max(audioDuration, 86400);
    const clamped = Math.max(0, Math.min(maxCap, parsed));
    setChapterEntries((prev) =>
      sortChaptersByStartSec(
        prev.map((item) => (item.id === id ? { ...item, startSec: clamped } : item))
      )
    );
  };

  const handleDeleteChapterEntry = (id: string) => {
    setChapterEntries((prev) => renumberChapterEyebrows(prev.filter((item) => item.id !== id)));
  };

  const handleAddManualChapterEntry = () => {
    const startSec =
      currentPlaySec >= 0
        ? Number(currentPlaySec.toFixed(2))
        : chapterEntries.length > 0
          ? Number((chapterEntries[chapterEntries.length - 1].startSec + 60).toFixed(2))
          : 0;
    const nextIndex = chapterEntries.length + 1;
    const newEntry: ChapterTitleEntry = {
      id: `chapter_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      startSec,
      durationSec: chapterTitleStyle.defaultDurationSec,
      eyebrow: `BÖLÜM ${nextIndex}`,
      title: 'Yeni Bölüm Başlığı',
    };
    setChapterEntries((prev) => sortChaptersByStartSec([...prev, newEntry]));
    setActiveRightTab('chapters');
    setChapterViewMode('edit');
  };

  const handleAddIntroChapterEntry = () => {
    const newEntry: ChapterTitleEntry = {
      id: `chapter_intro_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      startSec: 0,
      durationSec: chapterTitleStyle.defaultDurationSec,
      eyebrow: 'BÖLÜM 1',
      title: 'Giriş',
    };
    setChapterEntries((prev) => renumberChapterEyebrows([newEntry, ...prev]));
    setActiveRightTab('chapters');
    setChapterViewMode('edit');
  };

  const handleSortChaptersByTime = () => {
    setChapterEntries((prev) => sortChaptersByStartSec(prev));
    setChapterTimeDrafts({});
  };

  const handleMoveChapter = (fromIndex: number, toIndex: number) => {
    setChapterEntries((prev) => moveChapterInList(prev, fromIndex, toIndex));
  };

  const handleDropChapterOnId = (targetId: string) => {
    if (!draggedChapterId || draggedChapterId === targetId) {
      setDraggedChapterId(null);
      setDragOverChapterId(null);
      return;
    }
    setChapterEntries((prev) => {
      const fromIdx = prev.findIndex((c) => c.id === draggedChapterId);
      const toIdx = prev.findIndex((c) => c.id === targetId);
      return moveChapterInList(prev, fromIdx, toIdx);
    });
    setDraggedChapterId(null);
    setDragOverChapterId(null);
  };

  const handleSeekTo = (sec: number) => {
    const el = audioElRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, sec);
    void el.play().catch(() => undefined);
  };

  const handleRunSyncAudit = async (
    mode: 'offline' | 'ai' = 'offline',
    overrideScenes?: GeneratedScenePlanItem[],
    preserveSnapNotice = false
  ): Promise<SyncAuditResponse | null> => {
    const activeScenes = overrideScenes ?? scenePlan;
    if (segments.length === 0 || (activeScenes.length === 0 && chapterEntries.length === 0) || isAuditingSync) {
      return null;
    }

    syncAuditAbortRef.current?.abort();
    const controller = new AbortController();
    syncAuditAbortRef.current = controller;

    setIsAuditingSync(true);
    setSyncAuditError(null);
    if (!preserveSnapNotice) {
      setSyncAuditSnapNotice(null);
    }

    try {
      const effectiveDur =
        audioDuration > 0
          ? audioDuration
          : segments.reduce((m, s) => Math.max(m, s.endSec), 0);

      const report = await auditSyncWithServer(
        {
          segments,
          scenes: activeScenes,
          chapterTitles: chapterEntries,
          totalDurationSec: effectiveDur,
          chapterSilenceThresholdSec: effectiveChapterSilenceThresholdSec,
          maxSceneSec,
          mode,
        },
        settings,
        { signal: controller.signal }
      );

      if (controller.signal.aborted) return null;
      setSyncAuditReport(report);
      return report;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return null;
      setSyncAuditError(
        err instanceof Error
          ? err.message
          : 'Kayma ve senkron kontrolü sırasında beklenmeyen bir hata oluştu.'
      );
      return null;
    } finally {
      setIsAuditingSync(false);
      syncAuditAbortRef.current = null;
    }
  };

  const problematicSceneRanges = useMemo(
    () =>
      findProblematicSceneRanges(
        scenePlan,
        syncAuditReport?.sceneAudits || [],
        segments,
        maxSceneSec
      ),
    [scenePlan, syncAuditReport, segments, maxSceneSec]
  );

  const runRegenerateSceneRangesList = async (
    rangesInput: ProblematicSceneRange[],
    options?: {
      baseScenes?: GeneratedScenePlanItem[];
      autoRepairRound?: boolean;
    }
  ) => {
    const sourceScenes = options?.baseScenes ?? scenePlan;
    const isAutoRepair = options?.autoRepairRound === true;
    if (
      isRegeneratingRanges ||
      (!isAutoRepair && isAuditingSync) ||
      segments.length === 0 ||
      sourceScenes.length === 0 ||
      rangesInput.length === 0
    ) {
      return;
    }

    regenRangesAbortRef.current?.abort();
    const controller = new AbortController();
    regenRangesAbortRef.current = controller;

    const repairStartedAt = Date.now();
    setIsRegeneratingRanges(true);
    setRegenNowMs(repairStartedAt);
    setSyncAuditError(null);
    setSyncAuditSnapNotice(null);

    try {
      let workingPlan = [...sourceScenes];
      const rangesToFix = [...rangesInput].sort((a, b) => a.startSceneIdx - b.startSceneIdx);
      const totalRanges = rangesToFix.length;
      const fixedLabels: string[] = [];
      let rangeEmaMs: number | null = null;
      const docContext = segments
        .slice(0, 6)
        .map((s) => s.text)
        .join(' ')
        .slice(0, 420);

      // Process ranges from last to first so splicing never shifts earlier range indices
      for (let step = 0; step < totalRanges; step++) {
        const range = rangesToFix[totalRanges - 1 - step];
        const label =
          range.firstOrderNumber === range.lastOrderNumber
            ? `#${range.firstOrderNumber}`
            : `#${range.firstOrderNumber}–#${range.lastOrderNumber}`;
        const timeSpanLabel = `${formatMMSS(range.rangeStartSec)}–${formatMMSS(range.rangeEndSec)}`;
        const prefixLabel = isAutoRepair ? 'Otomatik kritik onarım' : 'Aralık yenileme';
        const stepStatusLine = cleanStatusLogLine(
          `${prefixLabel}: ${label} (${timeSpanLabel}) hazırlanıyor...`
        );
        const startPercent = computeProgressPercent(step, totalRanges, 5);
        const startEtaSec = estimateEtaSecondsFromEma(rangeEmaMs, totalRanges - step);
        setRegenRangesProgress(
          `${formatStepCounterLabel('Onarım', step, totalRanges, 'aralık')} · ${stepStatusLine}`
        );
        setRegenProgressState({
          completed: step,
          total: totalRanges,
          percent: startPercent,
          etaSeconds: startEtaSec,
          startedAt: repairStartedAt,
          isAutoRepair,
          currentLabel: `${label} (${timeSpanLabel})`,
          statusLine: stepStatusLine,
        });

        let prevStaticStreak = 0;
        for (let k = range.startSceneIdx - 1; k >= 0; k--) {
          if (isStaticSceneMediaType(resolveSceneMediaType(workingPlan[k]))) {
            prevStaticStreak += 1;
          } else {
            break;
          }
        }
        const prevScene = range.startSceneIdx > 0 ? workingPlan[range.startSceneIdx - 1] : null;
        const previousSceneSummary = prevScene
          ? `Önceki sahne #${prevScene.orderNumber}: "${prevScene.title}" (${prevScene.era || 'belirtilmemiş'}, ${formatMMSS(prevScene.startSec)}–${formatMMSS(prevScene.endSec)})`
          : '';

        const stepStartedAt = Date.now();
        const { scenes: regenerated, modelUsed } = await regenerateSceneRangeWithServer(
          {
            segments,
            startSegIdx: range.startSegIdx,
            endSegIdx: range.endSegIdx,
            rangeStartSec: range.rangeStartSec,
            rangeEndSec: range.rangeEndSec,
            startOrderNumber: range.firstOrderNumber,
            maxSceneSec,
            visualStyle: styleDirection,
            studioFlow,
            previousConsecutiveStaticCount: prevStaticStreak,
            previousSceneSummary,
            documentaryContext: docContext,
          },
          settings,
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;

        workingPlan = spliceRegeneratedSceneRange(
          workingPlan,
          range.startSceneIdx,
          range.endSceneIdx,
          regenerated
        );
        fixedLabels.unshift(`${label} → ${regenerated.length} yeni sahne`);
        if (modelUsed) {
          setPlanModelUsed(modelUsed);
        }

        const stepElapsedMs = Math.max(500, Date.now() - stepStartedAt);
        rangeEmaMs = updateEmaDurationMs(rangeEmaMs, stepElapsedMs, 0.45);
        const completedAfter = step + 1;
        const remainingAfter = totalRanges - completedAfter;
        const donePercent = computeProgressPercent(completedAfter, totalRanges);
        const doneEtaSec =
          remainingAfter <= 0
            ? 0
            : estimateEtaSecondsFromEma(rangeEmaMs, remainingAfter);
        const doneStatusLine = cleanStatusLogLine(
          remainingAfter > 0
            ? `${label} yenilendi (${regenerated.length} sahne) · Sıradaki aralığa geçiliyor...`
            : `${label} yenilendi · Senkron kontrolü güncelleniyor...`
        );
        setRegenRangesProgress(
          `${formatStepCounterLabel('Onarım', completedAfter, totalRanges, 'aralık')} · ${doneStatusLine}`
        );
        setRegenProgressState({
          completed: completedAfter,
          total: totalRanges,
          percent: donePercent,
          etaSeconds: doneEtaSec,
          startedAt: repairStartedAt,
          isAutoRepair,
          currentLabel: `${label} (${timeSpanLabel})`,
          statusLine: doneStatusLine,
        });
      }

      if (controller.signal.aborted) return;

      setScenePlan(workingPlan);
      const noticeText = isAutoRepair
        ? `Otomatik kritik onarım (1/1 tur) tamamlandı: ${fixedLabels.join(', ')} yenilendi (toplam ${workingPlan.length} sahne; sağlam sahnelere ve Bölüm Başlıklarına dokunulmadı). 0-AI senkron kontrolü güncellendi.`
        : `${fixedLabels.join(', ')} sıfır-kayma ile güncellendi (toplam ${workingPlan.length} sahne; sağlam sahnelere ve Bölüm Başlıklarına dokunulmadı). 0-AI senkron kontrolü yenilendi.`;
      setSyncAuditSnapNotice(noticeText);
      if (isAutoRepair) {
        logAction(
          'SahnePlanı',
          `Otomatik kritik onarım (1/1 tur) tamamlandı: ${fixedLabels.join(', ')} (toplam ${workingPlan.length} sahne)`,
          { sceneCount: workingPlan.length, repairedRanges: fixedLabels.length }
        );
        notifySuccess(
          'Otomatik kritik onarım tamamlandı',
          `${fixedLabels.join(', ')} yenilendi (toplam ${workingPlan.length} sahne).`
        );
      } else {
        notifySuccess(
          'Sahne aralığı yenilendi',
          `${fixedLabels.join(', ')} güncellendi (toplam ${workingPlan.length} sahne).`
        );
      }
      setIsRegeneratingRanges(false);
      setRegenRangesProgress(null);
      setRegenProgressState(null);
      regenRangesAbortRef.current = null;

      await handleRunSyncAudit('offline', workingPlan, true);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Seçili sahne aralığı yeniden planlanırken hata oluştu.';
      setSyncAuditError(msg);
      notifyError(isAutoRepair ? 'Otomatik kritik onarım hatası' : 'Aralık yenileme hatası', msg);
    } finally {
      setIsRegeneratingRanges(false);
      setRegenRangesProgress(null);
      setRegenProgressState(null);
      regenRangesAbortRef.current = null;
    }
  };

  const handleRegenerateProblematicSceneRanges = async () => {
    await runRegenerateSceneRangesList(problematicSceneRanges);
  };

  const handleRegenerateSingleRange = async (range: ProblematicSceneRange) => {
    await runRegenerateSceneRangesList([range]);
  };

  const manualRangeSelection = useMemo(() => {
    if (scenePlan.length === 0) return null;
    const rawStart = Math.floor(Number(manualRangeStart));
    const rawEnd = Math.floor(Number(manualRangeEnd));
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;
    const clampedStartOrd = Math.max(1, Math.min(scenePlan.length, rawStart));
    const clampedEndOrd = Math.max(clampedStartOrd, Math.min(scenePlan.length, rawEnd));
    const startSceneIdx = clampedStartOrd - 1;
    const endSceneIdx = clampedEndOrd - 1;
    const rangeStartSec = startSceneIdx === 0 ? 0 : Number(scenePlan[startSceneIdx - 1].endSec.toFixed(2));
    const rangeEndSec = Number(scenePlan[endSceneIdx].endSec.toFixed(2));
    const durationSec = Math.max(0, Number((rangeEndSec - rangeStartSec).toFixed(2)));
    const { startSegIdx, endSegIdx } = resolveSegmentRangeForWindow(
      scenePlan,
      startSceneIdx,
      endSceneIdx,
      segments
    );
    return {
      startSceneIdx,
      endSceneIdx,
      firstOrderNumber: scenePlan[startSceneIdx].orderNumber,
      lastOrderNumber: scenePlan[endSceneIdx].orderNumber,
      startSegIdx,
      endSegIdx,
      rangeStartSec,
      rangeEndSec,
      durationSec,
      sceneCount: endSceneIdx - startSceneIdx + 1,
      reasons: ['Manuel aralık seçimi'],
    };
  }, [scenePlan, manualRangeStart, manualRangeEnd, segments]);

  const handleRegenerateManualRange = async () => {
    if (!manualRangeSelection) return;
    await runRegenerateSceneRangesList([manualRangeSelection]);
  };

  const handleSnapDriftedChaptersToSilence = () => {
    if (!syncAuditReport) return;
    const driftedItems = syncAuditReport.chapterAudits.filter(
      (c) => c.status === 'drifted' && typeof c.suggestedStartSec === 'number'
    );
    if (driftedItems.length === 0) return;

    const byId = new Map<string, number>();
    const byIdx = new Map<number, number>();
    for (const item of driftedItems) {
      const targetSec = Number(item.suggestedStartSec!.toFixed(2));
      if (item.id) byId.set(item.id, targetSec);
      byIdx.set(item.index, targetSec);
    }

    let alignedCount = 0;
    setChapterEntries((prev) =>
      sortChaptersByStartSec(
        prev.map((entry, idx) => {
          const snappedSec = byId.has(entry.id)
            ? byId.get(entry.id)
            : byIdx.has(idx)
              ? byIdx.get(idx)
              : undefined;
          if (typeof snappedSec === 'number') {
            alignedCount += 1;
            return { ...entry, startSec: snappedSec };
          }
          return entry;
        })
      )
    );
    setChapterTimeDrafts({});

    setSyncAuditReport((prev) => {
      if (!prev) return prev;
      const updatedChapterAudits = prev.chapterAudits.map((c) => {
        if (c.status === 'drifted' && typeof c.suggestedStartSec === 'number') {
          return {
            ...c,
            startSec: Number(c.suggestedStartSec.toFixed(2)),
            status: 'locked' as const,
            lockedToSilence: true,
            deltaSec: 0,
            reason: `${(c.silenceGapSec ?? effectiveChapterSilenceThresholdSec).toFixed(2)} sn bölüm sessizliğine hizalandı.`,
          };
        }
        return c;
      });
      const lockedChapters = updatedChapterAudits.filter((c) => c.lockedToSilence).length;
      const driftedChapters = updatedChapterAudits.filter((c) => c.status === 'drifted').length;
      return {
        ...prev,
        summary: {
          ...prev.summary,
          lockedChapters,
          driftedChapters,
        },
        chapterAudits: updatedChapterAudits,
      };
    });

    setSyncAuditSnapNotice(
      `${alignedCount || driftedItems.length} bölüm başlığı ${silenceThresholdLabel} sn sessizlik çapasına milisaniye hassasiyetiyle hizalandı.`
    );
  };

  const plainText = useMemo(() => {
    if (segments.length === 0) return '';
    const paragraphs: string[] = [];
    for (let i = 0; i < segments.length; i += 4) {
      paragraphs.push(
        segments
          .slice(i, i + 4)
          .map((s) => s.text)
          .join(' ')
      );
    }
    return paragraphs.join('\n\n');
  }, [segments]);

  const wordCount = useMemo(() => {
    if (segments.length === 0) return 0;
    return segments
      .map((s) => s.text)
      .join(' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  }, [segments]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return segments;
    return segments.filter((s) => s.text.toLocaleLowerCase('tr-TR').includes(q));
  }, [segments, searchQuery]);

  const unifiedPlanTxt = useMemo(() => scenePlanToUnifiedTxt(scenePlan), [scenePlan]);
  const promptsOnlyTxt = useMemo(() => scenePlanToPromptsOnlyTxt(scenePlan), [scenePlan]);
  const selectiveSrtText = useMemo(
    () => dialogueEntriesToSrt(selectiveEntries, subtitleStyle.includeSourcePrefix),
    [selectiveEntries, subtitleStyle.includeSourcePrefix]
  );

  const planDurationStats = useMemo(() => {
    if (scenePlan.length === 0) return { avgSec: 0, maxSec: 0 };
    let total = 0;
    let longest = 0;
    for (const sc of scenePlan) {
      total += sc.durationSec;
      if (sc.durationSec > longest) longest = sc.durationSec;
    }
    return {
      avgSec: Math.round(total / scenePlan.length),
      maxSec: Math.round(longest),
    };
  }, [scenePlan]);

  const planEditorialReport = useMemo(() => {
    const asTimelineScenes: TimelineScene[] = scenePlan.map((sc, idx) => ({
      id: `plan_${sc.orderNumber}_${idx}`,
      orderNumber: sc.orderNumber,
      filename: `${sc.orderNumber}.jpg`,
      cleanTitle: sc.title,
      startSec: sc.startSec,
      endSec: sc.endSec,
      durationSec: sc.durationSec,
      renderDurationSec: sc.durationSec,
      zoomDirection: idx % 2 === 0 ? 'uzaklas' : 'yakinlas',
      startScale: 1,
      endScale: 1,
      matchedExcerpt: sc.title,
      mediaType: resolveSceneMediaType({ mediaType: sc.mediaType }),
      cameraMotion: sc.cameraMotion,
      stockQueries: sc.stockQueries,
      motionSpec: sc.motionSpec,
    }));
    return validateTimelineEditorialRules(asTimelineScenes, studioFlow, maxSceneSec);
  }, [scenePlan, studioFlow, maxSceneSec]);

  const handleChangePlanSceneMediaType = (orderNumber: number, nextType: SceneMediaType) => {
    setScenePlan((prev) =>
      prev.map((item) => {
        if (item.orderNumber !== orderNumber) return item;
        const nextCameraMotion: CameraMotionType | undefined = isStaticSceneMediaType(nextType)
          ? item.cameraMotion || (item.orderNumber % 2 === 0 ? 'zoom_in' : 'zoom_out')
          : undefined;
        const nextStockQueries =
          (nextType === 'stock_video' || nextType === 'stock_image') &&
          (!item.stockQueries || item.stockQueries.length === 0)
            ? [item.era ? `ancient historical ${item.era}` : item.title]
            : item.stockQueries;
        const nextMotionSpec =
          nextType === 'motion_graphic' && !item.motionSpec
            ? {
                template: 'highlighter_doc',
                data: {
                  sourceLabel: item.era || item.title,
                  excerpt: item.title,
                  highlights: [item.title],
                  paperStyle: 'parchment_dark',
                },
              }
            : item.motionSpec;

        return {
          ...item,
          mediaType: nextType,
          cameraMotion: nextCameraMotion,
          stockQueries: nextStockQueries,
          motionSpec: nextMotionSpec,
        };
      })
    );
  };

  const filteredPlan = useMemo(() => {
    const q = planSearchQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return scenePlan;
    return scenePlan.filter(
      (item) =>
        item.title.toLocaleLowerCase('tr-TR').includes(q) ||
        item.era.toLocaleLowerCase('tr-TR').includes(q) ||
        item.imagePrompt.toLowerCase().includes(q) ||
        (item.transcriptSnippet && item.transcriptSnippet.toLocaleLowerCase('tr-TR').includes(q)) ||
        (item.mediaType && SCENE_MEDIA_TYPE_META[item.mediaType]?.label.toLocaleLowerCase('tr-TR').includes(q)) ||
        (item.stockQueries && item.stockQueries.some((sq) => sq.toLowerCase().includes(q))) ||
        String(item.orderNumber) === q
    );
  }, [scenePlan, planSearchQuery]);

  const copyToClipboard = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(key);
      window.setTimeout(() => setCopiedType((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setErrorMessage('Panoya kopyalanamadı; dosya olarak indirebilirsiniz.');
    }
  };

  const baseName = stripExtension(audioFile?.name || sourceLabel || 'belgesel');

  const handleDownloadSrt = () => {
    if (segments.length === 0) return;
    downloadTextFile(`${baseName}.srt`, segmentsToSrt(segments), 'application/x-subrip;charset=utf-8');
  };

  const handleDownloadSelectiveSrt = () => {
    if (!selectiveSrtText) return;
    downloadTextFile(
      `${baseName}_secme_diyalog_ayet.srt`,
      selectiveSrtText,
      'application/x-subrip;charset=utf-8'
    );
  };

  const handleDownloadTranscriptTxt = () => {
    if (!plainText) return;
    downloadTextFile(`${baseName}_transkript.txt`, plainText, 'text/plain;charset=utf-8');
  };

  const handleDownloadUnifiedPlanTxt = () => {
    if (!unifiedPlanTxt) return;
    downloadTextFile(`${baseName}_sahne_plani_ve_promptlar.txt`, unifiedPlanTxt, 'text/plain;charset=utf-8');
  };

  const handleDownloadPromptsOnlyTxt = () => {
    if (!promptsOnlyTxt) return;
    downloadTextFile(`${baseName}_promptlar.txt`, promptsOnlyTxt, 'text/plain;charset=utf-8');
  };

  const handleDownloadChaptersTxt = () => {
    if (chapterEntries.length === 0) return;
    downloadTextFile(
      `${baseName}_bolum_basliklari.txt`,
      chaptersToTxt(chapterEntries),
      'text/plain;charset=utf-8'
    );
  };

  const handleDownloadChaptersAss = () => {
    if (chapterEntries.length === 0) return;
    downloadTextFile(
      `${baseName}_bolum_basliklari.ass`,
      generateChaptersAss(chapterEntries, chapterTitleStyle),
      'text/plain;charset=utf-8'
    );
  };

  const transcribePercent =
    progress && progress.phase === 'transcribing' && progress.totalChunks > 0
      ? Math.round(((progress.currentChunk - 0.5) / progress.totalChunks) * 92)
      : progress?.phase === 'decoding'
        ? 10
        : 0;

  const planElapsedMs =
    isGeneratingPlan && planStartedAt !== null
      ? Math.max(0, planNowMs - planStartedAt)
      : 0;

  const planPercent = useMemo(() => {
    if (!planProgress || planProgress.totalBlocks <= 0) return isGeneratingPlan ? 4 : 0;
    const total = planProgress.totalBlocks;
    const completed = Math.max(
      0,
      Math.min(
        total,
        typeof planProgress.completedBlocks === 'number'
          ? planProgress.completedBlocks
          : Math.max(0, planProgress.currentBlock - 1)
      )
    );
    const basePct =
      typeof planProgress.percent === 'number' && Number.isFinite(planProgress.percent)
        ? clampPercent(planProgress.percent)
        : computeProgressPercent(completed, total);
    if (completed >= total) return 100;
    const blockSlice = 100 / total;
    // If live Pass 5 sub-progress is reported for the current block, map it cleanly into [55%..95%] of the block slice
    if (
      planLiveSubProgress?.active &&
      typeof planLiveSubProgress.total === 'number' &&
      planLiveSubProgress.total > 0 &&
      typeof planLiveSubProgress.completed === 'number'
    ) {
      const subRatio = Math.max(0, Math.min(1, planLiveSubProgress.completed / planLiveSubProgress.total));
      const subPct = blockSlice * (0.55 + subRatio * 0.4);
      return clampPercent(Math.min(99, Math.max(basePct, Math.round(basePct + subPct))));
    }
    // Gentle intra-block ramp up to 80% of the active block so the bar visibly breathes without overshooting
    const approxBlockSec = Math.max(25, completed > 0 ? planElapsedMs / 1000 / completed : 45);
    const activeBlockElapsedSec =
      completed > 0
        ? Math.max(0, planElapsedMs / 1000 - completed * approxBlockSec)
        : planElapsedMs / 1000;
    const intraPct = Math.min(
      blockSlice * 0.8,
      blockSlice * 0.8 * (1 - Math.exp(-activeBlockElapsedSec / Math.max(20, approxBlockSec)))
    );
    return clampPercent(Math.min(99, Math.max(basePct, Math.round(basePct + intraPct))));
  }, [planProgress, planLiveSubProgress, isGeneratingPlan, planElapsedMs]);

  const planEtaText = useMemo(() => {
    if (!isGeneratingPlan) return '';
    return formatEtaTurkish(planProgress?.etaSeconds ?? null);
  }, [isGeneratingPlan, planProgress?.etaSeconds]);

  const planCounterLabel = useMemo(() => {
    if (
      planLiveSubProgress?.active &&
      typeof planLiveSubProgress.total === 'number' &&
      planLiveSubProgress.total > 0
    ) {
      return formatStepCounterLabel(
        planLiveSubProgress.phaseLabel || 'Pass 5',
        planLiveSubProgress.completed ?? 0,
        planLiveSubProgress.total,
        planLiveSubProgress.unitLabel || 'özel animasyon'
      );
    }
    if (planProgress && planProgress.totalBlocks > 0) {
      return formatStepCounterLabel(
        'Bölüm',
        planProgress.currentBlock,
        planProgress.totalBlocks,
        ''
      );
    }
    return '';
  }, [planLiveSubProgress, planProgress]);

  const planCleanStatusLine = useMemo(() => {
    if (planLiveSubProgress?.active && planLiveSubProgress.message) {
      return cleanStatusLogLine(planLiveSubProgress.message);
    }
    if (planProgress?.message) {
      return cleanStatusLogLine(planProgress.message);
    }
    return '';
  }, [planLiveSubProgress, planProgress?.message]);

  const regenElapsedMs =
    isRegeneratingRanges && regenProgressState
      ? Math.max(0, regenNowMs - regenProgressState.startedAt)
      : 0;

  const regenDisplayPercent = useMemo(() => {
    if (!isRegeneratingRanges || !regenProgressState) return 0;
    const { completed, total, percent } = regenProgressState;
    if (total <= 0) return clampPercent(percent);
    if (completed >= total) return 100;
    const slice = 100 / total;
    const activeElapsedSec = Math.max(
      0,
      regenElapsedMs / 1000 - completed * Math.max(8, completed > 0 ? regenElapsedMs / 1000 / completed : 18)
    );
    const intra = slice * 0.78 * (1 - Math.exp(-activeElapsedSec / 18));
    return clampPercent(Math.min(99, Math.max(percent, Math.round(percent + intra))));
  }, [isRegeneratingRanges, regenProgressState, regenElapsedMs]);

  const regenEtaText = useMemo(() => {
    if (!isRegeneratingRanges || !regenProgressState) return '';
    return formatEtaTurkish(regenProgressState.etaSeconds);
  }, [isRegeneratingRanges, regenProgressState]);

  const regenCounterLabel = useMemo(() => {
    if (!regenProgressState || regenProgressState.total <= 0) return '';
    return formatStepCounterLabel(
      'Onarım',
      regenProgressState.completed,
      regenProgressState.total,
      'aralık'
    );
  }, [regenProgressState]);

  const selectivePercent =
    selectiveProgress && selectiveProgress.totalBlocks > 0
      ? Math.round(((selectiveProgress.currentBlock - 0.4) / selectiveProgress.totalBlocks) * 95)
      : 15;

  const deepgramModel = settings.deepgramModel === 'nova-2' ? 'nova-2' : 'nova-3';
  const hasAnyDeepgramKey = Boolean(settings.deepgramApiKey.trim() || hasDeepgramKey);
  const { fadeInMs: chFadeInMs, fadeOutMs: chFadeOutMs } = getChapterFadeTiming(chapterTitleStyle);
  const hasStudioWork = Boolean(
    sourceLabel ||
      segments.length > 0 ||
      scenePlan.length > 0 ||
      selectiveEntries.length > 0 ||
      chapterEntries.length > 0
  );
  const sceneAuditByOrder = useMemo(() => {
    const map = new Map<
      number,
      {
        status: 'ok' | 'warning' | 'drifted';
        severity?: 'ok' | 'warning' | 'error';
        issueCodes?: SyncAuditIssueCode[];
        reason: string;
      }
    >();
    if (syncAuditReport?.sceneAudits) {
      for (const item of syncAuditReport.sceneAudits) {
        map.set(item.orderNumber, {
          status: item.status,
          severity: item.severity,
          issueCodes: item.issueCodes,
          reason: item.reason,
        });
      }
    }
    return map;
  }, [syncAuditReport]);

  const busy =
    isTranscribing ||
    isGeneratingPlan ||
    isExtractingSelective ||
    isExtractingChapters ||
    isRegeneratingRanges;

  const renderSyncAuditCard = () => {
    if (!syncAuditReport && !syncAuditError && !syncAuditSnapNotice && !isRegeneratingRanges) return null;

    if (syncAuditError) {
      return (
        <div className="flex items-start justify-between gap-2.5 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-200">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <p className="leading-relaxed">{syncAuditError}</p>
          </div>
          <button
            type="button"
            onClick={() => setSyncAuditError(null)}
            aria-label="Hata uyarısını kapat"
            className="shrink-0 text-rose-300/70 hover:text-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      );
    }

    const renderLiveRepairProgressBlock = () => {
      if (!isRegeneratingRanges) return null;
      const pct = regenDisplayPercent;
      const statusText = cleanStatusLogLine(
        regenProgressState?.statusLine ||
          regenRangesProgress ||
          'Seçili sahne aralığı yenileniyor...'
      );
      return (
        <div className="space-y-2 rounded-md border border-[#D99B26]/35 bg-[#0B0F17]/80 px-3.5 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D99B26]" />
              <span className="truncate font-medium text-[#F1F5F9]">{statusText}</span>
            </div>
            <button
              type="button"
              onClick={() => regenRangesAbortRef.current?.abort()}
              className="shrink-0 rounded border border-white/[0.1] px-2 py-0.5 text-[11px] font-medium text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
            >
              İptal Et
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="font-semibold text-[#FDE68A]">
              %{pct}
              {regenCounterLabel ? ` · ${regenCounterLabel}` : ''}
            </span>
            <div className="flex items-center gap-2.5 text-[#CBD5E1]">
              <span>⏱️ {formatElapsedClock(regenElapsedMs)}</span>
              <span className="text-amber-200">⏳ {regenEtaText || 'Hesaplanıyor...'}</span>
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full bg-gradient-to-r from-[#D99B26] to-[#F5C451] transition-all duration-300"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>
        </div>
      );
    };

    if (!syncAuditReport) {
      if (isRegeneratingRanges) {
        return renderLiveRepairProgressBlock();
      }
      if (syncAuditSnapNotice) {
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/35 bg-emerald-950/25 px-3.5 py-2.5 text-xs text-emerald-300">
            <span>✅ {syncAuditSnapNotice}</span>
          </div>
        );
      }
      return null;
    }

    const { summary, mathIssues, sceneAudits, chapterAudits, modelUsed, aiAuditNote } =
      syncAuditReport;
    const isMildBoundaryNote = (sc: (typeof sceneAudits)[number]) =>
      sc.status === 'warning' &&
      sc.severity !== 'error' &&
      (Boolean(sc.issueCodes?.includes('boundary_lag')) ||
        /komşu ±10 sn|hafif sınır kayması/i.test(sc.reason || ''));
    const boundaryNoteScenes = sceneAudits.filter(isMildBoundaryNote);
    const criticalFlaggedScenes = sceneAudits.filter(
      (s) => s.status === 'drifted' || s.severity === 'error'
    );
    const otherWarningScenes = sceneAudits.filter(
      (s) => s.status === 'warning' && !isMildBoundaryNote(s)
    );
    const actionableFlaggedScenes = [...criticalFlaggedScenes, ...otherWarningScenes];
    const driftedChapterItems = chapterAudits.filter(
      (c) => c.status === 'drifted' && typeof c.suggestedStartSec === 'number'
    );
    const hasCriticalError =
      criticalFlaggedScenes.length > 0 ||
      (summary.giantScenes ?? 0) > 0 ||
      (summary.cloneBlockScenes ?? 0) > 0 ||
      summary.mathIssueCount > 0 ||
      problematicSceneRanges.length > 0;
    const hasNonBoundaryNotice = otherWarningScenes.length > 0 || summary.driftedChapters > 0;

    const rangeSummaryLabel = problematicSceneRanges
      .map((r) =>
        r.firstOrderNumber === r.lastOrderNumber
          ? `#${r.firstOrderNumber}`
          : `#${r.firstOrderNumber}–#${r.lastOrderNumber}`
      )
      .join(', ');

    return (
      <div
        className={`space-y-2.5 rounded-md border px-3.5 py-3 text-xs ${
          hasCriticalError
            ? 'border-rose-500/45 bg-rose-950/20 text-[#E2E8F0]'
            : hasNonBoundaryNotice
              ? 'border-amber-400/25 bg-amber-950/15 text-[#E2E8F0]'
              : 'border-emerald-400/30 bg-emerald-950/20 text-[#E2E8F0]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
            {!hasCriticalError && summary.totalScenes > 0 && (
              <>
                <span className="font-semibold text-emerald-300">
                  ✅ Plan üretime hazır (kritik kayma yok)
                </span>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-[#CBD5E1]">
                  {summary.okScenes}/{summary.totalScenes} sahne tam senkron
                </span>
              </>
            )}
            {hasCriticalError && summary.totalScenes > 0 && (
              <span>
                ✅ {summary.okScenes}/{summary.totalScenes} sahne tam senkron
              </span>
            )}
            {otherWarningScenes.length > 0 && (
              <>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-amber-300">⚠️ {otherWarningScenes.length} uyarı</span>
              </>
            )}
            {criticalFlaggedScenes.length > 0 && (
              <>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-rose-300">
                  ❌ {criticalFlaggedScenes.length} kritik sorun
                  {(summary.giantScenes ?? 0) > 0 || (summary.cloneBlockScenes ?? 0) > 0
                    ? ` (${[
                        (summary.giantScenes ?? 0) > 0 ? `${summary.giantScenes} Dev Sahne` : '',
                        (summary.cloneBlockScenes ?? 0) > 0
                          ? `${summary.cloneBlockScenes} Klon`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')})`
                    : ''}
                </span>
              </>
            )}
            {summary.mathIssueCount > 0 && (
              <>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-rose-300">⏱️ {summary.mathIssueCount} zaman sorunu</span>
              </>
            )}
            {summary.totalChapters > 0 && (
              <>
                {summary.totalScenes > 0 && (
                  <span aria-hidden="true" className="text-white/25">·</span>
                )}
                <span
                  className={
                    summary.driftedChapters > 0 ? 'text-amber-300' : 'text-emerald-300'
                  }
                >
                  Başlıklar: {summary.lockedChapters}/{summary.totalChapters} {silenceThresholdLabel} sn sessizliğe kilitli
                </span>
              </>
            )}
            <span className="rounded border border-white/[0.08] bg-[#0B0F17]/70 px-1.5 py-0.5 font-mono text-[10px] text-[#94A3B8]">
              {modelUsed || (syncAuditReport.modeUsed === 'ai' ? 'AI Hakem' : '0-AI Hızlı Denetim')}
            </span>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            {problematicSceneRanges.length > 1 && (
              <button
                type="button"
                disabled={isRegeneratingRanges || isAuditingSync || isGeneratingPlan}
                onClick={() => void handleRegenerateProblematicSceneRanges()}
                title={`Sağlam sahnelere ve Bölüm Başlıklarına dokunmadan tüm sorunlu aralıkları (${rangeSummaryLabel}) sırayla yenile`}
                className="flex max-w-full items-start gap-1.5 whitespace-normal break-words text-left rounded-md border border-rose-400/50 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isRegeneratingRanges ? (
                  <>
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-rose-200" />
                    <span className="break-words">{regenRangesProgress || 'Yeniden planlanıyor...'}</span>
                  </>
                ) : (
                  <span className="break-words">🔧 Tüm Sorunlu Aralıkları Yenile ({rangeSummaryLabel})</span>
                )}
              </button>
            )}
            {driftedChapterItems.length > 0 && (
              <button
                type="button"
                onClick={handleSnapDriftedChaptersToSilence}
                className="flex items-center gap-1 whitespace-nowrap rounded-md bg-[#D99B26] px-2.5 py-1 text-[11px] font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
              >
                <span>🧲 Başlıkları {silenceThresholdLabel} sn Sessizliğe Hizala</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSyncAuditReport(null);
                setSyncAuditSnapNotice(null);
              }}
              aria-label="Senkron raporunu kapat"
              className="rounded p-0.5 text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* One-Click Per-Block Regenerate Action Bar for Detected Giant / Clone / Drifted Ranges */}
        {problematicSceneRanges.length > 0 && (
          <div className="space-y-1.5 border-t border-white/[0.08] pt-2">
            <p className="text-[11px] font-semibold text-rose-200">
              Sorunlu Aralıklar (Sağlam sahnelere ve Bölüm Başlıklarına dokunmadan tek tıkla yenileyin):
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {problematicSceneRanges.map((range) => {
                const ordLabel =
                  range.firstOrderNumber === range.lastOrderNumber
                    ? `#${range.firstOrderNumber}`
                    : `#${range.firstOrderNumber}–#${range.lastOrderNumber}`;
                const timeLabel = `${formatMMSS(range.rangeStartSec)}–${formatMMSS(range.rangeEndSec)}`;
                const reasonTag = range.reasons.join(' · ');
                return (
                  <button
                    key={`regen-block-${range.startSceneIdx}-${range.endSceneIdx}`}
                    type="button"
                    disabled={isRegeneratingRanges || isAuditingSync || isGeneratingPlan}
                    onClick={() => void handleRegenerateSingleRange(range)}
                    title={`${reasonTag} — Sadece ${ordLabel} (${timeLabel}) aralığını AI ile yeniden üret`}
                    className="flex max-w-full flex-wrap items-center gap-1.5 whitespace-normal break-words text-left rounded-md border border-rose-400/55 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/35 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isRegeneratingRanges ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-200" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5 text-rose-200" />
                    )}
                    <span>
                      Bu Aralığı Yenile ({ordLabel} · {timeLabel})
                    </span>
                    {reasonTag && (
                      <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px] font-normal text-rose-200/90">
                        {reasonTag}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {isRegeneratingRanges && renderLiveRepairProgressBlock()}
          </div>
        )}

        {isRegeneratingRanges && problematicSceneRanges.length === 0 && (
          <div className="border-t border-white/[0.08] pt-2">
            {renderLiveRepairProgressBlock()}
          </div>
        )}

        {syncAuditSnapNotice && (
          <p className="text-[11px] font-medium text-emerald-300">✅ {syncAuditSnapNotice}</p>
        )}

        {aiAuditNote && (
          <p className="text-[11px] text-[#94A3B8]">{aiAuditNote}</p>
        )}

        {mathIssues.length > 0 && (
          <div className="space-y-1 border-t border-white/[0.07] pt-2">
            <p className="text-[11px] font-semibold text-rose-300">Matematiksel Zaman Uyarıları:</p>
            {mathIssues.slice(0, 6).map((mi, idx) => (
              <p key={`mi-${idx}`} className="text-[11px] text-rose-200/90">
                • {mi.message}
              </p>
            ))}
          </div>
        )}

        {driftedChapterItems.length > 0 && (
          <div className="space-y-1 border-t border-white/[0.07] pt-2">
            <p className="text-[11px] font-semibold text-amber-300">
              Kaymış Bölüm Başlıkları ({driftedChapterItems.length}):
            </p>
            {driftedChapterItems.map((ch) => (
              <div
                key={`dca-${ch.index}`}
                className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#CBD5E1]"
              >
                <span>
                  <strong className="text-[#F1F5F9]">{ch.title}</strong>:{' '}
                  <span className="font-mono text-amber-300">{formatHHMMSS(ch.startSec)}</span> →{' '}
                  <span className="font-mono text-emerald-300">
                    {formatHHMMSS(ch.suggestedStartSec!)}
                  </span>{' '}
                  <span className="text-[#94A3B8]">({ch.reason})</span>
                </span>
              </div>
            ))}
          </div>
        )}

        {actionableFlaggedScenes.length > 0 && (
          <div className="space-y-1 border-t border-white/[0.07] pt-2">
            <p
              className={`text-[11px] font-semibold ${
                criticalFlaggedScenes.length > 0 ? 'text-rose-300' : 'text-amber-300'
              }`}
            >
              Dikkat Gerektiren Sahneler ({actionableFlaggedScenes.length}):
            </p>
            <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
              {actionableFlaggedScenes.map((sc) => (
                <div
                  key={`fs-${sc.orderNumber}`}
                  className="flex flex-wrap items-start gap-2 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => handleSeekTo(sc.startSec)}
                    className="shrink-0 font-mono text-[#D99B26] hover:underline"
                    title="Bu saniyeden dinle"
                  >
                    #{sc.orderNumber} ({formatMMSS(sc.startSec)})
                  </button>
                  <span
                    className={
                      sc.status === 'drifted' || sc.severity === 'error'
                        ? 'font-semibold text-rose-300'
                        : 'font-semibold text-amber-300'
                    }
                  >
                    {sc.status === 'drifted' || sc.severity === 'error' ? 'Kritik' : 'Uyarı'}:
                  </span>
                  <span className="text-[#CBD5E1]">
                    {sc.title} — {sc.reason || 'Transkriptle konu uyuşmazlığı tespit edildi.'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {boundaryNoteScenes.length > 0 && (
          <div className="border-t border-white/[0.07] pt-2">
            <button
              type="button"
              onClick={() => setShowBoundaryNotes((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 rounded bg-white/[0.03] px-2.5 py-1.5 text-left text-[11px] text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#CBD5E1]"
            >
              <span>
                ℹ️ {boundaryNoteScenes.length} hafif sınır notu (üretim için sorun değil — incelemek
                için {showBoundaryNotes ? 'kapat' : 'aç'})
              </span>
              {showBoundaryNotes ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>
            {showBoundaryNotes && (
              <div className="mt-1.5 max-h-36 space-y-1 overflow-y-auto pl-2 pr-1">
                {boundaryNoteScenes.map((sc) => (
                  <div
                    key={`bn-${sc.orderNumber}`}
                    className="flex flex-wrap items-start gap-2 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => handleSeekTo(sc.startSec)}
                      className="shrink-0 font-mono text-[#D99B26] hover:underline"
                      title="Bu saniyeden dinle"
                    >
                      #{sc.orderNumber} ({formatMMSS(sc.startSec)})
                    </button>
                    <span className="text-[#94A3B8]">
                      {sc.title} — {sc.reason}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const activeLlmUi = useMemo(() => {
    const provider = String(settings.llmProvider || 'gemini');
    const customModel = (settings.customLlmModel || '').trim();
    const customUrl = (settings.customLlmBaseUrl || '').trim();
    const geminiModel = (settings.alignmentModel || 'gemini-4-helium').trim() || 'gemini-4-helium';
    const isHelium = geminiModel.toLowerCase().includes('helium');
    const isHydrogen = geminiModel.toLowerCase().includes('hydrogen');
    const geminiDisplay = isHelium
      ? 'Gemini 4 Helium'
      : isHydrogen
        ? 'Gemini 4 Hydrogen'
        : geminiModel;
    const geminiShort = isHelium ? 'Helium' : isHydrogen ? 'Hydrogen' : geminiModel;

    let descriptionModelLabel = geminiDisplay;
    let primaryEngineName = geminiShort;
    let autoOptionLabel = 'Otomatik (AI)';

    if (provider === 'custom_openai' || provider === 'custom_only') {
      descriptionModelLabel = customModel
        ? `Colab · ${customModel}`
        : customUrl
          ? 'Colab · Özel Sunucu'
          : 'Colab (Ayarlanmadı)';
      primaryEngineName = customModel ? `Colab (${customModel})` : 'Colab';
      autoOptionLabel = customModel ? `Otomatik (${customModel})` : 'Otomatik (AI)';
    } else if (provider === 'custom_with_gemini_fallback') {
      if (customModel) {
        descriptionModelLabel = `Colab · ${customModel} (+Gemini yedeği)`;
        primaryEngineName = `Colab (${customModel})`;
        autoOptionLabel = `Otomatik (${customModel})`;
      } else if (customUrl) {
        descriptionModelLabel = 'Colab · Özel Sunucu (+Gemini yedeği)';
        primaryEngineName = 'Colab';
        autoOptionLabel = 'Otomatik (AI)';
      } else {
        descriptionModelLabel = `${geminiDisplay} (+Colab yedeği)`;
        primaryEngineName = geminiShort;
        autoOptionLabel = 'Otomatik (AI)';
      }
    } else if (provider === 'gemini_with_custom_fallback') {
      descriptionModelLabel = customModel
        ? `${geminiDisplay} (+Colab · ${customModel})`
        : `${geminiDisplay} (+Colab)`;
      primaryEngineName = geminiShort;
      autoOptionLabel = 'Otomatik (AI)';
    }

    return {
      descriptionModelLabel,
      primaryEngineName,
      autoOptionLabel,
      generatePlanButtonLabel: `${primaryEngineName} ile Sahne Planı & Prompt Üret`,
      regeneratePlanButtonLabel: `${primaryEngineName} ile Sahne Planını Yeniden Üret`,
    };
  }, [settings.llmProvider, settings.customLlmModel, settings.customLlmBaseUrl, settings.alignmentModel]);

  return (
    <div className="mx-auto max-w-[1220px] space-y-6 px-4 py-8 sm:px-6">
      {/* Calm Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-6 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <p className="font-mono text-xs tracking-wider text-[#D99B26]">
            Ön Hazırlık Stüdyosu
          </p>
          <h1 className="font-display text-2xl font-medium tracking-tight text-[#F1F5F9] sm:text-3xl">
            Ses → Transkript &amp; Sahne Planı
          </h1>
          <p className="max-w-2xl text-sm text-[#94A3B8]">
            Belgesel sesinden zaman damgalı transkript çıkarın, ardından{' '}
            <span className="text-[#CBD5E1]">{activeLlmUi.descriptionModelLabel}</span> ile Nano Banana / Gemini uyumlu tam kare
            belgesel fotoğraf promptlarını ve saniye bazlı sahne planını tek{' '}
            <span className="font-mono text-[#CBD5E1]">.TXT</span> dosyasında üretin.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[#94A3B8]">
          <span>
            Transkript: <span className="font-mono text-[#E2E8F0]">Deepgram {deepgramModel}</span>
          </span>
          <span aria-hidden="true" className="text-white/20">·</span>
          <span>
            Plan:{' '}
            <span
              className={`font-mono ${
                settings.llmProvider === 'custom_openai' ||
                settings.llmProvider === 'custom_with_gemini_fallback' ||
                settings.llmProvider === 'gemini_with_custom_fallback'
                  ? 'text-sky-300'
                  : 'text-[#E2E8F0]'
              }`}
            >
              {formatActiveLlmLabel(settings)}
            </span>
          </span>
          {hasStudioWork && !busy && (
            <>
              <span aria-hidden="true" className="text-white/20">·</span>
              <button
                type="button"
                onClick={onRequestResetPlanMedia}
                title="Sadece Sahne Planı, Zaman Çizelgesi ve proje medyalarını sıfırla — Transkript, Bölüm Başlıkları, Seçme Altyazı ve Ayarlar korunur"
                className="flex items-center gap-1 rounded border border-amber-400/25 bg-amber-500/[0.08] px-2.5 py-1 text-xs font-medium text-amber-200 transition-colors hover:border-amber-400/50 hover:bg-amber-500/15 hover:text-amber-100"
              >
                <span>♻️ Plan &amp; Medyayı Sıfırla</span>
              </button>
              <button
                type="button"
                onClick={onRequestClearAll}
                className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200"
              >
                <Trash2 className="h-3 w-3" />
                <span>Her Şeyi Temizle</span>
              </button>
            </>
          )}
          <span aria-hidden="true" className="text-white/20">·</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex items-center gap-1 whitespace-nowrap text-[#CBD5E1] underline decoration-white/20 underline-offset-4 transition-colors hover:text-[#D99B26]"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Ayarlar</span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Stage 1 (Audio -> Transcript) + Stage 2 (Transcript -> Hydrogen Scene Plan & Prompts) */}
        <section className="space-y-6 rounded-lg border border-white/[0.08] bg-[#131924] p-6 lg:col-span-5">
          {/* Stage 1 Header */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                <FileAudio className="h-4 w-4 text-[#D99B26]" />
                <span>1. Ses Dosyası veya Hazır .SRT</span>
              </div>
              <span className="font-mono text-[11px] text-[#64748B]">MP3 · WAV · M4A · SRT</span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,.m4a,.aac,.flac,.ogg,.srt,audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleSelectFile(file);
                e.target.value = '';
              }}
            />

            <input
              ref={srtInputRef}
              type="file"
              accept=".srt,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleLoadSrtFile(file);
                e.target.value = '';
              }}
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onClick={() => !busy && fileInputRef.current?.click()}
              className={`group flex min-h-[144px] cursor-pointer flex-col items-center justify-center rounded-md border border-dashed p-5 text-center transition-colors ${
                dragOver
                  ? 'border-[#D99B26] bg-[#D99B26]/[0.06]'
                  : audioFile || segments.length > 0
                    ? 'border-white/[0.14] bg-[#0B0F17]/70 hover:border-white/[0.24]'
                    : 'border-white/[0.12] bg-[#0B0F17]/50 hover:border-[#D99B26]/50 hover:bg-[#0B0F17]'
              }`}
            >
              {audioFile ? (
                <div className="w-full space-y-2.5">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 text-[#D99B26]">
                    <FileAudio className="h-4 w-4" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="truncate px-2 text-sm font-medium text-[#F1F5F9]" title={audioFile.name}>
                      {audioFile.name}
                    </p>
                    <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                      Süre: {formatMMSS(audioDuration)} · {(audioFile.size / (1024 * 1024)).toFixed(1)} MB
                    </p>
                  </div>
                  {!busy && (
                    <div className="flex items-center justify-center gap-3 pt-0.5">
                      <span className="text-xs text-[#94A3B8] underline decoration-white/20 underline-offset-4 group-hover:text-[#F1F5F9]">
                        Değiştir
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClearAll();
                        }}
                        className="text-xs text-[#64748B] hover:text-rose-400"
                      >
                        Temizle
                      </button>
                    </div>
                  )}
                </div>
              ) : segments.length > 0 ? (
                <div className="w-full space-y-2.5">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 text-[#D99B26]">
                    <FileText className="h-4 w-4" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="truncate px-2 text-sm font-medium text-[#F1F5F9]" title={sourceLabel}>
                      {sourceLabel || 'Yüklenen Transkript (.srt)'}
                    </p>
                    <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                      {segments.length} satır · {formatMMSS(audioDuration)}
                    </p>
                  </div>
                  {!busy && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleClearAll();
                      }}
                      className="text-xs text-[#64748B] hover:text-rose-400"
                    >
                      Temizle
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-md border border-white/[0.08] bg-[#1A2230] text-[#94A3B8] group-hover:text-[#D99B26]">
                    <Upload className="h-4 w-4" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-[#E2E8F0]">
                      Ses dosyasını veya hazır .SRT&apos;yi buraya bırakın
                    </p>
                    <p className="text-xs text-[#64748B]">
                      Uzun kayıtlar 5 dakikalık 16kHz WAV parçalarıyla çözümlenir
                    </p>
                  </div>
                </div>
              )}
            </div>

            {audioObjectUrl && (
              <audio
                ref={audioElRef}
                src={audioObjectUrl}
                controls
                onTimeUpdate={(e) => setCurrentPlaySec(e.currentTarget.currentTime)}
                className="h-9 w-full rounded-md"
              />
            )}

            {!hasAnyDeepgramKey && !busy && audioFile && segments.length === 0 && (
              <div className="flex items-start justify-between gap-3 rounded-md border border-[#D99B26]/25 bg-[#D99B26]/[0.06] px-3 py-2 text-xs text-[#CBD5E1]">
                <p className="leading-relaxed">
                  Transkript için Ayarlar&apos;dan Deepgram API anahtarınızı girin veya hazır .SRT yükleyin.
                </p>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="shrink-0 whitespace-nowrap font-medium text-[#D99B26] underline underline-offset-4 hover:text-[#E5AA38]"
                >
                  Ayarlar
                </button>
              </div>
            )}

            {errorMessage && (
              <div className="flex items-start gap-2.5 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <p className="leading-relaxed">{errorMessage}</p>
              </div>
            )}

            {/* Stage 1 Progress or Action */}
            {isTranscribing ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D99B26]" />
                    <span className="truncate text-xs font-medium text-[#F1F5F9]">
                      {progress?.message || 'Hazırlanıyor...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => transcribeAbortRef.current?.abort()}
                    className="shrink-0 rounded-md border border-white/[0.1] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
                  >
                    İptal Et
                  </button>
                </div>
                {retryNotice !== null && (
                  <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                    {retryNotice.reason} — {retryNotice.secondsLeft} sn sonra yeniden denenecek...
                  </p>
                )}
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                  <div
                    className="h-full bg-[#D99B26] transition-all duration-300"
                    style={{ width: `${Math.max(6, transcribePercent)}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isGeneratingPlan}
                  onClick={() => void handleStartTranscribe()}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                    audioFile && segments.length === 0
                      ? 'cursor-pointer bg-[#D99B26] text-[#0B0F17] hover:bg-[#E5AA38]'
                      : 'cursor-pointer border border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#F1F5F9]'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>{segments.length > 0 ? 'Yeniden Transkript Çıkar' : 'Transkript Çıkar'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => srtInputRef.current?.click()}
                  className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-xs font-medium text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9] disabled:opacity-50"
                >
                  .SRT Yükle
                </button>
              </div>
            )}
          </div>

          {/* Stage 2: Hydrogen Scene Timing Plan + 16:9 2K Period-Accurate Image Prompts */}
          <div className="space-y-4 border-t border-white/[0.08] pt-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                <Clapperboard className="h-4 w-4 text-[#D99B26]" />
                <span>2. Sahne Planı &amp; Görsel Promptlar</span>
              </div>
              <span className="font-mono text-[11px] text-[#64748B]">Nano Banana · Free</span>
            </div>

            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Transkripti <span className="font-mono text-[#CBD5E1]">{activeLlmUi.descriptionModelLabel}</span> motoruna göndererek
              siyah şeritsiz, yalnızca pozitif tarihsel betimlemeli tam kare (
              <span className="font-mono text-[#CBD5E1]">full-frame</span>) belgesel fotoğraf promptlarını ve
              sahne sürelerini tek dosyada üretir.
            </p>

            {/* Compact Optional Controls */}
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="plan-scene-count" className="block text-[11px] font-medium text-[#94A3B8]">
                    Sahne Sayısı
                  </label>
                  <select
                    id="plan-scene-count"
                    disabled={busy}
                    value={targetScenesChoice}
                    onChange={(e) => setTargetScenesChoice(Number(e.target.value))}
                    className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-2 text-xs text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
                  >
                    <option value={0}>{activeLlmUi.autoOptionLabel}</option>
                    <option value={40}>~40 sahne</option>
                    <option value={70}>~70 sahne</option>
                    <option value={100}>~100 sahne</option>
                    <option value={130}>~130 sahne</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="plan-max-duration" className="block text-[11px] font-medium text-[#94A3B8]">
                    Maks. Görsel Süresi
                  </label>
                  <select
                    id="plan-max-duration"
                    disabled={busy}
                    value={maxSceneSec}
                    onChange={(e) => setMaxSceneSec(Number(e.target.value))}
                    className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-2 text-xs text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
                  >
                    <option value={20}>Maks. 20 saniye</option>
                    <option value={30}>Maks. 30 saniye</option>
                    <option value={45}>Maks. 45 saniye</option>
                    <option value={60}>Maks. 60 saniye (Önerilen)</option>
                    <option value={90}>Maks. 90 saniye</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="plan-style-note" className="block text-[11px] font-medium text-[#94A3B8]">
                  Görsel Stil <span className="text-[#64748B]">(İsteğe bağlı)</span>
                </label>
                <input
                  id="plan-style-note"
                  type="text"
                  disabled={busy}
                  value={styleDirection}
                  onChange={(e) => setStyleDirection(e.target.value)}
                  placeholder="Varsayılan: Tarihsel belgesel fotoğrafçılığı"
                  className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-2 text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
                />
              </div>
            </div>

            {planError && (
              <div className="flex items-start gap-2.5 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <p className="leading-relaxed">{planError}</p>
              </div>
            )}

            {isGeneratingPlan ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D99B26]" />
                    <span className="truncate text-xs font-medium text-[#F1F5F9]">
                      {planCleanStatusLine || `${activeLlmUi.primaryEngineName} sahne planını hazırlıyor...`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => planAbortRef.current?.abort()}
                    className="shrink-0 rounded-md border border-white/[0.1] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
                  >
                    İptal Et
                  </button>
                </div>

                {planRetryNotice !== null && (
                  <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                    {cleanStatusLogLine(planRetryNotice.reason)} — {planRetryNotice.secondsLeft} sn sonra yeniden denenecek...
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                  <span className="font-semibold text-[#FDE68A]">
                    %{planPercent}
                    {planCounterLabel ? ` · ${planCounterLabel}` : ''}
                  </span>
                  <div className="flex items-center gap-2.5 text-[#CBD5E1]">
                    <span>⏱️ {formatElapsedClock(planElapsedMs)}</span>
                    <span className="text-amber-200">⏳ {planEtaText}</span>
                  </div>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                  <div
                    className="h-full bg-gradient-to-r from-[#D99B26] to-[#F5C451] transition-all duration-300"
                    style={{ width: `${Math.max(4, planPercent)}%` }}
                  />
                </div>

                {planLiveSubProgress?.active && planLiveSubProgress.currentItem && (
                  <p className="truncate text-[11px] text-[#94A3B8]">
                    {cleanStatusLogLine(planLiveSubProgress.currentItem)}
                  </p>
                )}

                {scenePlan.length > 0 && (
                  <p className="font-mono text-[11px] tabular-nums text-[#64748B]">
                    Şu ana kadar {scenePlan.length} sahne ve belgesel fotoğraf promptu oluşturuldu...
                  </p>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={segments.length === 0 || isTranscribing}
                onClick={handleGenerateScenePlan}
                className={`flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  segments.length > 0
                    ? 'cursor-pointer bg-[#D99B26] text-[#0B0F17] hover:bg-[#E5AA38]'
                    : 'border border-white/[0.1] bg-[#1E293B] text-[#94A3B8]'
                }`}
              >
                <ListOrdered className="h-4 w-4" />
                <span>
                  {scenePlan.length > 0
                    ? activeLlmUi.regeneratePlanButtonLabel
                    : activeLlmUi.generatePlanButtonLabel}
                </span>
              </button>
            )}
          </div>

          {/* Stage 3: Selective Dialogue & Scripture Subtitle Extractor (0-AI Default + Optional AI) */}
          <div className="space-y-3.5 border-t border-white/[0.08] pt-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                <MessageSquareQuote className="h-4 w-4 text-[#D99B26]" />
                <span>3. Seçme Altyazı (Diyalog &amp; Ayet)</span>
              </div>
              <span className="font-mono text-[11px] text-[#64748B]">.SRT · 0-AI</span>
            </div>

            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Anlatıcıyı atlayıp tırnak içi alıntıları, doğrudan diyalogları ve kutsal metin ayetlerini
              kotasız <span className="text-[#CBD5E1]">0-AI Regex Motoru</span> ile anında{' '}
              <span className="font-mono text-[#CBD5E1]">.SRT</span> olarak ayıklar; isterseniz AI ile derin tarama
              yapabilirsiniz.
            </p>

            {selectiveError && (
              <div className="flex items-start gap-2.5 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <p className="leading-relaxed">{selectiveError}</p>
              </div>
            )}

            {isExtractingSelective ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D99B26]" />
                    <span className="truncate text-xs font-medium text-[#F1F5F9]">
                      {selectiveProgress?.message || 'Diyalog ve ayetler ayıklanıyor...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectiveAbortRef.current?.abort()}
                    className="shrink-0 rounded-md border border-white/[0.1] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
                  >
                    İptal Et
                  </button>
                </div>

                {selectiveRetryNotice !== null && (
                  <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                    {selectiveRetryNotice.reason} — {selectiveRetryNotice.secondsLeft} sn sonra yeniden denenecek...
                  </p>
                )}

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                  <div
                    className="h-full bg-[#D99B26] transition-all duration-300"
                    style={{ width: `${Math.max(10, selectivePercent)}%` }}
                  />
                </div>

                {selectiveEntries.length > 0 && (
                  <p className="font-mono text-[11px] tabular-nums text-[#64748B]">
                    Şu ana kadar {selectiveEntries.length} diyalog / ayet satırı bulundu...
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={segments.length === 0 || isTranscribing || isGeneratingPlan || isExtractingChapters}
                  onClick={() => void handleExtractSelectiveSubtitles('offline')}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    segments.length > 0
                      ? 'cursor-pointer border-[#D99B26]/50 bg-[#D99B26]/14 text-[#F1F5F9] hover:bg-[#D99B26]/24'
                      : 'border-white/[0.1] bg-[#0B0F17] text-[#64748B]'
                  }`}
                >
                  <span>⚡ Hızlı Ayıkla (0-AI · Kotasız)</span>
                </button>
                <button
                  type="button"
                  disabled={segments.length === 0 || isTranscribing || isGeneratingPlan || isExtractingChapters}
                  onClick={() => void handleExtractSelectiveSubtitles('ai')}
                  title="Gemini API kotası kullanarak tırnaksız tüm diyalog ve ayetleri derinlemesine tara"
                  className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-2 text-[11px] font-medium text-[#94A3B8] transition-colors hover:border-[#D99B26]/40 hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  AI ile Derin Ayıkla
                </button>
              </div>
            )}
          </div>

          {/* Stage 4: Documentary Chapter Titles (0-AI Configurable Silence Threshold + Optional AI) */}
          <div className="space-y-3.5 border-t border-white/[0.08] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
                <Bookmark className="h-4 w-4 text-[#D99B26]" />
                <span>4. Bölüm Başlıkları (Sol Alt Title)</span>
              </div>
              <div className="flex items-center gap-2">
                <label
                  htmlFor="stage4-silence-threshold"
                  title="Bölüm sessizlik eşiği (1.00–4.00 sn; 2.75 sn TTS duraklaması için 2.20 sn idealdir)"
                  className="flex items-center gap-1 rounded border border-white/[0.08] bg-[#0B0F17] px-1.5 py-0.5 text-[11px] text-[#94A3B8]"
                >
                  <span>Eşik</span>
                  <input
                    id="stage4-silence-threshold"
                    type="number"
                    min={1.0}
                    max={4.0}
                    step={0.05}
                    aria-label="Bölüm sessizlik eşiği (saniye)"
                    value={chapterSilenceThresholdSec}
                    onChange={(e) => handleChapterSilenceThresholdInput(e.target.value)}
                    onBlur={handleChapterSilenceThresholdBlur}
                    className="w-12 bg-transparent text-right font-mono text-[11px] tabular-nums text-[#F1F5F9] focus:outline-none"
                  />
                  <span className="font-mono text-[10px] text-[#64748B]">sn</span>
                </label>
                <span className="font-mono text-[11px] text-[#64748B]">.ASS · 0-AI</span>
              </div>
            </div>

            <p className="text-xs leading-relaxed text-[#94A3B8]">
              TTS&apos;nin bıraktığı <span className="text-[#CBD5E1]">{silenceThresholdLabel} sn bölüm sessizliklerinden</span> kapanışı
              (outro) otomatik eleyerek 0-AI ile anında başlık çıkarır; sol alt köşede{' '}
              <span className="text-[#CBD5E1]">1 saniyeden kısa</span> sürede belirip kaybolur.
            </p>

            {chapterError && (
              <div className="flex items-start gap-2.5 rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <p className="leading-relaxed">{chapterError}</p>
              </div>
            )}

            {isExtractingChapters ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D99B26]" />
                    <span className="truncate text-xs font-medium text-[#F1F5F9]">
                      {chapterProgress?.message || 'Bölüm geçişleri analiz ediliyor...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => chapterAbortRef.current?.abort()}
                    className="shrink-0 rounded-md border border-white/[0.1] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
                  >
                    İptal Et
                  </button>
                </div>

                {chapterRetryNotice !== null && (
                  <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                    {chapterRetryNotice.reason} — {chapterRetryNotice.secondsLeft} sn sonra yeniden denenecek...
                  </p>
                )}

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                  <div className="h-full w-2/3 animate-pulse bg-[#D99B26]" />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  ref={ttsScriptInputRef}
                  type="file"
                  accept=".txt,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleLoadTtsCleanedScriptFile(file);
                  }}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={segments.length === 0 || isTranscribing || isGeneratingPlan || isExtractingSelective}
                    onClick={() => void handleExtractChapterTitles('offline')}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      segments.length > 0
                        ? 'cursor-pointer border-[#D99B26]/50 bg-[#D99B26]/14 text-[#F1F5F9] hover:bg-[#D99B26]/24'
                        : 'border-white/[0.1] bg-[#0B0F17] text-[#64748B]'
                    }`}
                  >
                    <span>⚡ {silenceThresholdLabel} sn Sessizlikten Anında Bul (0-AI)</span>
                  </button>
                  <button
                    type="button"
                    disabled={segments.length === 0 || isTranscribing || isGeneratingPlan || isExtractingSelective}
                    onClick={() => void handleExtractChapterTitles('ai')}
                    title="Gemini API kotası kullanarak sinematik bölüm başlıkları türet (hata verirse otomatik 0-AI yedeğe düşer)"
                    className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-2 text-[11px] font-medium text-[#94A3B8] transition-colors hover:border-[#D99B26]/40 hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    AI ile Başlıklandır
                  </button>
                </div>
                <button
                  type="button"
                  disabled={segments.length === 0 || isTranscribing || isGeneratingPlan || isExtractingSelective}
                  onClick={() => ttsScriptInputRef.current?.click()}
                  title="Opsiyonel: script_tts_cleaned.txt dosyasındaki [BÖLÜM BAŞI] işaretlerinden gerçek başlıkları transkripte %100 kesinlikle eşle (0-AI)"
                  className="flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-400/25 bg-emerald-500/8 px-3 py-1.5 text-[11px] font-medium text-emerald-200 transition-colors hover:border-emerald-400/45 hover:bg-emerald-500/16 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>📄 script_tts_cleaned.txt Yükle (%100 Kesin)</span>
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Right: Unified Tabbed Output (Transkript | Sahne Planı | Seçme Altyazı | Bölüm Başlıkları) */}
        <section className="flex flex-col rounded-lg border border-white/[0.08] bg-[#131924] p-6 lg:col-span-7">
          {/* Output Tab Switcher */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
            <div className="inline-flex flex-wrap rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
              <button
                type="button"
                onClick={() => setActiveRightTab('transcript')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeRightTab === 'transcript'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <FileText className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>
                  Transkript{segments.length > 0 ? ` (${segments.length})` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveRightTab('plan')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeRightTab === 'plan'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <ListOrdered className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>
                  Sahne Planı{scenePlan.length > 0 ? ` (${scenePlan.length})` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveRightTab('selective')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeRightTab === 'selective'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <MessageSquareQuote className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>
                  Seçme Altyazı{selectiveEntries.length > 0 ? ` (${selectiveEntries.length})` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveRightTab('chapters')}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeRightTab === 'chapters'
                    ? 'bg-[#1A2230] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Bookmark className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>
                  Bölüm Başlıkları{chapterEntries.length > 0 ? ` (${chapterEntries.length})` : ''}
                </span>
              </button>
            </div>

            {activeRightTab === 'transcript' && segments.length > 0 && (
              <p className="font-mono text-xs tabular-nums text-[#64748B]">
                {segments.length} satır · {wordCount} kelime · {formatMMSS(audioDuration)}
              </p>
            )}
            {activeRightTab === 'plan' && scenePlan.length > 0 && (
              <p className="font-mono text-xs tabular-nums text-[#64748B]">
                {scenePlan.length} sahne · ort. {planDurationStats.avgSec} sn · maks. {planDurationStats.maxSec} sn · full-frame
              </p>
            )}
            {activeRightTab === 'selective' && selectiveEntries.length > 0 && (
              <p className="font-mono text-xs tabular-nums text-[#64748B]">
                {selectiveEntries.length} seçme satır{selectiveModelUsed ? ` · ${selectiveModelUsed}` : ''}
              </p>
            )}
            {activeRightTab === 'chapters' && chapterEntries.length > 0 && (
              <p className="font-mono text-xs tabular-nums text-[#64748B]">
                {chapterEntries.length} bölüm · Giriş {(chFadeInMs / 1000).toFixed(2)}s / Çıkış {(chFadeOutMs / 1000).toFixed(2)}s
                {chapterModelUsed ? ` · ${chapterModelUsed}` : ''}
              </p>
            )}
          </div>

          {/* TAB 1: TRANSCRIPT */}
          {activeRightTab === 'transcript' && (
            <>
              {segments.length === 0 ? (
                <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                  <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-md border border-white/[0.08] bg-[#0B0F17] text-[#64748B]">
                    <FileText className="h-5 w-5" />
                  </div>
                  <h2 className="text-sm font-medium text-[#E2E8F0]">
                    Transkript burada görünecek
                  </h2>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B]">
                    Sol taraftan ses dosyası yükleyip <span className="text-[#CBD5E1]">Transkript Çıkar</span>{' '}
                    düğmesine basın (veya mevcut <span className="font-mono text-[#CBD5E1]">.SRT</span> dosyanızı yükleyin).
                    Ardından tek tıkla <span className="text-[#CBD5E1]">{activeLlmUi.primaryEngineName}</span> ile sahne süre planını ve Nano Banana uyumlu belgesel fotoğraf promptlarını üretebilirsiniz.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Transcript Export Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
                      <button
                        type="button"
                        onClick={() => setViewMode('timed')}
                        className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                          viewMode === 'timed'
                            ? 'bg-[#1A2230] text-[#F1F5F9]'
                            : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                        }`}
                      >
                        Zaman Damgalı
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('plain')}
                        className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                          viewMode === 'plain'
                            ? 'bg-[#1A2230] text-[#F1F5F9]'
                            : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                        }`}
                      >
                        Düz Metin
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            viewMode === 'plain' ? plainText : segmentsToSrt(segments),
                            'transcript'
                          )
                        }
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
                      >
                        {copiedType === 'transcript' ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Kopyalandı</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-[#94A3B8]" />
                            <span>{viewMode === 'plain' ? 'Metni Kopyala' : 'SRT Kopyala'}</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadTranscriptTxt}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
                      >
                        <Download className="h-3.5 w-3.5 text-[#94A3B8]" />
                        <span>.TXT</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadSrt}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D99B26]/40 bg-[#D99B26]/15 px-3 py-1.5 text-xs font-semibold text-[#F1F5F9] transition-colors hover:bg-[#D99B26]/25"
                      >
                        <Download className="h-3.5 w-3.5 text-[#D99B26]" />
                        <span>.SRT İndir</span>
                      </button>
                    </div>
                  </div>

                  {viewMode === 'timed' && (
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Transkript içinde ara..."
                        className="w-full rounded-md border border-white/[0.08] bg-[#0B0F17] py-1.5 pl-8 pr-7 text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="Aramayı temizle"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )}

                  {viewMode === 'timed' ? (
                    <div className="max-h-[450px] divide-y divide-white/[0.05] overflow-y-auto rounded-md border border-white/[0.07] bg-[#0B0F17]/60">
                      {filteredSegments.length === 0 ? (
                        <div className="p-8 text-center text-xs text-[#64748B]">
                          &ldquo;{searchQuery}&rdquo; ile eşleşen satır bulunamadı.
                        </div>
                      ) : (
                        filteredSegments.map((seg, idx) => {
                          const isPlayingHere =
                            currentPlaySec >= seg.startSec && currentPlaySec <= seg.endSec;
                          return (
                            <div
                              key={`${seg.startSec}-${idx}`}
                              className={`flex items-start gap-3 px-3.5 py-2.5 transition-colors ${
                                isPlayingHere ? 'bg-[#D99B26]/[0.08]' : 'hover:bg-white/[0.02]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleSeekTo(seg.startSec)}
                                title="Bu saniyeden dinle"
                                className={`mt-0.5 flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums transition-colors ${
                                  isPlayingHere
                                    ? 'text-[#D99B26]'
                                    : 'text-[#64748B] hover:text-[#D99B26]'
                                }`}
                              >
                                <Play className="h-2.5 w-2.5" />
                                <span>
                                  {formatMMSS(seg.startSec)}–{formatMMSS(seg.endSec)}
                                </span>
                              </button>
                              <p className="text-sm leading-relaxed text-[#E2E8F0]">{seg.text}</p>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <textarea
                      readOnly
                      value={plainText}
                      rows={16}
                      className="w-full rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4 text-sm leading-relaxed text-[#E2E8F0] focus:border-[#D99B26]/50 focus:outline-none"
                    />
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 2: HYDROGEN SCENE PLAN & 16:9 2K IMAGE PROMPTS */}
          {activeRightTab === 'plan' && (
            <>
              {scenePlan.length === 0 ? (
                <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                  <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-md border border-white/[0.08] bg-[#0B0F17] text-[#64748B]">
                    {isGeneratingPlan ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[#D99B26]" />
                    ) : (
                      <Clapperboard className="h-5 w-5" />
                    )}
                  </div>
                  <h2 className="text-sm font-medium text-[#E2E8F0]">
                    {isGeneratingPlan
                      ? planCleanStatusLine || `${activeLlmUi.primaryEngineName} sahne planını yazıyor...`
                      : 'Sahne planı ve belgesel fotoğraf promptları burada görünecek'}
                  </h2>
                  {isGeneratingPlan && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2.5 font-mono text-xs tabular-nums">
                      <span className="rounded-full border border-[#D99B26]/40 bg-[#D99B26]/15 px-2.5 py-0.5 font-semibold text-[#FDE68A]">
                        %{planPercent}
                        {planCounterLabel ? ` · ${planCounterLabel}` : ''}
                      </span>
                      <span className="rounded-md border border-white/[0.08] bg-[#0B0F17] px-2.5 py-0.5 text-[#E2E8F0]">
                        ⏱️ {formatElapsedClock(planElapsedMs)}
                      </span>
                      <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-2.5 py-0.5 text-amber-200">
                        ⏳ {planEtaText}
                      </span>
                    </div>
                  )}
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B]">
                    {isGeneratingPlan
                      ? 'Uzun belgesellerde kesinti ve kayma olmaması için transkript 10 dakikalık bölümler halinde işlenir; sahneler geldikçe burada canlı listelenecektir.'
                      : `Önce soldan transkript çıkarın (veya .SRT yükleyin), ardından "${activeLlmUi.generatePlanButtonLabel}" düğmesine basın.`}
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Export & View Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="inline-flex rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
                      <button
                        type="button"
                        onClick={() => setPlanViewMode('cards')}
                        className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                          planViewMode === 'cards'
                            ? 'bg-[#1A2230] text-[#F1F5F9]'
                            : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                        }`}
                      >
                        Sahne Listesi
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlanViewMode('txt')}
                        className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                          planViewMode === 'txt'
                            ? 'bg-[#1A2230] text-[#F1F5F9]'
                            : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                        }`}
                      >
                        Tek .TXT Önizleme
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isAuditingSync || busy || segments.length === 0}
                        onClick={() => void handleRunSyncAudit('offline')}
                        title="Sahne planını ve bölüm başlıklarını transkriptle anında 0-AI motoruyla denetle"
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D99B26]/45 bg-[#D99B26]/12 px-3 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/22 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isAuditingSync ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                            <span>Kontrol Ediliyor...</span>
                          </>
                        ) : (
                          <span>🔍 Kayma &amp; Senkron Kontrolü Yap</span>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={busy || segments.length === 0 || scenePlan.length === 0}
                        onClick={() => {
                          setShowManualRangePanel((prev) => {
                            const next = !prev;
                            if (next && problematicSceneRanges.length > 0) {
                              setManualRangeStart(String(problematicSceneRanges[0].firstOrderNumber));
                              setManualRangeEnd(String(problematicSceneRanges[0].lastOrderNumber));
                            } else if (next) {
                              setManualRangeStart('1');
                              setManualRangeEnd(String(Math.min(scenePlan.length, 3)));
                            }
                            return next;
                          });
                        }}
                        title="İstediğiniz #başlangıç–#bitiş sahne aralığını sağlam sahnelere ve Bölüm Başlıklarına dokunmadan AI ile yeniden üretin"
                        className={`flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          showManualRangePanel
                            ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                            : 'border-sky-400/35 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                        }`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isRegeneratingRanges ? 'animate-spin' : ''}`}
                        />
                        <span>Aralık Yenile</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => copyToClipboard(unifiedPlanTxt, 'all-plan')}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
                      >
                        {copiedType === 'all-plan' ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Kopyalandı</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-[#94A3B8]" />
                            <span>Tümünü Kopyala</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadPromptsOnlyTxt}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
                      >
                        <Download className="h-3.5 w-3.5 text-[#94A3B8]" />
                        <span>Sadece Prompt</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadUnifiedPlanTxt}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#D99B26] px-3.5 py-1.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Plan + Prompt (.TXT) İndir</span>
                      </button>
                    </div>
                  </div>

                  {/* Always-Accessible Manual Scene Range Regenerator Panel */}
                  {showManualRangePanel && scenePlan.length > 0 && (
                    <div className="space-y-2 rounded-md border border-sky-400/35 bg-sky-950/20 px-3.5 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sky-200">
                            Manuel Aralık Yenileme:
                          </span>
                          <label className="flex items-center gap-1 text-[11px] text-[#CBD5E1]">
                            <span>Başlangıç Sahne #</span>
                            <input
                              type="number"
                              min={1}
                              max={scenePlan.length}
                              value={manualRangeStart}
                              onChange={(e) => setManualRangeStart(e.target.value)}
                              className="w-16 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 font-mono text-xs text-[#F1F5F9] focus:border-sky-400/60 focus:outline-none"
                            />
                          </label>
                          <label className="flex items-center gap-1 text-[11px] text-[#CBD5E1]">
                            <span>Bitiş Sahne #</span>
                            <input
                              type="number"
                              min={1}
                              max={scenePlan.length}
                              value={manualRangeEnd}
                              onChange={(e) => setManualRangeEnd(e.target.value)}
                              className="w-16 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 font-mono text-xs text-[#F1F5F9] focus:border-sky-400/60 focus:outline-none"
                            />
                          </label>
                          {manualRangeSelection && (
                            <span className="rounded border border-white/[0.08] bg-[#0B0F17]/70 px-2 py-0.5 font-mono text-[11px] text-sky-200">
                              #{manualRangeSelection.firstOrderNumber}–#{manualRangeSelection.lastOrderNumber} ·{' '}
                              {formatMMSS(manualRangeSelection.rangeStartSec)}–
                              {formatMMSS(manualRangeSelection.rangeEndSec)} (
                              {Math.round(manualRangeSelection.durationSec)} sn ·{' '}
                              {manualRangeSelection.sceneCount} sahne)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={
                              !manualRangeSelection ||
                              isRegeneratingRanges ||
                              isAuditingSync ||
                              isGeneratingPlan ||
                              segments.length === 0
                            }
                            onClick={() => void handleRegenerateManualRange()}
                            className="flex items-center gap-1.5 rounded-md bg-sky-400 px-3 py-1.5 text-[11px] font-semibold text-[#0B0F17] transition-colors hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isRegeneratingRanges ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>{regenRangesProgress || 'Yenileniyor...'}</span>
                              </>
                            ) : (
                              <>
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span>Seçili Aralığı AI ile Yenile</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowManualRangePanel(false)}
                            aria-label="Manuel aralık panelini kapat"
                            className="rounded p-1 text-[#94A3B8] hover:text-[#F1F5F9]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-[#94A3B8]">
                        Sadece seçili zaman aralığı Maks. {maxSceneSec} sn kuralı ve mevcut hibrit dağılımla yeniden üretilir; aralık dışındaki sağlam sahnelere ve Bölüm Başlıklarına hiç dokunulmaz.
                      </p>
                    </div>
                  )}

                  {/* Editorial Validation Summary Bar */}
                  <EditorialSummaryBar
                    report={planEditorialReport}
                    compact
                    hideZeroAiVideo={(studioFlow.sceneRatios?.ai_video ?? 0) <= 0}
                  />

                  {/* 2-Layer Sync & Drift Audit Summary Card */}
                  {renderSyncAuditCard()}

                  {planViewMode === 'cards' ? (
                    <>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                        <input
                          type="text"
                          value={planSearchQuery}
                          onChange={(e) => setPlanSearchQuery(e.target.value)}
                          placeholder="Sahne başlığı, görsel tipi, dönem, stok sorgusu veya prompt içinde ara..."
                          className="w-full rounded-md border border-white/[0.08] bg-[#0B0F17] py-1.5 pl-8 pr-7 text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                        />
                        {planSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setPlanSearchQuery('')}
                            aria-label="Aramayı temizle"
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="max-h-[460px] divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.07] bg-[#0B0F17]/60">
                        {filteredPlan.length === 0 ? (
                          <div className="p-8 text-center text-xs text-[#64748B]">
                            &ldquo;{planSearchQuery}&rdquo; ile eşleşen sahne bulunamadı.
                          </div>
                        ) : (
                          filteredPlan.map((item) => {
                            const durRounded = Math.max(1, Math.round(item.durationSec));
                            const copyKey = `prompt-${item.orderNumber}`;
                            const effectiveMediaType = resolveSceneMediaType({
                              mediaType: item.mediaType,
                            });
                            const typeMeta = SCENE_MEDIA_TYPE_META[effectiveMediaType];
                            const auditInfo = sceneAuditByOrder.get(item.orderNumber);

                            return (
                              <div
                                key={item.orderNumber}
                                className="space-y-2 px-4 py-3.5 transition-colors hover:bg-white/[0.02]"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2.5">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#D99B26]">
                                        #{item.orderNumber}
                                      </span>
                                      <h3 className="text-sm font-medium text-[#F1F5F9]">
                                        {item.title}
                                      </h3>
                                      <span
                                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${typeMeta.badgeClass}`}
                                      >
                                        <span className={`h-1.5 w-1.5 rounded-full ${typeMeta.dotClass}`} />
                                        {typeMeta.label}
                                      </span>
                                      {auditInfo && auditInfo.status !== 'ok' && (
                                        <span
                                          title={auditInfo.reason || 'Senkron uyarısı'}
                                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                            auditInfo.severity === 'error' || auditInfo.status === 'drifted'
                                              ? 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                                              : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                                          }`}
                                        >
                                          {auditInfo.issueCodes?.includes('giant_scene') &&
                                          auditInfo.issueCodes?.includes('clone_block')
                                            ? '❌ Dev Sahne · Klon'
                                            : auditInfo.issueCodes?.includes('giant_scene')
                                              ? '❌ Dev Sahne'
                                              : auditInfo.issueCodes?.includes('clone_block')
                                                ? '❌ Klon Blok'
                                                : auditInfo.status === 'drifted'
                                                  ? '❌ Kayma'
                                                  : '⚠️ Uyarı'}
                                        </span>
                                      )}
                                      {item.isFallbackSplit && (
                                        <span
                                          title={
                                            item.warningNote ||
                                            'Yedek bölme uygulandı — bu aralığı AI ile yenilemeniz önerilir.'
                                          }
                                          className="inline-flex items-center rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                                        >
                                          ⚠️ Yedek Bölme
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#64748B]">
                                      <button
                                        type="button"
                                        onClick={() => handleSeekTo(item.startSec)}
                                        title="Bu sahnenin başından dinle"
                                        className="flex items-center gap-1 text-[#94A3B8] transition-colors hover:text-[#D99B26]"
                                      >
                                        <Play className="h-2.5 w-2.5" />
                                        <span>
                                          {formatHHMMSS(item.startSec)} – {formatHHMMSS(item.endSec)}
                                        </span>
                                      </button>
                                      <span aria-hidden="true">·</span>
                                      <span>{durRounded} saniye</span>
                                      {item.era && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-sans text-[#94A3B8]">{item.era}</span>
                                        </>
                                      )}
                                      {isStaticSceneMediaType(effectiveMediaType) && item.cameraMotion && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-sans text-[#CBD5E1]">
                                            {CAMERA_MOTION_LABEL_MAP[item.cameraMotion]}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <select
                                      aria-label={`Sahne #${item.orderNumber} görsel tipi`}
                                      value={effectiveMediaType}
                                      onChange={(e) =>
                                        handleChangePlanSceneMediaType(
                                          item.orderNumber,
                                          e.target.value as SceneMediaType
                                        )
                                      }
                                      className="rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] text-[#E2E8F0] focus:border-[#D99B26]/60 focus:outline-none"
                                    >
                                      {ALL_SCENE_MEDIA_TYPES.map((mt) => (
                                        <option key={mt} value={mt}>
                                          {SCENE_MEDIA_TYPE_META[mt].label}
                                        </option>
                                      ))}
                                    </select>

                                    <button
                                      type="button"
                                      onClick={() => copyToClipboard(item.imagePrompt, copyKey)}
                                      title="Bu sahnenin görsel/video promptunu kopyala"
                                      className="flex shrink-0 items-center gap-1 rounded border border-white/[0.08] bg-[#131924] px-2 py-1 text-[11px] text-[#94A3B8] transition-colors hover:border-white/[0.18] hover:text-[#F1F5F9]"
                                    >
                                      {copiedType === copyKey ? (
                                        <>
                                          <Check className="h-3 w-3 text-emerald-400" />
                                          <span className="text-emerald-300">Kopyalandı</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" />
                                          <span>Prompt</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>

                                {/* Stock Queries Chips */}
                                {(effectiveMediaType === 'stock_video' ||
                                  effectiveMediaType === 'stock_image') &&
                                  item.stockQueries &&
                                  item.stockQueries.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[10px] font-medium text-[#64748B]">
                                        Stok sorguları:
                                      </span>
                                      {item.stockQueries.map((sq, sqIdx) => (
                                        <span
                                          key={`${item.orderNumber}_sq_${sqIdx}`}
                                          className="rounded border border-white/[0.08] bg-[#131924] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]"
                                        >
                                          {sq}
                                        </span>
                                      ))}
                                    </div>
                                  )}

                                {/* Motion Spec Preview */}
                                {effectiveMediaType === 'motion_graphic' && item.motionSpec && (
                                  <div className="rounded border border-violet-400/25 bg-violet-950/15 px-2.5 py-1.5 text-[11px] text-violet-200">
                                    <span className="font-semibold">
                                      Şablon:{' '}
                                      {MOTION_TEMPLATE_LABELS[item.motionSpec.template] ||
                                        item.motionSpec.template}
                                    </span>
                                    {typeof item.motionSpec.data?.title === 'string' && (
                                      <span className="ml-2 text-violet-100/80">
                                        — {item.motionSpec.data.title}
                                      </span>
                                    )}
                                    {typeof item.motionSpec.data?.excerpt === 'string' && (
                                      <p className="mt-0.5 line-clamp-2 text-[11px] text-violet-100/75">
                                        “{item.motionSpec.data.excerpt}”
                                      </p>
                                    )}
                                  </div>
                                )}

                                {item.transcriptSnippet && (
                                  <p
                                    className="line-clamp-1 rounded border border-white/[0.06] bg-[#131924]/70 px-2.5 py-1 text-[11px] italic text-[#CBD5E1]"
                                    title={
                                      typeof item.startSegIdx === 'number'
                                        ? `SEG #${item.startSegIdx}${typeof item.endSegIdx === 'number' ? `–#${item.endSegIdx}` : ''}: ${item.transcriptSnippet}`
                                        : item.transcriptSnippet
                                    }
                                  >
                                    <span className="not-italic">🎙️</span> &ldquo;{item.transcriptSnippet}&rdquo;
                                  </p>
                                )}

                                {item.imagePrompt && (
                                  <p className="text-xs leading-relaxed text-[#CBD5E1]">
                                    {item.imagePrompt}
                                  </p>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  ) : (
                    <textarea
                      readOnly
                      value={unifiedPlanTxt}
                      rows={18}
                      className="w-full rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4 font-mono text-xs leading-relaxed text-[#CBD5E1] focus:border-[#D99B26]/50 focus:outline-none"
                    />
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 3: SELECTIVE DIALOGUE & SCRIPTURE SUBTITLES (.SRT) + VISUAL STYLE */}
          {activeRightTab === 'selective' && (
            <div className="space-y-4">
              {/* Sub-mode & Export Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="inline-flex rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectiveViewMode('edit')}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      selectiveViewMode === 'edit'
                        ? 'bg-[#1A2230] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    Satırları Düzenle
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectiveViewMode('srt')}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      selectiveViewMode === 'srt'
                        ? 'bg-[#1A2230] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    .SRT Önizleme
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectiveViewMode('style')}
                    className={`flex items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors ${
                      selectiveViewMode === 'style'
                        ? 'bg-[#1A2230] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Palette className="h-3 w-3 text-[#D99B26]" />
                    <span>Stil &amp; Görünüm</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAddManualSelectiveEntry}
                    className="flex items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                  >
                    <Plus className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Satır Ekle</span>
                  </button>

                  {selectiveEntries.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(selectiveSrtText, 'selective-srt')}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-[#F1F5F9]"
                      >
                        {copiedType === 'selective-srt' ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Kopyalandı</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-[#94A3B8]" />
                            <span>Kopyala</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadSelectiveSrt}
                        className="flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#D99B26] px-3 py-1.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Seçme .SRT İndir</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {selectiveViewMode === 'style' ? (
                <SubtitleStyleEditor
                  style={subtitleStyle}
                  onChange={onChangeSubtitleStyle}
                  sampleSource={selectiveEntries[0]?.source || 'Kral'}
                  sampleText={
                    selectiveEntries[0]?.text ||
                    '"Bu topraklarda hakikat, kılıçtan daha uzun yaşar."'
                  }
                />
              ) : selectiveEntries.length === 0 ? (
                <div className="flex min-h-[380px] flex-col items-center justify-center text-center">
                  <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-md border border-white/[0.08] bg-[#0B0F17] text-[#64748B]">
                    {isExtractingSelective ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[#D99B26]" />
                    ) : (
                      <MessageSquareQuote className="h-5 w-5" />
                    )}
                  </div>
                  <h2 className="text-sm font-medium text-[#E2E8F0]">
                    {isExtractingSelective
                      ? selectiveProgress?.message || `${activeLlmUi.primaryEngineName} diyalog ve ayetleri arıyor...`
                      : 'Seçme diyalog ve ayet satırları burada görünecek'}
                  </h2>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B]">
                    {isExtractingSelective
                      ? 'Uzun transkriptler 6 dakikalık bloklarda satır satır taranır; bulunan diyalog ve ayetler anlık olarak buraya eklenir.'
                      : `Soldaki "3. Seçme Altyazı" bölümünden 0-AI Hızlı Ayıkla veya ${activeLlmUi.primaryEngineName} ile otomatik ayıklama başlatabilir ya da "+ Satır Ekle" ile elle ekleyebilirsiniz.`}
                  </p>
                </div>
              ) : selectiveViewMode === 'srt' ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                    <span>
                      Kaynak etiketi:{' '}
                      <strong className="text-[#E2E8F0]">
                        {subtitleStyle.includeSourcePrefix ? 'Açık (Kaynak: Metin)' : 'Kapalı (Sadece Metin)'}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeSubtitleStyle({
                          ...subtitleStyle,
                          includeSourcePrefix: !subtitleStyle.includeSourcePrefix,
                        })
                      }
                      className="text-[#D99B26] underline underline-offset-4 hover:text-[#E5AA38]"
                    >
                      {subtitleStyle.includeSourcePrefix ? 'Kaynak Etiketini Gizle' : 'Kaynak Etiketini Göster'}
                    </button>
                  </div>
                  <textarea
                    readOnly
                    value={selectiveSrtText}
                    rows={18}
                    className="w-full rounded-md border border-white/[0.07] bg-[#0B0F17]/70 p-4 font-mono text-xs leading-relaxed text-[#CBD5E1] focus:border-[#D99B26]/50 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Inline Quick Source Prefix & Style Hint Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.07] bg-[#0B0F17]/60 px-3 py-2 text-[11px] text-[#94A3B8]">
                    <span>
                      Her satırın kaynağını, zamanını ve metnini doğrudan düzeltebilirsiniz.
                    </span>
                    <div className="flex items-center gap-3">
                      <label className="flex cursor-pointer items-center gap-1.5 text-[#CBD5E1]">
                        <input
                          type="checkbox"
                          checked={subtitleStyle.includeSourcePrefix}
                          onChange={(e) =>
                            onChangeSubtitleStyle({
                              ...subtitleStyle,
                              includeSourcePrefix: e.target.checked,
                            })
                          }
                          className="accent-[#D99B26]"
                        />
                        <span>Kaynak öneki göster</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setSelectiveViewMode('style')}
                        className="text-[#D99B26] underline underline-offset-4 hover:text-[#E5AA38]"
                      >
                        Font &amp; Stil Ayarla
                      </button>
                    </div>
                  </div>

                  {/* Editable Rows List */}
                  <div className="max-h-[460px] divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.07] bg-[#0B0F17]/60">
                    {selectiveEntries.map((entry, idx) => {
                      const startVal =
                        selectiveTimeDrafts[entry.id]?.start ?? formatMMSS(entry.startSec);
                      const endVal =
                        selectiveTimeDrafts[entry.id]?.end ?? formatMMSS(entry.endSec);
                      const isPlayingHere =
                        currentPlaySec >= entry.startSec && currentPlaySec <= entry.endSec;

                      return (
                        <div
                          key={entry.id}
                          className={`space-y-2.5 p-3.5 transition-colors ${
                            isPlayingHere ? 'bg-[#D99B26]/[0.07]' : 'hover:bg-white/[0.015]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold tabular-nums text-[#D99B26]">
                                #{idx + 1}
                              </span>

                              {audioObjectUrl && (
                                <button
                                  type="button"
                                  onClick={() => handleSeekTo(entry.startSec)}
                                  title="Bu saniyeden dinle"
                                  className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.1] bg-[#131924] text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#D99B26]"
                                >
                                  <Play className="h-3 w-3 fill-current" />
                                </button>
                              )}

                              <div className="flex items-center gap-1 font-mono text-[11px]">
                                <input
                                  type="text"
                                  aria-label="Başlangıç zamanı"
                                  value={startVal}
                                  onChange={(e) =>
                                    setSelectiveTimeDrafts((prev) => ({
                                      ...prev,
                                      [entry.id]: { ...prev[entry.id], start: e.target.value },
                                    }))
                                  }
                                  onBlur={() => handleCommitSelectiveTime(entry.id, 'start')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') e.currentTarget.blur();
                                  }}
                                  className="w-16 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                                />
                                <span className="text-[#64748B]">–</span>
                                <input
                                  type="text"
                                  aria-label="Bitiş zamanı"
                                  value={endVal}
                                  onChange={(e) =>
                                    setSelectiveTimeDrafts((prev) => ({
                                      ...prev,
                                      [entry.id]: { ...prev[entry.id], end: e.target.value },
                                    }))
                                  }
                                  onBlur={() => handleCommitSelectiveTime(entry.id, 'end')}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') e.currentTarget.blur();
                                  }}
                                  className="w-16 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-0.5 text-center tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                                />
                              </div>

                              <select
                                aria-label="Altyazı türü"
                                value={entry.kind}
                                onChange={(e) =>
                                  handleUpdateSelectiveEntry(entry.id, {
                                    kind: e.target.value as DialogueSubtitleKind,
                                  })
                                }
                                className="rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] focus:border-[#D99B26]/60 focus:outline-none"
                              >
                                <option value="diyalog">Diyalog</option>
                                <option value="ayet">Ayet</option>
                                <option value="alinti">Alıntı</option>
                              </select>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleDeleteSelectiveEntry(entry.id)}
                              title="Bu altyazı satırını sil"
                              className="rounded p-1 text-[#64748B] transition-colors hover:bg-rose-500/10 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                            <div className="sm:col-span-4">
                              <input
                                type="text"
                                value={entry.source}
                                onChange={(e) =>
                                  handleUpdateSelectiveEntry(entry.id, { source: e.target.value })
                                }
                                placeholder="Kaynak / Ayet (örn. Kral, Bakara: 15, Matta 5:9 — boş=sadece metin)"
                                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#FDE68A] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                            </div>
                            <div className="sm:col-span-8">
                              <textarea
                                rows={2}
                                value={entry.text}
                                onChange={(e) =>
                                  handleUpdateSelectiveEntry(entry.id, { text: e.target.value })
                                }
                                placeholder="Altyazı metni..."
                                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs leading-relaxed text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: DOCUMENTARY CHAPTER TITLES (LOWER-LEFT BOX + <1s FADE) */}
          {activeRightTab === 'chapters' && (
            <div className="space-y-4">
              {/* Sub-mode Switcher + Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="inline-flex rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
                  <button
                    type="button"
                    onClick={() => setChapterViewMode('edit')}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      chapterViewMode === 'edit'
                        ? 'bg-[#1A2230] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    Başlıkları Düzenle ({chapterEntries.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setChapterViewMode('style')}
                    className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${
                      chapterViewMode === 'style'
                        ? 'bg-[#1A2230] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <Palette className="h-3 w-3 text-[#D99B26]" />
                    <span>Stil &amp; Geçiş</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <label
                    htmlFor="chapter-bar-silence-threshold"
                    title="Anlık bölüm sessizlik eşiği (1.00–4.00 sn)"
                    className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#94A3B8]"
                  >
                    <span>Eşik:</span>
                    <input
                      id="chapter-bar-silence-threshold"
                      type="number"
                      min={1.0}
                      max={4.0}
                      step={0.05}
                      aria-label="Hizalama sessizlik eşiği (saniye)"
                      value={chapterSilenceThresholdSec}
                      onChange={(e) => handleChapterSilenceThresholdInput(e.target.value)}
                      onBlur={handleChapterSilenceThresholdBlur}
                      className="w-12 bg-transparent text-right font-mono text-[11px] tabular-nums text-[#F1F5F9] focus:outline-none"
                    />
                    <span className="font-mono text-[10px] text-[#64748B]">sn</span>
                  </label>
                  {chapterEntries.length > 0 && segments.length > 0 && (
                    <button
                      type="button"
                      disabled={isAuditingSync || busy}
                      onClick={() => void handleRunSyncAudit('offline')}
                      title={`Bölüm başlıklarının ${silenceThresholdLabel} sn sessizlik çapasına kilitli olup olmadığını 0-AI ile anında denetle`}
                      className="flex items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/12 px-2.5 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/22 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isAuditingSync ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                          <span>Kontrol Ediliyor...</span>
                        </>
                      ) : (
                        <span>🔍 Kayma &amp; Senkron Kontrolü Yap</span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleAddIntroChapterEntry}
                    title="00:00 başlangıçlı giriş bölümünü en başa ekle ve bölüm numaralarını güncelle"
                    className="flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-400/55 hover:bg-emerald-500/18"
                  >
                    <Plus className="h-3.5 w-3.5 text-emerald-300" />
                    <span>Giriş Ekle (00:00)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddManualChapterEntry}
                    className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                  >
                    <Plus className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Bölüm Ekle</span>
                  </button>
                  {chapterEntries.length > 1 && (
                    <button
                      type="button"
                      onClick={handleSortChaptersByTime}
                      title="Tüm bölüm başlıklarını başlangıç zamanına göre artan sıraya diz ve BÖLÜM N numaralarını güncelle"
                      className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                    >
                      <span>↕️ Zamana Göre Sırala</span>
                    </button>
                  )}
                  {chapterEntries.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleDownloadChaptersAss}
                        title="Render için hazır .ASS dosyasını indir (01 Ses & Görseller'den de geri yüklenebilir)"
                        className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                      >
                        <Download className="h-3.5 w-3.5 text-[#D99B26]" />
                        <span>.ASS İndir</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadChaptersTxt}
                        title="Düzenlenebilir yedek .TXT olarak indir (01 Ses & Görseller'den tekrar yüklenebilir)"
                        className="flex items-center gap-1.5 rounded-md bg-[#D99B26] px-3 py-1.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Başlıkları İndir (.TXT)</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {chapterViewMode === 'style' ? (
                <ChapterTitleStyleEditor
                  style={chapterTitleStyle}
                  onChange={onChangeChapterTitleStyle}
                  onApplyDurationToAll={
                    chapterEntries.length > 0
                      ? (sec) =>
                          setChapterEntries((prev) =>
                            prev.map((item) => ({ ...item, durationSec: sec }))
                          )
                      : undefined
                  }
                  sampleEyebrow={chapterEntries[0]?.eyebrow || 'BÖLÜM 1'}
                  sampleTitle={chapterEntries[0]?.title || 'İslam Öncesi Hicaz'}
                />
              ) : chapterEntries.length === 0 ? (
                <div className="flex min-h-[380px] flex-col items-center justify-center text-center">
                  <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-md border border-white/[0.08] bg-[#0B0F17] text-[#64748B]">
                    <Bookmark className="h-5 w-5" />
                  </div>
                  <h2 className="text-sm font-medium text-[#E2E8F0]">
                    Bölüm başlıkları burada görünecek
                  </h2>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B]">
                    Sol taraftan <span className="text-[#CBD5E1]">4. Bölüm Başlıkları</span>{' '}
                    bölümündeki düğmeye basın. 0-AI sessizlik motoru veya{' '}
                    <span className="text-[#CBD5E1]">{activeLlmUi.primaryEngineName}</span> belgeseldeki ana konu geçişlerini tespit edip sol alt köşede
                    yumuşakça belirip kaybolan başlıklar oluşturur; isterseniz{' '}
                    <span className="text-[#CBD5E1]">+ Bölüm Ekle</span> ile elle de ekleyebilirsiniz.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {renderSyncAuditCard()}
                  <p className="text-[11px] text-[#64748B]">
                    Başlangıç zamanını, ekranda kalma süresini (varsayılan {chapterTitleStyle.defaultDurationSec} sn), üst
                    etiketi ve ana başlığı elle düzenleyebilirsiniz. Giriş {(chFadeInMs / 1000).toFixed(2)} sn · Çıkış{' '}
                    {(chFadeOutMs / 1000).toFixed(2)} sn.
                  </p>
                  <div className="max-h-[540px] space-y-2.5 overflow-y-auto pr-1">
                    {chapterEntries.map((entry, idx) => {
                      const timeVal =
                        chapterTimeDrafts[entry.id] !== undefined
                          ? chapterTimeDrafts[entry.id]
                          : formatHHMMSS(entry.startSec);
                      const isDragging = draggedChapterId === entry.id;
                      const isDragOver =
                        dragOverChapterId === entry.id && draggedChapterId !== entry.id;
                      const nextChapter = chapterEntries[idx + 1];
                      const prevChapter = idx > 0 ? chapterEntries[idx - 1] : undefined;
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
                          className={`space-y-2 rounded-md border p-3 transition-colors ${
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

                              {audioObjectUrl && (
                                <button
                                  type="button"
                                  onClick={() => handleSeekTo(entry.startSec)}
                                  title="Bu bölüm geçişini sesten dinle"
                                  className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-[#131924] text-[#94A3B8] hover:border-[#D99B26]/50 hover:text-[#D99B26]"
                                >
                                  <Play className="h-3 w-3 fill-current" />
                                </button>
                              )}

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
                                      handleUpdateChapterEntry(entry.id, {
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
                                    title="Bu bölümün başlangıç zamanı sırasıyla uyuşmuyor; videoda ASS zamana göre sıralanır."
                                    className="rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-200"
                                  >
                                    ⚠️ Zaman sırası dışı ({formatHHMMSS(entry.startSec)})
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
                                        setChapterEntries((prev) =>
                                          sortChaptersByStartSec(
                                            prev.map((item) =>
                                              item.id === entry.id ? { ...item, startSec: 0 } : item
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
                                disabled={idx === chapterEntries.length - 1}
                                onClick={() => handleMoveChapter(idx, idx + 1)}
                                title="Aşağı taşı"
                                aria-label="Bölümü aşağı taşı"
                                className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-30"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteChapterEntry(entry.id)}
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
                                  handleUpdateChapterEntry(entry.id, { eyebrow: e.target.value })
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
                                  handleUpdateChapterEntry(entry.id, { title: e.target.value })
                                }
                                onBlur={(e) => {
                                  const card = e.currentTarget.closest(
                                    '[data-chapter-card]'
                                  ) as HTMLElement | null;
                                  if (card) card.draggable = true;
                                }}
                                placeholder="Bölüm başlığı (örn. İslam Öncesi Hicaz)"
                                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Bottom 1-Click Direct Handoff to 02 Stüdyo */}
          {(segments.length > 0 ||
            scenePlan.length > 0 ||
            selectiveEntries.length > 0 ||
            chapterEntries.length > 0) && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4 text-xs text-[#64748B]">
              <span>
                {scenePlan.length > 0
                  ? [
                      `${scenePlan.length} sahne planı`,
                      audioFile ? audioFile.name : null,
                      segments.length > 0 ? `${segments.length} SRT satırı` : null,
                      chapterEntries.length > 0 ? `${chapterEntries.length} bölüm başlığı` : null,
                      selectiveEntries.length > 0 ? `${selectiveEntries.length} seçme altyazı` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') + ' doğrudan 02 Stüdyo ekranına (Otopilot’a hazır) aktarılır.'
                  : 'Bu transkripti doğrudan Kurgu Adım 1’e aktarabilirsiniz.'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {scenePlan.length > 0 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onTransferHybridPlanToTimeline(
                        scenePlan,
                        segments,
                        `${baseName}.srt`,
                        audioFile,
                        audioDuration,
                        selectiveEntries.length > 0 ? selectiveEntries : undefined,
                        chapterEntries.length > 0 ? chapterEntries : undefined
                      )
                    }
                    className="flex items-center gap-2 whitespace-nowrap rounded-md bg-[#D99B26] px-4 py-2 text-xs font-bold text-[#0B0F17] shadow-md shadow-[#D99B26]/20 transition-colors hover:bg-[#E5AA38] disabled:opacity-50"
                  >
                    <span>🚀 Planı Aktar &amp; Stüdyoya Geç →</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onUseTranscriptInEditor(
                        segments,
                        `${baseName}.srt`,
                        audioFile,
                        audioDuration,
                        undefined,
                        undefined,
                        selectiveEntries.length > 0 ? selectiveEntries : undefined,
                        chapterEntries.length > 0 ? chapterEntries : undefined
                      )
                    }
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D99B26]/40 bg-[#D99B26]/10 px-3.5 py-1.5 font-medium text-[#F1F5F9] transition-colors hover:bg-[#D99B26]/20 disabled:opacity-50"
                  >
                    <span>
                      {chapterEntries.length > 0 && selectiveEntries.length > 0
                        ? "Tümünü Adım 1'e Aktar"
                        : chapterEntries.length > 0
                          ? "Bölüm Başlıklarıyla Adım 1'e Aktar"
                          : selectiveEntries.length > 0
                            ? "Seçme Altyazıyı Adım 1'e Aktar"
                            : "Transkripti Adım 1'e Aktar"}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-[#D99B26]" />
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
