import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  ChapterTitleEntry,
  EditorSettings,
  EraAnchorSheet,
  QaAutoFixSafeResponse,
  QaCleanMediaCandidate,
  QaSceneMediaSnapshot,
  QualityAuditCategory,
  QualityAuditIssue,
  QualityAuditProgress,
  QualityAuditReport,
  QualityAuditScope,
  RenderedOutputMp4Audit,
  TimelineScene,
} from '../types/editor';
import {
  alignQaChapterCutApi,
  applyQaCleanMediaApi,
  auditRenderedOutputMp4Api,
  autoFixSafeQaApi,
  cancelQualityAudit,
  clearQualityAuditReport,
  fetchQualityAuditState,
  fixQaSceneHtmlApi,
  revertQaBatchFixApi,
  revertQaSceneFixApi,
  startQualityAudit,
  suggestQaCleanMediaApi,
  toggleQualityAuditIssueDismissed,
} from '../services/editorApi';
import {
  copyTextToClipboard,
  formatQualityAuditReportForClipboard,
  getQualityAuditStatusSummary,
} from '../utils/qualityAuditFormat';

interface QualityAuditModalProps {
  open: boolean;
  projectSlug: string;
  scenes: TimelineScene[];
  editorSettings: EditorSettings;
  onClose: () => void;
  onJumpToScene: (sceneIndex: number, orderNumber?: number) => void;
  onReportChange?: (report: QualityAuditReport | null) => void;
  onSceneUpdated?: (sceneIndex: number, updatedScene: Record<string, unknown>) => void;
  onChapterCutAligned?: (payload: {
    sceneIndex: number;
    appliedSec: number;
    chapterTitles?: ChapterTitleEntry[];
    updatedScenes?: Array<Record<string, unknown>>;
  }) => void;
}

interface IssueFixRecord {
  revertType: 'html' | 'media';
  summaryTr: string;
  needsRerender?: boolean;
  previousHtml?: string;
  previousCustomHtmlPath?: string | null;
  previousInlineHtml?: string | null;
  previousRenderedPath?: string | null;
  previousMedia?: QaSceneMediaSnapshot;
}

interface IssueMediaSuggestState {
  loading: boolean;
  candidates: QaCleanMediaCandidate[];
  excludedUsedCount: number;
  searchSuggestionTr: string;
  emptyReasonTr?: string;
  error?: string;
}

function isCustomHtmlScene(scene?: TimelineScene): boolean {
  if (!scene) return false;
  if (scene.motionSpec?.template === 'custom_html') return true;
  if (scene.motionSpec?.customHtmlPath || scene.motionSpec?.inlineHtml) return true;
  if (scene.mediaType === 'motion_graphic' && Boolean(scene.motionSpec?.customHtmlPath)) return true;
  return false;
}

function isChapterCutMidWordIssue(issue: QualityAuditIssue): boolean {
  if (issue.issueCode === 'chapter_cut_mid_word') return true;
  const hay = `${issue.visualObservation || ''} ${issue.evidence || ''}`;
  return /bölüm\s+(başı\s+)?kesimi|konuşma\s+ortasında/i.test(hay);
}

function getChapterCutSuggestedSec(issue: QualityAuditIssue): number | null {
  if (typeof issue.suggestedSec === 'number' && Number.isFinite(issue.suggestedSec) && issue.suggestedSec >= 0) {
    return issue.suggestedSec;
  }
  const sources = [issue.evidence || '', issue.fixHint || ''];
  for (const text of sources) {
    const m = text.match(/sessizlik\s+saniyesi:\s*([0-9]+(?:\.[0-9]+)?)s/i);
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

const CATEGORY_META: Record<
  QualityAuditCategory,
  { label: string; badgeClass: string }
> = {
  anachronism: {
    label: 'Anakronizm',
    badgeClass: 'border-rose-400/40 bg-rose-500/15 text-rose-200',
  },
  iconography: {
    label: 'İkonografi',
    badgeClass: 'border-fuchsia-400/40 bg-fuchsia-500/15 text-fuchsia-200',
  },
  turkish_text: {
    label: 'Türkçe/Metin',
    badgeClass: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  },
  visual_defect: {
    label: 'Görsel Kusur',
    badgeClass: 'border-orange-400/40 bg-orange-500/15 text-orange-200',
  },
  weak_match: {
    label: 'Zayıf Eşleşme',
    badgeClass: 'border-sky-400/40 bg-sky-500/15 text-sky-200',
  },
  low_relevance: {
    label: 'Düşük Alaka',
    badgeClass: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
  },
  stale_animation: {
    label: 'Bayat Animasyon',
    badgeClass: 'border-violet-400/40 bg-violet-500/15 text-violet-200',
  },
  missing_media: {
    label: 'Eksik Medya',
    badgeClass: 'border-red-500/45 bg-red-500/20 text-red-200',
  },
  duplicate_media: {
    label: 'Duble Medya',
    badgeClass: 'border-rose-500/45 bg-rose-500/20 text-rose-200',
  },
};

const SAFE_AUTOFIX_CATEGORIES = new Set<QualityAuditCategory>([
  'turkish_text',
  'iconography',
  'visual_defect',
  'low_relevance',
  'anachronism',
  'weak_match',
  'stale_animation',
]);

function formatEtaLabel(etaSec: number | null | undefined): string {
  if (typeof etaSec !== 'number' || !Number.isFinite(etaSec) || etaSec <= 0) return '';
  if (etaSec < 60) return `~${Math.round(etaSec)} sn`;
  const mins = Math.floor(etaSec / 60);
  const secs = Math.round(etaSec % 60);
  return secs > 0 ? `~${mins} dk ${secs} sn` : `~${mins} dk`;
}

export const QualityAuditModal: React.FC<QualityAuditModalProps> = ({
  open,
  projectSlug,
  scenes,
  editorSettings,
  onClose,
  onJumpToScene,
  onReportChange,
  onSceneUpdated,
  onChapterCutAligned,
}) => {
  const [report, setReport] = useState<QualityAuditReport | null>(null);
  const [eraAnchor, setEraAnchor] = useState<EraAnchorSheet | null>(null);
  const [progress, setProgress] = useState<QualityAuditProgress | null>(null);
  const [isLoadingState, setIsLoadingState] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scope, setScope] = useState<QualityAuditScope>('all');
  const [forceRefreshAnchor, setForceRefreshAnchor] = useState(false);
  const [anchorExpanded, setAnchorExpanded] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const [togglingIssueIds, setTogglingIssueIds] = useState<Record<string, boolean>>({});
  const [copiedReport, setCopiedReport] = useState(false);
  const [isClearingReport, setIsClearingReport] = useState(false);
  const [fixingIssueIds, setFixingIssueIds] = useState<Record<string, boolean>>({});
  const [revertingIssueIds, setRevertingIssueIds] = useState<Record<string, boolean>>({});
  const [aligningChapterIssueIds, setAligningChapterIssueIds] = useState<Record<string, boolean>>({});
  const [alignedChapterNotices, setAlignedChapterNotices] = useState<Record<string, string>>({});
  const [applyingMediaKey, setApplyingMediaKey] = useState<string | null>(null);
  const [issueFixRecords, setIssueFixRecords] = useState<Record<string, IssueFixRecord>>({});
  const [issueMediaSuggestions, setIssueMediaSuggestions] = useState<
    Record<string, IssueMediaSuggestState>
  >({});
  const [issueInlineErrors, setIssueInlineErrors] = useState<Record<string, string>>({});
  const [isAutoFixingSafe, setIsAutoFixingSafe] = useState(false);
  const [isRevertingBatch, setIsRevertingBatch] = useState(false);
  const [autoFixResult, setAutoFixResult] = useState<QaAutoFixSafeResponse | null>(null);
  const [batchRevertedMsg, setBatchRevertedMsg] = useState<string | null>(null);
  const [isCheckingMp4, setIsCheckingMp4] = useState(false);
  const [manualMp4Audit, setManualMp4Audit] = useState<RenderedOutputMp4Audit | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const refreshState = useCallback(async () => {
    const slug = projectSlug.trim();
    if (!slug) return;
    try {
      const state = await fetchQualityAuditState(slug);
      setReport(state.report);
      setEraAnchor(state.eraAnchor || state.report?.eraAnchor || null);
      setProgress(state.progress);
      onReportChange?.(state.report);
      if (!state.progress.running) {
        stopPolling();
        setIsCancelling(false);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Denetim durumu okunamadı.');
    }
  }, [projectSlug, onReportChange, stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollTimerRef.current = window.setInterval(() => {
      void refreshState();
    }, 1500);
  }, [refreshState, stopPolling]);

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    setActionError(null);
    if (!projectSlug.trim()) return;

    let active = true;
    setIsLoadingState(true);
    void fetchQualityAuditState(projectSlug.trim())
      .then((state) => {
        if (!active) return;
        setReport(state.report);
        setEraAnchor(state.eraAnchor || state.report?.eraAnchor || null);
        setProgress(state.progress);
        onReportChange?.(state.report);
        if (state.progress.running) {
          startPolling();
        }
      })
      .catch((err) => {
        if (!active) return;
        setActionError(err instanceof Error ? err.message : 'QA durumu alınamadı.');
      })
      .finally(() => {
        if (active) setIsLoadingState(false);
      });

    return () => {
      active = false;
      stopPolling();
    };
  }, [open, projectSlug, onReportChange, startPolling, stopPolling]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const isRunning = Boolean(progress?.running);

  const handleStart = async (localOnly: boolean) => {
    const slug = projectSlug.trim();
    if (!slug) {
      setActionError('Önce projeyi kaydedin (proje klasörü gerekli).');
      return;
    }
    setActionError(null);
    setIsStarting(true);
    try {
      const res = await startQualityAudit(slug, editorSettings, {
        scope,
        forceRefreshAnchor: localOnly ? false : forceRefreshAnchor,
        localOnly,
      });
      setProgress(res.progress);
      if (res.report !== undefined) {
        setReport(res.report);
        onReportChange?.(res.report);
      }
      if (res.eraAnchor) {
        setEraAnchor(res.eraAnchor);
      }
      if (res.progress?.running) {
        startPolling();
      } else {
        await refreshState();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Denetim başlatılamadı.');
    } finally {
      setIsStarting(false);
    }
  };

  const handleCancel = async () => {
    const slug = projectSlug.trim();
    if (!slug) return;
    setIsCancelling(true);
    try {
      const res = await cancelQualityAudit(slug);
      setProgress(res.progress);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'İptal komutu gönderilemedi.');
      setIsCancelling(false);
    }
  };

  const handleToggleDismissed = async (issue: QualityAuditIssue) => {
    const slug = projectSlug.trim();
    if (!slug) return;
    const nextDismissed = !issue.dismissed;
    setTogglingIssueIds((prev) => ({ ...prev, [issue.id]: true }));
    try {
      const res = await toggleQualityAuditIssueDismissed(slug, issue.id, nextDismissed);
      setReport(res.report);
      onReportChange?.(res.report);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Bulgu durumu güncellenemedi.');
    } finally {
      setTogglingIssueIds((prev) => {
        const copy = { ...prev };
        delete copy[issue.id];
        return copy;
      });
    }
  };

  const handleFixCustomHtml = async (issue: QualityAuditIssue) => {
    const slug = projectSlug.trim();
    if (!slug) return;
    setIssueInlineErrors((prev) => {
      const next = { ...prev };
      delete next[issue.id];
      return next;
    });
    setFixingIssueIds((prev) => ({ ...prev, [issue.id]: true }));
    try {
      const res = await fixQaSceneHtmlApi(
        {
          projectSlug: slug,
          sceneIndex: issue.sceneIndex,
          issue: {
            id: issue.id,
            category: issue.category,
            severity: issue.severity,
            visualObservation: issue.visualObservation,
            evidence: issue.evidence,
            fixHint: issue.fixHint,
          },
        },
        editorSettings
      );
      setIssueFixRecords((prev) => ({
        ...prev,
        [issue.id]: {
          revertType: 'html',
          summaryTr: `HTML yamalandı${res.modelUsed ? ` (${res.modelUsed})` : ''}${res.needsRerender ? ' · Animasyon yeniden render edilecek' : ''}.`,
          needsRerender: res.needsRerender,
          previousHtml: res.previousHtml,
          previousCustomHtmlPath: res.previousCustomHtmlPath,
          previousInlineHtml: res.previousInlineHtml,
          previousRenderedPath: res.previousRenderedPath,
        },
      }));
      onSceneUpdated?.(issue.sceneIndex, res.updatedScene);
    } catch (err) {
      setIssueInlineErrors((prev) => ({
        ...prev,
        [issue.id]: err instanceof Error ? err.message : 'HTML düzeltilemedi.',
      }));
    } finally {
      setFixingIssueIds((prev) => {
        const copy = { ...prev };
        delete copy[issue.id];
        return copy;
      });
    }
  };

  const handleSuggestCleanMedia = async (issue: QualityAuditIssue) => {
    const slug = projectSlug.trim();
    if (!slug) return;
    setIssueInlineErrors((prev) => {
      const next = { ...prev };
      delete next[issue.id];
      return next;
    });
    setIssueMediaSuggestions((prev) => ({
      ...prev,
      [issue.id]: {
        loading: true,
        candidates: prev[issue.id]?.candidates || [],
        excludedUsedCount: prev[issue.id]?.excludedUsedCount || 0,
        searchSuggestionTr: prev[issue.id]?.searchSuggestionTr || '',
      },
    }));
    try {
      const res = await suggestQaCleanMediaApi({
        projectSlug: slug,
        sceneIndex: issue.sceneIndex,
        issue: {
          id: issue.id,
          category: issue.category,
          severity: issue.severity,
          visualObservation: issue.visualObservation,
          evidence: issue.evidence,
          fixHint: issue.fixHint,
        },
      });
      setIssueMediaSuggestions((prev) => ({
        ...prev,
        [issue.id]: {
          loading: false,
          candidates: res.candidates,
          excludedUsedCount: res.excludedUsedCount,
          searchSuggestionTr: res.searchSuggestionTr,
          emptyReasonTr: res.emptyReasonTr,
        },
      }));
    } catch (err) {
      setIssueMediaSuggestions((prev) => ({
        ...prev,
        [issue.id]: {
          loading: false,
          candidates: [],
          excludedUsedCount: 0,
          searchSuggestionTr: '',
          error: err instanceof Error ? err.message : 'Temiz adaylar yüklenemedi.',
        },
      }));
    }
  };

  const handleApplyCleanMedia = async (
    issue: QualityAuditIssue,
    candidate: QaCleanMediaCandidate
  ) => {
    const slug = projectSlug.trim();
    if (!slug) return;
    const key = `${issue.id}:${candidate.id}`;
    setApplyingMediaKey(key);
    setIssueInlineErrors((prev) => {
      const next = { ...prev };
      delete next[issue.id];
      return next;
    });
    try {
      const res = await applyQaCleanMediaApi({
        projectSlug: slug,
        sceneIndex: issue.sceneIndex,
        candidateId: candidate.id,
      });
      setIssueFixRecords((prev) => ({
        ...prev,
        [issue.id]: {
          revertType: 'media',
          summaryTr: `Temiz görsel atandı: ${res.appliedMedia.titleTr}`,
          previousMedia: res.previousMedia,
        },
      }));
      setIssueMediaSuggestions((prev) => {
        const next = { ...prev };
        delete next[issue.id];
        return next;
      });
      onSceneUpdated?.(issue.sceneIndex, res.updatedScene);
    } catch (err) {
      setIssueInlineErrors((prev) => ({
        ...prev,
        [issue.id]: err instanceof Error ? err.message : 'Görsel sahneye atanamadı.',
      }));
    } finally {
      setApplyingMediaKey(null);
    }
  };

  const handleRevertIssueFix = async (issue: QualityAuditIssue) => {
    const slug = projectSlug.trim();
    const record = issueFixRecords[issue.id];
    if (!slug || !record) return;
    setRevertingIssueIds((prev) => ({ ...prev, [issue.id]: true }));
    setIssueInlineErrors((prev) => {
      const next = { ...prev };
      delete next[issue.id];
      return next;
    });
    try {
      const res = await revertQaSceneFixApi({
        projectSlug: slug,
        sceneIndex: issue.sceneIndex,
        revertType: record.revertType,
        previousHtml: record.previousHtml,
        previousCustomHtmlPath: record.previousCustomHtmlPath,
        previousInlineHtml: record.previousInlineHtml,
        previousRenderedPath: record.previousRenderedPath,
        previousMedia: record.previousMedia,
      });
      setIssueFixRecords((prev) => {
        const next = { ...prev };
        delete next[issue.id];
        return next;
      });
      onSceneUpdated?.(issue.sceneIndex, res.updatedScene);
    } catch (err) {
      setIssueInlineErrors((prev) => ({
        ...prev,
        [issue.id]: err instanceof Error ? err.message : 'Geri alma başarısız oldu.',
      }));
    } finally {
      setRevertingIssueIds((prev) => {
        const next = { ...prev };
        delete next[issue.id];
        return next;
      });
    }
  };

  const sortedIssues = useMemo(() => {
    const all = report?.issues || [];
    const filtered = showDismissed ? all : all.filter((item) => !item.dismissed);
    return [...filtered].sort((a, b) => {
      if (Boolean(a.dismissed) !== Boolean(b.dismissed)) {
        return a.dismissed ? 1 : -1;
      }
      const rank = (s: string) => (s === 'critical' ? 0 : s === 'high' ? 1 : 2);
      const sevDiff = rank(a.severity) - rank(b.severity);
      if (sevDiff !== 0) return sevDiff;
      return a.sceneIndex - b.sceneIndex;
    });
  }, [report, showDismissed]);

  const progressPct = useMemo(() => {
    if (!progress || !progress.total) return 0;
    return Math.min(100, Math.max(0, Math.round((progress.checked / progress.total) * 100)));
  }, [progress]);

  const handleClearReport = async () => {
    const slug = projectSlug.trim();
    if (!slug || isClearingReport || isRunning) return;
    setIsClearingReport(true);
    setActionError(null);
    try {
      const res = await clearQualityAuditReport(slug);
      setReport(null);
      setProgress(res.progress || null);
      if (res.eraAnchor) setEraAnchor(res.eraAnchor);
      setCopiedReport(false);
      setAutoFixResult(null);
      setBatchRevertedMsg(null);
      setManualMp4Audit(null);
      setIssueFixRecords({});
      setIssueMediaSuggestions({});
      setIssueInlineErrors({});
      onReportChange?.(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Rapor temizlenemedi.');
    } finally {
      setIsClearingReport(false);
    }
  };

  const handleCopyReport = async () => {
    if (!report) return;
    const text = formatQualityAuditReportForClipboard({
      projectName: projectSlug || 'Belgesel Projesi',
      report,
      eraAnchor,
      scenes,
    });
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      setActionError('Rapor panoya kopyalanamadı.');
      return;
    }
    setCopiedReport(true);
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current);
    }
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      setCopiedReport(false);
      copyFeedbackTimerRef.current = null;
    }, 2000);
  };

  const statusSummary = useMemo(() => getQualityAuditStatusSummary(report), [report]);

  const safeFixableCount = useMemo(() => {
    if (!report || !Array.isArray(report.issues)) return 0;
    const seenScenes = new Set<number>();
    for (const iss of report.issues) {
      if (!iss || iss.dismissed) continue;
      if (SAFE_AUTOFIX_CATEGORIES.has(iss.category)) {
        seenScenes.add(iss.sceneIndex);
      }
    }
    return seenScenes.size;
  }, [report]);

  const handleRunSafeAutoFix = async () => {
    if (!projectSlug.trim() || isAutoFixingSafe) return;
    setIsAutoFixingSafe(true);
    setActionError(null);
    setBatchRevertedMsg(null);
    try {
      const res = await autoFixSafeQaApi({ projectSlug }, editorSettings);
      setAutoFixResult(res);
      if (res.fixedCount > 0) {
        const refreshed = await fetchQualityAuditState(projectSlug).catch(() => null);
        if (refreshed?.report) {
          setReport(refreshed.report);
          onReportChange?.(refreshed.report);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Güvenli otomatik düzeltme çalıştırılamadı.';
      setActionError(msg);
    } finally {
      setIsAutoFixingSafe(false);
    }
  };

  const handleRevertBatchFix = async () => {
    if (!projectSlug.trim() || !autoFixResult?.batchId || isRevertingBatch) return;
    setIsRevertingBatch(true);
    setActionError(null);
    try {
      const res = await revertQaBatchFixApi({
        projectSlug,
        batchId: autoFixResult.batchId,
        previousSnapshots: autoFixResult.previousSnapshots,
      });
      setBatchRevertedMsg(
        `↩️ ${res.revertedCount} sahne toplu düzeltme öncesi hâline birebir geri alındı.`
      );
      setAutoFixResult(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Toplu düzeltmeler geri alınamadı.';
      setActionError(msg);
    } finally {
      setIsRevertingBatch(false);
    }
  };

  const handleAuditRenderedMp4 = async () => {
    if (!projectSlug.trim() || isCheckingMp4) return;
    setIsCheckingMp4(true);
    setActionError(null);
    try {
      const res = await auditRenderedOutputMp4Api({ projectSlug });
      setManualMp4Audit(res.renderedMp4);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Final MP4 denetimi yapılamadı.';
      setActionError(msg);
    } finally {
      setIsCheckingMp4(false);
    }
  };

  const handleAlignChapterCutToSilence = async (
    issue: QualityAuditIssue,
    suggestedSec: number
  ) => {
    if (!projectSlug.trim() || aligningChapterIssueIds[issue.id]) return;
    setAligningChapterIssueIds((prev) => ({ ...prev, [issue.id]: true }));
    setIssueInlineErrors((prev) => {
      const next = { ...prev };
      delete next[issue.id];
      return next;
    });
    try {
      const res = await alignQaChapterCutApi({
        projectSlug,
        sceneIndex: issue.sceneIndex,
        suggestedSec,
        currentCutSec: issue.currentCutSec,
        chapterTitle: issue.chapterTitle,
        issueId: issue.id,
      });

      setAlignedChapterNotices((prev) => ({
        ...prev,
        [issue.id]: `🧲 Bölüm kesimi ${res.previousSec.toFixed(2)}s → ${res.appliedSec.toFixed(2)}s sessizlik vadisine hizalandı ve timeline.json kaydedildi.`,
      }));

      setReport((prev) => {
        if (!prev) return prev;
        const nextIssues = prev.issues.map((it) =>
          it.id === issue.id ? { ...it, dismissed: true } : it
        );
        const active = nextIssues.filter((it) => !it.dismissed);
        const nextReport: QualityAuditReport = {
          ...prev,
          issues: nextIssues,
          stats: {
            ...prev.stats,
            criticalCount: active.filter(
              (it) => it.severity === 'critical' || it.severity === 'high'
            ).length,
            warningCount: active.filter(
              (it) => it.severity !== 'critical' && it.severity !== 'high'
            ).length,
            dismissedCount: nextIssues.filter((it) => Boolean(it.dismissed)).length,
          },
        };
        onReportChange?.(nextReport);
        return nextReport;
      });

      onChapterCutAligned?.({
        sceneIndex: res.sceneIndex,
        appliedSec: res.appliedSec,
        chapterTitles: res.chapterTitles,
        updatedScenes: res.updatedScenes,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Bölüm kesimi sessizliğe hizalanamadı.';
      setIssueInlineErrors((prev) => ({ ...prev, [issue.id]: msg }));
    } finally {
      setAligningChapterIssueIds((prev) => {
        const next = { ...prev };
        delete next[issue.id];
        return next;
      });
    }
  };

  if (!open) return null;

  const activeCritical = statusSummary.criticalCount;
  const activeWarning = statusSummary.warningCount;
  const auditedCount = statusSummary.auditedScenes;
  const dismissedCount = report?.stats?.dismissedCount ?? 0;
  const skippedCount = statusSummary.skippedScenes;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="YZ Adli Son Kontrol Denetimi"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-400/35 bg-amber-500/12 text-amber-300">
              <ShieldAlert className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold text-[#F1F5F9]">
                🕵️ YZ Adli Son Kontrol Müfettişi
              </h2>
              <p className="truncate text-xs text-[#94A3B8]">
                Dönem anakronizmi, ikonografi, İngilizce arşiv etiketi ve boş/bozuk kareleri final öncesi yakalar.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Pencereyi kapat"
            className="shrink-0 rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Collapsible Era Anchor Sheet Summary */}
        <div className="border-b border-white/[0.08] bg-[#0B0F17]/80 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setAnchorExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left text-xs"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-semibold text-[#FDE68A]">🧭 Dönem &amp; Alan Çıpa Kartı:</span>
              {eraAnchor ? (
                <span className="truncate text-[#CBD5E1]">
                  <strong className="text-white">{eraAnchor.genre}</strong>
                  {' · '}
                  {eraAnchor.era}
                  {eraAnchor.region ? ` · ${eraAnchor.region}` : ''}
                  {eraAnchor.forbiddenAnachronisms.length > 0 && (
                    <span className="text-rose-300/90">
                      {' · Yasaklı: '}
                      {eraAnchor.forbiddenAnachronisms.slice(0, 3).join(', ')}
                      {eraAnchor.forbiddenAnachronisms.length > 3 ? '…' : ''}
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-[#64748B]">
                  Henüz oluşturulmadı — ilk Tam YZ Denetimi çalıştığında otomatik üretilip önbelleklenir.
                </span>
              )}
            </div>
            {anchorExpanded ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-[#94A3B8]" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-[#94A3B8]" />
            )}
          </button>

          {anchorExpanded && eraAnchor && (
            <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-lg border border-white/[0.07] bg-[#131924] p-3 text-[11px] text-[#CBD5E1] sm:grid-cols-2">
              <div>
                <div className="font-semibold text-emerald-300">İzinli Kıyafet &amp; Yapı</div>
                <p className="mt-0.5 text-[#94A3B8]">
                  {[...eraAnchor.allowedGarments, ...eraAnchor.allowedArchitecture].join(', ') || '—'}
                </p>
              </div>
              <div>
                <div className="font-semibold text-rose-300">Yasaklı Anakronizmler</div>
                <p className="mt-0.5 text-rose-200/85">
                  {eraAnchor.forbiddenAnachronisms.join(', ') || '—'}
                </p>
              </div>
              {eraAnchor.iconographyRules.length > 0 && (
                <div className="sm:col-span-2">
                  <div className="font-semibold text-fuchsia-300">İkonografi Kuralları</div>
                  <p className="mt-0.5 text-[#94A3B8]">
                    {eraAnchor.iconographyRules.join(' · ')}
                  </p>
                </div>
              )}
              {Array.isArray(eraAnchor.timelineEras) && eraAnchor.timelineEras.length > 0 && (
                <div className="sm:col-span-2">
                  <div className="font-semibold text-sky-300">Alt Dönemler (Çok-Dönemli Kapsam)</div>
                  <p className="mt-0.5 text-[#94A3B8]">
                    {eraAnchor.timelineEras
                      .map((item) => `${item.label} (${item.era}${item.region ? `, ${item.region}` : ''})`)
                      .join(' · ')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] bg-[#111722] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isRunning || isStarting || !projectSlug.trim() || scenes.length === 0}
              onClick={() => void handleStart(false)}
              className="flex items-center gap-1.5 rounded-lg bg-[#D99B26] px-3.5 py-2 text-xs font-bold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isRunning || isStarting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>🕵️ Tam YZ + Lokal Denetim</span>
            </button>

            <button
              type="button"
              disabled={isRunning || isStarting || !projectSlug.trim() || scenes.length === 0}
              onClick={() => void handleStart(true)}
              className="flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Zap className="h-3.5 w-3.5 text-emerald-300" />
              <span>⚡ Hızlı Lokal Ön-Tarama (0 Kota)</span>
            </button>

            {isRunning && (
              <button
                type="button"
                disabled={isCancelling}
                onClick={() => void handleCancel()}
                className="flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>{isCancelling ? 'İptal Ediliyor...' : 'İptal'}</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#94A3B8]">
            <select
              aria-label="Denetim kapsamı"
              value={scope}
              disabled={isRunning}
              onChange={(e) => setScope(e.target.value as QualityAuditScope)}
              className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-[11px] text-[#E2E8F0] focus:border-[#D99B26] focus:outline-none"
            >
              <option value="all">Tüm Sahneler ({scenes.length})</option>
              <option value="custom_and_ai">Sadece YZ &amp; Animasyonlar</option>
            </select>

            {eraAnchor && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17] px-2 py-1.5 text-[11px] text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={forceRefreshAnchor}
                  disabled={isRunning}
                  onChange={(e) => setForceRefreshAnchor(e.target.checked)}
                  className="accent-[#D99B26]"
                />
                <RefreshCw className="h-3 w-3 text-[#94A3B8]" />
                <span>Çıpayı yenile</span>
              </label>
            )}
          </div>
        </div>

        {/* Live Progress Strip */}
        {isRunning && progress && (
          <div className="space-y-2 border-b border-amber-400/20 bg-amber-950/20 px-5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-amber-100">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D99B26]" />
                <span className="truncate font-medium">
                  {progress.stage || 'Adli denetim sürüyor...'}
                </span>
              </div>
              <div className="flex items-center gap-2.5 font-mono text-[11px] text-amber-200">
                <span>
                  {progress.checked}/{progress.total || scenes.length} sahne
                </span>
                <span>%{progressPct}</span>
                {formatEtaLabel(progress.etaSec) && (
                  <span className="text-amber-300/80">{formatEtaLabel(progress.etaSec)}</span>
                )}
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className="h-full rounded-full bg-[#D99B26] transition-all duration-300"
                style={{ width: `${Math.max(4, progressPct)}%` }}
              />
            </div>
          </div>
        )}

        {/* Error / Partial / Flash Guard Banners */}
        {(actionError || progress?.error || report?.stoppedReason) && (
          <div className="border-b border-rose-500/25 bg-rose-950/25 px-5 py-2.5 text-xs text-rose-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div className="min-w-0 space-y-0.5">
                <div>{actionError || progress?.error || report?.stoppedReason}</div>
                {report?.errorCode === 'FLASH_APPROVAL_REQUIRED' && (
                  <div className="text-[11px] text-amber-200/90">
                    Güvenlik kalkanı aktif: Kullanıcı onayı olmadan Flash modeline düşülmedi.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Body: Report Stats & Issue Cards */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {isLoadingState ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#94A3B8]">
              <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
              <span>Son kontrol raporu yükleniyor...</span>
            </div>
          ) : !report ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#131924] p-8 text-center">
              <Eye className="mx-auto mb-3 h-7 w-7 text-[#D99B26]/80" />
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                Henüz Adli Son Kontrol Yapılmadı
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#94A3B8]">
                Final render öncesinde 0 kotalı <strong>Hızlı Lokal Ön-Tarama</strong> ile eksik medya, İngilizce etiket ve boş kareleri anında bulabilir veya{' '}
                <strong>Tam YZ + Lokal Denetim</strong> ile dönem anakronizmlerini kare kare tarayabilirsiniz.
              </p>
            </div>
          ) : (
            <>
              {/* Stats Summary Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#131924] px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {statusSummary.kind === 'incomplete' ? (
                    <span className="inline-flex items-center gap-1 rounded border border-rose-500/45 bg-rose-500/15 px-2 py-0.5 font-semibold text-rose-200">
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      {statusSummary.label}
                    </span>
                  ) : statusSummary.kind === 'partial' ? (
                    <span className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-200">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                      {statusSummary.label}
                    </span>
                  ) : activeCritical > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-semibold text-rose-200">
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      {activeCritical} Kritik
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-200">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                      0 Kritik
                    </span>
                  )}

                  <span className="inline-flex items-center gap-1 rounded border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                    {activeWarning} Uyarı
                  </span>

                  <span className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 text-[11px] text-[#CBD5E1]">
                    {auditedCount} tarandı
                  </span>

                  {dismissedCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-0.5 text-[#94A3B8]">
                      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                      {dismissedCount} Çözüldü
                    </span>
                  )}

                  {skippedCount > 0 && (
                    <span className="rounded border border-amber-400/25 bg-amber-950/30 px-2 py-0.5 text-[11px] text-amber-200">
                      {skippedCount} atlandı
                    </span>
                  )}

                  <span className="text-[11px] text-[#64748B]">
                    {report.localOnly ? 'Lokal Ön-Tarama' : 'Tam YZ + Lokal'}
                    {' · '}
                    {new Date(report.auditedAt).toLocaleString('tr-TR')}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {dismissedCount > 0 && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#94A3B8]">
                      <input
                        type="checkbox"
                        checked={showDismissed}
                        onChange={(e) => setShowDismissed(e.target.checked)}
                        className="accent-[#D99B26]"
                      />
                      <span>Çözülenleri göster ({dismissedCount})</span>
                    </label>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCopyReport()}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      copiedReport
                        ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                        : 'border-white/[0.12] bg-[#0B0F17] text-[#E2E8F0] hover:border-[#D99B26]/50 hover:text-[#FDE68A]'
                    }`}
                  >
                    {copiedReport ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-300" />
                        <span>✓ Kopyalandı</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3 text-[#D99B26]" />
                        <span>📋 Raporu Kopyala</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={isClearingReport || isRunning}
                    onClick={() => void handleClearReport()}
                    title="Kayıtlı son kontrol raporunu diskten temizle"
                    className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/30 bg-[#0B0F17] px-2.5 py-1 text-[11px] font-semibold text-rose-200/90 transition-colors hover:border-rose-400/55 hover:bg-rose-950/35 hover:text-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isClearingReport ? (
                      <Loader2 className="h-3 w-3 animate-spin text-rose-300" />
                    ) : (
                      <Trash2 className="h-3 w-3 text-rose-300" />
                    )}
                    <span>{isClearingReport ? 'Temizleniyor...' : '🗑️ Raporu Temizle'}</span>
                  </button>
                </div>
              </div>

              {/* v4.4-C: Compact 0-Quota Production & Audio Health Strip */}
              {report.productionAudit && (
                <div className="rounded-lg border border-white/[0.08] bg-[#111722] px-4 py-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#FDE68A]">
                      🎬 Üretim &amp; Ses Sağlığı (0 Kota)
                    </span>
                    <button
                      type="button"
                      disabled={isCheckingMp4}
                      onClick={() => void handleAuditRenderedMp4()}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-0.5 text-[10px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#FDE68A] disabled:opacity-50"
                    >
                      {isCheckingMp4 ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3 text-[#D99B26]" />
                      )}
                      <span>Final MP4 Ölç</span>
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded border px-2 py-0.5 ${
                        report.productionAudit.audioHealth.status === 'ok'
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                          : report.productionAudit.audioHealth.status === 'fail'
                            ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                            : 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      🎙️ Ses: {report.productionAudit.audioHealth.hasNarrationAudio ? 'OK' : 'Eksik'}
                      {' · '}
                      🎵 BGM:{' '}
                      {report.productionAudit.audioHealth.hasSelectedMusic
                        ? report.productionAudit.audioHealth.selectedMusicName || 'Seçili'
                        : 'Yok'}
                      {report.productionAudit.audioHealth.chapterTwoPlusCount > 0
                        ? ` · Bölüm 2+ Hiza: ${report.productionAudit.audioHealth.alignedChapterTwoPlusCount}/${report.productionAudit.audioHealth.chapterTwoPlusCount}`
                        : ''}
                    </span>

                    <span
                      className={`rounded border px-2 py-0.5 ${
                        report.productionAudit.sfxForecast.status === 'ok'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      🌿 {report.productionAudit.sfxForecast.detailTr}
                    </span>

                    <span
                      className={`rounded border px-2 py-0.5 ${
                        report.productionAudit.pacingHealth.status === 'ok'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-400/35 bg-amber-500/12 text-amber-200'
                      }`}
                    >
                      ⏱️ {report.productionAudit.pacingHealth.summaryTr}
                    </span>

                    {report.productionAudit.staleAnimations.count > 0 && (
                      <span className="rounded border border-violet-400/40 bg-violet-500/15 px-2 py-0.5 text-violet-200">
                        🎞️ {report.productionAudit.staleAnimations.count} bayat HTML animasyonu
                      </span>
                    )}

                    {(() => {
                      const mp4Info = manualMp4Audit || report.productionAudit?.renderedMp4;
                      if (!mp4Info) return null;
                      const badgeCls =
                        mp4Info.status === 'ok'
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                          : mp4Info.status === 'fail'
                            ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                            : mp4Info.status === 'warn'
                              ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                              : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8]';
                      const checkTooltip =
                        Array.isArray(mp4Info.checks) && mp4Info.checks.length > 0
                          ? mp4Info.checks
                              .filter((c) => c.status !== 'skipped')
                              .map((c) => `${c.labelTr}: ${c.detailTr}`)
                              .join('\n')
                          : mp4Info.reason || undefined;
                      return (
                        <span
                          className={`rounded border px-2 py-0.5 ${badgeCls}`}
                          title={checkTooltip}
                        >
                          📼 Final MP4: {mp4Info.summaryTr}
                        </span>
                      );
                    })()}
                  </div>
                </div>
              )}

              {/* v4.4-C: Safe Auto-Fix Autopilot Bar (Shown only when safe-fixable issues exist or a batch summary is active) */}
              {(safeFixableCount > 0 || autoFixResult || batchRevertedMsg) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-950/15 px-4 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    {autoFixResult ? (
                      <>
                        <div className="font-semibold text-emerald-200">
                          🤖 {autoFixResult.summaryTr}
                        </div>
                        {autoFixResult.needsHumanReview.length > 0 && (
                          <div className="text-[11px] text-amber-200/85">
                            İnsan onayı bekleyen sahneler:{' '}
                            {autoFixResult.needsHumanReview
                              .slice(0, 4)
                              .map((it) => `#${it.orderNumber}`)
                              .join(', ')}
                            {autoFixResult.needsHumanReview.length > 4 ? '…' : ''}
                          </div>
                        )}
                      </>
                    ) : batchRevertedMsg ? (
                      <div className="font-medium text-sky-200">{batchRevertedMsg}</div>
                    ) : (
                      <div className="text-[#CBD5E1]">
                        Yalnızca <strong className="text-emerald-200">%100 güvenli &amp; geri alınabilir</strong>{' '}
                        bulgular (HTML yama + %75+ güvenli temiz arşiv adayı) otomatik düzeltilir.
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {safeFixableCount > 0 && (
                      <button
                        type="button"
                        disabled={isAutoFixingSafe || isRunning}
                        onClick={() => void handleRunSafeAutoFix()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isAutoFixingSafe ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isAutoFixingSafe
                            ? 'Güvenli Otopilot Çalışıyor...'
                            : `🤖 Güvenli Olanları Otomatik Düzelt (${safeFixableCount})`}
                        </span>
                      </button>
                    )}

                    {autoFixResult && autoFixResult.previousSnapshots.length > 0 && (
                      <button
                        type="button"
                        disabled={isRevertingBatch}
                        onClick={() => void handleRevertBatchFix()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-100 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
                      >
                        {isRevertingBatch ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>↩️ Tüm Toplu Düzeltmeleri Geri Al</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Honest empty-issues state */}
              {sortedIssues.length === 0 ? (
                statusSummary.kind === 'incomplete' ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-rose-500/35 bg-rose-950/20 p-8 text-center">
                    <AlertTriangle className="mb-2.5 h-8 w-8 text-rose-400" />
                    <h3 className="text-sm font-semibold text-rose-100">
                      {statusSummary.label}
                    </h3>
                    <p className="mt-1 max-w-md text-xs text-rose-200/80">
                      {statusSummary.detail}
                    </p>
                  </div>
                ) : statusSummary.kind === 'partial' ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-amber-400/35 bg-amber-950/20 p-8 text-center">
                    <AlertTriangle className="mb-2.5 h-8 w-8 text-amber-400" />
                    <h3 className="text-sm font-semibold text-amber-100">
                      {statusSummary.label}
                    </h3>
                    <p className="mt-1 max-w-md text-xs text-amber-200/80">
                      {statusSummary.detail}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-8 text-center">
                    <CheckCircle2 className="mb-2.5 h-8 w-8 text-emerald-400" />
                    <h3 className="text-sm font-semibold text-emerald-100">
                      ✅ YZ Son Kontrol Temiz
                    </h3>
                    <p className="mt-1 text-xs text-emerald-200/75">
                      {dismissedCount > 0
                        ? 'Aktif açık uyarı bulunmuyor (tüm bulgular çözüldü olarak işaretlendi).'
                        : statusSummary.detail}
                    </p>
                  </div>
                )
              ) : (
                <div className="space-y-3">
                  {sortedIssues.map((issue) => {
                    const cat = CATEGORY_META[issue.category] || CATEGORY_META.visual_defect;
                    const scene = scenes[issue.sceneIndex];
                    const orderNum = issue.orderNumber ?? scene?.orderNumber ?? issue.sceneIndex + 1;
                    const sceneTitle =
                      issue.sceneTitle || scene?.cleanTitle || `Sahne #${orderNum}`;
                    const isCritical = issue.severity === 'critical' || issue.severity === 'high';
                    const isBusy = Boolean(togglingIssueIds[issue.id]);
                    const isHtmlScene = isCustomHtmlScene(scene);
                    const isChapterCutIssue = isChapterCutMidWordIssue(issue);
                    const chapterSuggestedSec = isChapterCutIssue
                      ? getChapterCutSuggestedSec(issue)
                      : null;
                    const isAligningChapter = Boolean(aligningChapterIssueIds[issue.id]);
                    const alignedNotice = alignedChapterNotices[issue.id];
                    const isMediaLeakPriority =
                      issue.category === 'anachronism' ||
                      issue.category === 'duplicate_media' ||
                      issue.category === 'missing_media';
                    const isFixingHtml = Boolean(fixingIssueIds[issue.id]);
                    const isReverting = Boolean(revertingIssueIds[issue.id]);
                    const fixRecord = issueFixRecords[issue.id];
                    const mediaSuggest = issueMediaSuggestions[issue.id];
                    const inlineError = issueInlineErrors[issue.id];

                    return (
                      <article
                        key={issue.id}
                        className={`rounded-xl border p-4 transition-colors ${
                          issue.dismissed
                            ? 'border-white/[0.06] bg-[#0B0F17]/60 opacity-65'
                            : isCritical
                              ? 'border-rose-500/35 bg-[#16131C]'
                              : 'border-amber-400/30 bg-[#15171F]'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span
                              className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                                isCritical
                                  ? 'bg-rose-500/20 text-rose-200'
                                  : 'bg-amber-500/20 text-amber-200'
                              }`}
                            >
                              Sahne #{orderNum}
                            </span>

                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${cat.badgeClass}`}
                            >
                              {cat.label}
                            </span>

                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                                issue.source === 'local_html' || issue.source === 'deterministic'
                                  ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                                  : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8]'
                              }`}
                            >
                              {issue.source === 'vision'
                                ? 'YZ Vision'
                                : issue.source === 'deterministic'
                                  ? 'Deterministik (0 Kota)'
                                  : issue.source === 'local_html'
                                    ? 'Lokal HTML (0 Kota)'
                                    : 'Lokal'}
                            </span>

                            <span className="truncate text-xs font-medium text-[#E2E8F0]">
                              {sceneTitle}
                            </span>
                          </div>

                          <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                            {isChapterCutIssue && chapterSuggestedSec !== null ? (
                              <button
                                type="button"
                                disabled={isAligningChapter || !projectSlug.trim()}
                                onClick={() =>
                                  void handleAlignChapterCutToSilence(issue, chapterSuggestedSec)
                                }
                                title={`Bölüm başını ${chapterSuggestedSec.toFixed(2)}s sessizlik vadisine kaydır`}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-400/60 bg-emerald-500/25 px-3 py-1 text-[11px] font-bold text-emerald-100 shadow-sm transition-colors hover:bg-emerald-500/35 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {isAligningChapter ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : null}
                                <span>
                                  {isAligningChapter
                                    ? 'Hizalanıyor...'
                                    : '🧲 Sessizliğe Hizala (0 Kota)'}
                                </span>
                              </button>
                            ) : isHtmlScene ? (
                              <button
                                type="button"
                                disabled={isFixingHtml || isReverting || !projectSlug.trim()}
                                onClick={() => void handleFixCustomHtml(issue)}
                                className="inline-flex items-center gap-1 rounded-md border border-sky-400/45 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-100 transition-colors hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {isFixingHtml ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Wrench className="h-3 w-3" />
                                )}
                                <span>
                                  {isFixingHtml ? 'Düzeltiliyor...' : '🔧 YZ ile HTML Düzelt'}
                                </span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  Boolean(mediaSuggest?.loading) ||
                                  isReverting ||
                                  !projectSlug.trim()
                                }
                                onClick={() => void handleSuggestCleanMedia(issue)}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                  isMediaLeakPriority
                                    ? 'border-emerald-400/65 bg-emerald-500/25 font-bold text-emerald-50 shadow-sm hover:bg-emerald-500/35'
                                    : 'border-emerald-400/40 bg-emerald-500/15 font-semibold text-emerald-100 hover:bg-emerald-500/25'
                                }`}
                              >
                                {mediaSuggest?.loading ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ImageIcon className="h-3 w-3" />
                                )}
                                <span>
                                  {mediaSuggest?.loading
                                    ? 'Adaylar Aranıyor...'
                                    : '🖼️ Temiz Aday Öner'}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onJumpToScene(issue.sceneIndex, orderNum);
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#FDE68A]"
                            >
                              <span>Sahneye Git</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleDismissed(issue)}
                              title={issue.dismissed ? 'Çözüldü işaretini kaldır' : 'Çözüldü olarak işaretle'}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                                issue.dismissed
                                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                                  : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-emerald-400/45 hover:text-emerald-200'
                              }`}
                            >
                              <Check className="h-3 w-3" />
                              <span>Çözüldü</span>
                            </button>
                          </div>
                        </div>

                        <div className="mt-3 space-y-1.5 text-xs leading-relaxed">
                          <div className="text-[#E2E8F0]">
                            <span className="font-semibold text-[#FDE68A]">YZ Ne Gördü? </span>
                            <span>{issue.visualObservation}</span>
                          </div>
                          <div className="text-[#CBD5E1]">
                            <span className="font-semibold text-[#94A3B8]">Kanıt: </span>
                            <span>{issue.evidence}</span>
                          </div>
                          <div className="text-emerald-200/90">
                            <span className="font-semibold text-emerald-300">Düzeltme Önerisi: </span>
                            <span>{issue.fixHint}</span>
                          </div>
                        </div>

                        {/* Inline Error */}
                        {inlineError && (
                          <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-[11px] text-rose-200">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                            <span>{inlineError}</span>
                          </div>
                        )}

                        {/* One-Click Chapter Cut Alignment Success */}
                        {alignedNotice && (
                          <div className="mt-3 flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-100">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            <span>{alignedNotice}</span>
                          </div>
                        )}

                        {/* One-Click Fix Success + Undo Bar */}
                        {fixRecord && (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-100">
                            <div className="flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                              <span>{fixRecord.summaryTr}</span>
                            </div>
                            <button
                              type="button"
                              disabled={isReverting}
                              onClick={() => void handleRevertIssueFix(issue)}
                              className="inline-flex items-center gap-1 rounded-md border border-white/[0.15] bg-[#0B0F17] px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:border-[#D99B26]/60 disabled:opacity-50"
                            >
                              {isReverting ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              <span>{isReverting ? 'Geri Alınıyor...' : '↩️ Geri Al'}</span>
                            </button>
                          </div>
                        )}

                        {/* Inline Clean Media Candidates Grid (max 4, 100% Zero-Duplicate) */}
                        {mediaSuggest && !mediaSuggest.loading && (
                          <div className="mt-3 rounded-lg border border-white/[0.08] bg-[#0B0F17]/90 p-3">
                            {mediaSuggest.error ? (
                              <p className="text-[11px] text-rose-300">{mediaSuggest.error}</p>
                            ) : mediaSuggest.candidates.length === 0 ? (
                              <div className="space-y-1 text-[11px]">
                                <p className="text-amber-200">
                                  {mediaSuggest.emptyReasonTr ||
                                    'Kütüphanede uygun kullanılmamış aday bulunamadı.'}
                                </p>
                                {mediaSuggest.searchSuggestionTr && (
                                  <p className="text-[#94A3B8]">
                                    Dönem uyumlu temiz arama önerisi:{' '}
                                    <span className="font-mono text-[#E2E8F0]">
                                      {mediaSuggest.searchSuggestionTr}
                                    </span>
                                  </p>
                                )}
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#94A3B8]">
                                  <span>
                                    Projede kullanılmamış {mediaSuggest.candidates.length} temiz aday
                                    (0 kota · Sıfır Duble Kalkanı)
                                  </span>
                                  {mediaSuggest.excludedUsedCount > 0 && (
                                    <span className="text-[10px] text-[#64748B]">
                                      {mediaSuggest.excludedUsedCount} kullanılan dosya elendi
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                                  {mediaSuggest.candidates.map((cand) => {
                                    const applyKey = `${issue.id}:${cand.id}`;
                                    const isApplyingThis = applyingMediaKey === applyKey;
                                    return (
                                      <div
                                        key={cand.id}
                                        className="flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#131924]"
                                      >
                                        <div className="relative aspect-video w-full overflow-hidden bg-black">
                                          {cand.mediaKind === 'video' ? (
                                            <video
                                              src={cand.previewUrl}
                                              muted
                                              playsInline
                                              preload="metadata"
                                              className="h-full w-full object-cover"
                                            />
                                          ) : (
                                            <img
                                              src={cand.previewUrl}
                                              alt={cand.titleTr}
                                              loading="lazy"
                                              className="h-full w-full object-cover"
                                            />
                                          )}
                                        </div>
                                        <div className="flex flex-1 flex-col justify-between p-2">
                                          <div>
                                            <p
                                              className="truncate text-[11px] font-semibold text-[#F1F5F9]"
                                              title={cand.filename}
                                            >
                                              {cand.titleTr}
                                            </p>
                                            <p className="mt-0.5 line-clamp-2 text-[10px] text-[#94A3B8]">
                                              {cand.reasonTr}
                                            </p>
                                          </div>
                                          <button
                                            type="button"
                                            disabled={Boolean(applyingMediaKey)}
                                            onClick={() =>
                                              void handleApplyCleanMedia(issue, cand)
                                            }
                                            className="mt-2 inline-flex w-full items-center justify-center gap-1 rounded-md bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-100 ring-1 ring-emerald-400/35 transition-colors hover:bg-emerald-500/30 disabled:opacity-50"
                                          >
                                            {isApplyingThis ? (
                                              <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                              <Check className="h-3 w-3" />
                                            )}
                                            <span>
                                              {isApplyingThis
                                                ? 'Atanıyor...'
                                                : '✓ Bu Görseli Ata'}
                                            </span>
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
