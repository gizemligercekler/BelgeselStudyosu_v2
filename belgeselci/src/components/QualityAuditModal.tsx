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
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  ChapterTitleEntry,
  EditorSettings,
  EraAnchorSheet,
  QualityAuditCategory,
  QualityAuditIssue,
  QualityAuditProgress,
  QualityAuditReport,
  QualityAuditScope,
  RenderedOutputMp4Audit,
  TimelineScene,
} from '../types/editor';
import {
  auditRenderedOutputMp4Api,
  cancelQualityAudit,
  clearQualityAuditReport,
  fetchQualityAuditState,
  revertQaBatchFixApi,
  startQualityAudit,
  toggleQualityAuditIssueDismissed,
} from '../services/editorApi';
import {
  copyTextToClipboard,
  formatQualityAuditReportForClipboard,
  getQualityAuditStatusSummary,
} from '../utils/qualityAuditFormat';
import { notifyError, notifySuccess } from '../utils/soundNotifier';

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

function formatMmSs(totalSec: number | null | undefined): string {
  if (typeof totalSec !== 'number' || !Number.isFinite(totalSec) || totalSec < 0) return '00:00';
  const rounded = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const QualityAuditModal: React.FC<QualityAuditModalProps> = ({
  open,
  projectSlug,
  scenes,
  editorSettings,
  onClose,
  onJumpToScene,
  onReportChange,
}) => {
  const [report, setReport] = useState<QualityAuditReport | null>(null);
  const [eraAnchor, setEraAnchor] = useState<EraAnchorSheet | null>(null);
  const [progress, setProgress] = useState<QualityAuditProgress | null>(null);
  const [isLoadingState, setIsLoadingState] = useState(false);
  const [startingMode, setStartingMode] = useState<'ai' | 'local' | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scope, setScope] = useState<QualityAuditScope>('all');
  const [forceRefreshAnchor, setForceRefreshAnchor] = useState(false);
  const [anchorExpanded, setAnchorExpanded] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const [togglingIssueIds, setTogglingIssueIds] = useState<Record<string, boolean>>({});
  const [copiedReport, setCopiedReport] = useState(false);
  const [isClearingReport, setIsClearingReport] = useState(false);
  const [isRevertingAutoHeal, setIsRevertingAutoHeal] = useState(false);
  const [autoHealRevertedMsg, setAutoHealRevertedMsg] = useState<string | null>(null);
  const [isCheckingMp4, setIsCheckingMp4] = useState(false);
  const [manualMp4Audit, setManualMp4Audit] = useState<RenderedOutputMp4Audit | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const wasRunningRef = useRef(false);
  const lastActiveModeRef = useRef<'ai' | 'local'>('ai');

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
      if (state.progress.running) {
        wasRunningRef.current = true;
        lastActiveModeRef.current = state.progress.mode === 'local' ? 'local' : 'ai';
      } else {
        stopPolling();
        setIsCancelling(false);
        if (wasRunningRef.current) {
          wasRunningRef.current = false;
          const modeLabel =
            (state.progress.mode || lastActiveModeRef.current) === 'local'
              ? 'Lokal Ön-Tarama'
              : 'Tam YZ Denetim';
          if (state.progress.error) {
            notifyError(`${modeLabel} Hata ile Durdu`, state.progress.error);
          } else if (!state.progress.cancelled) {
            const totalFound = state.report?.issues?.filter((i) => !i.dismissed).length ?? 0;
            notifySuccess(
              `${modeLabel} Tamamlandı`,
              totalFound === 0
                ? 'Tüm sahneler temiz geçti (0 aktif bulgu).'
                : `${totalFound} aktif bulgu tespit edildi.`
            );
          }
        }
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
  const activeAuditMode: 'ai' | 'local' | null = isRunning
    ? progress?.mode === 'local'
      ? 'local'
      : 'ai'
    : startingMode;

  const handleStart = async (localOnly: boolean) => {
    const slug = projectSlug.trim();
    if (!slug) {
      setActionError('Önce projeyi kaydedin (proje klasörü gerekli).');
      return;
    }
    const mode: 'ai' | 'local' = localOnly ? 'local' : 'ai';
    setActionError(null);
    setStartingMode(mode);
    lastActiveModeRef.current = mode;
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
        wasRunningRef.current = true;
        startPolling();
      } else {
        await refreshState();
        notifySuccess(
          localOnly ? 'Lokal Ön-Tarama Tamamlandı' : 'Tam YZ Denetim Tamamlandı',
          'Son kontrol raporu hazır.'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Denetim başlatılamadı.';
      setActionError(msg);
      notifyError('Denetim Başlatılamadı', msg);
    } finally {
      setStartingMode(null);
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

  const scannedCount = progress?.scannedCount ?? progress?.checked ?? 0;
  const totalScenesCount = progress?.totalScenes || progress?.total || scenes.length;
  const progressPct = useMemo(() => {
    if (!progress) return 0;
    if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
      return Math.min(100, Math.max(0, Math.round(progress.percent)));
    }
    if (!totalScenesCount) return 0;
    return Math.min(100, Math.max(0, Math.round((scannedCount / totalScenesCount) * 100)));
  }, [progress, scannedCount, totalScenesCount]);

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
      setAutoHealRevertedMsg(null);
      setManualMp4Audit(null);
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

  const handleRevertAutoHeal = async () => {
    const heal = report?.autoHeal;
    if (!projectSlug.trim() || !heal?.batchId || isRevertingAutoHeal) return;
    setIsRevertingAutoHeal(true);
    setActionError(null);
    try {
      const res = await revertQaBatchFixApi({
        projectSlug: projectSlug.trim(),
        batchId: heal.batchId,
        previousSnapshots: heal.previousSnapshots,
      });
      setAutoHealRevertedMsg(
        `↩️ ${res.revertedCount} otomatik teknik iyileştirme önceki hâline birebir geri alındı.`
      );
      setReport((prev) => {
        if (!prev?.autoHeal) return prev;
        const next: QualityAuditReport = {
          ...prev,
          autoHeal: { ...prev.autoHeal, reverted: true },
        };
        onReportChange?.(next);
        return next;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Otomatik iyileştirmeler geri alınamadı.';
      setActionError(msg);
    } finally {
      setIsRevertingAutoHeal(false);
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
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1.5 text-left text-xs font-medium transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.99]"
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
              data-testid="qa-start-ai-btn"
              disabled={activeAuditMode !== null || !projectSlug.trim() || scenes.length === 0}
              onClick={() => void handleStart(false)}
              className="flex items-center gap-1.5 rounded-lg bg-[#D99B26] px-3.5 py-2 text-xs font-bold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {activeAuditMode === 'ai' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>🕵️ Tam YZ Denetim</span>
            </button>

            <button
              type="button"
              data-testid="qa-start-local-btn"
              disabled={activeAuditMode !== null || !projectSlug.trim() || scenes.length === 0}
              onClick={() => void handleStart(true)}
              className="flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {activeAuditMode === 'local' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
              ) : (
                <Search className="h-3.5 w-3.5 text-emerald-300" />
              )}
              <span>🔍 Lokal Ön-Tarama (0 Kota)</span>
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

        {/* Live Progress Strip (v5.2.4: %, scanned/total, Elapsed & ETA) */}
        {isRunning && progress && (
          <div
            data-testid="qa-live-progress"
            className={`space-y-2 border-b px-5 py-3 ${
              activeAuditMode === 'local'
                ? 'border-emerald-400/25 bg-emerald-950/25'
                : 'border-amber-400/25 bg-amber-950/20'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-[#F1F5F9]">
                <Loader2
                  className={`h-3.5 w-3.5 shrink-0 animate-spin ${
                    activeAuditMode === 'local' ? 'text-emerald-300' : 'text-[#D99B26]'
                  }`}
                />
                <span className="truncate font-medium">
                  {progress.stageLabelTr ||
                    progress.stage ||
                    (activeAuditMode === 'local'
                      ? 'Lokal ön-tarama sürüyor...'
                      : 'Tam YZ denetimi sürüyor...')}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-[#E2E8F0]">
                <span className="font-semibold">
                  {scannedCount}/{totalScenesCount} sahne
                </span>
                <span
                  className={`font-bold ${
                    activeAuditMode === 'local' ? 'text-emerald-300' : 'text-[#FDE68A]'
                  }`}
                >
                  %{progressPct}
                </span>
                <span className="text-[#CBD5E1]">
                  Geçen: {formatMmSs(progress.elapsedSec ?? (progress.startedAt ? (Date.now() - progress.startedAt) / 1000 : 0))}
                  {' · '}
                  Kalan:{' '}
                  {typeof progress.etaSec === 'number' && progress.etaSec > 0
                    ? `~${formatMmSs(progress.etaSec)}`
                    : 'hesaplanıyor...'}
                </span>
              </div>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  activeAuditMode === 'local' ? 'bg-emerald-400' : 'bg-[#D99B26]'
                }`}
                style={{ width: `${Math.max(3, progressPct)}%` }}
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
                Final render öncesinde 0 kotalı <strong>Lokal Ön-Tarama (0 Kota)</strong> ile eksik medya, İngilizce etiket ve boş kareleri tarayabilir veya{' '}
                <strong>Tam YZ Denetim</strong> ile dönem anakronizmlerini kare kare inceleyebilirsiniz.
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
                      <span className="inline-flex flex-wrap items-center gap-1 rounded border border-violet-400/40 bg-violet-500/15 px-2 py-0.5 text-violet-200">
                        <span>
                          🎞️ {report.productionAudit.staleAnimations.count} bayat HTML
                        </span>
                        {report.productionAudit.staleAnimations.scenes.slice(0, 5).map((st) => (
                          <button
                            key={`stale-jump-${st.sceneIndex}-${st.orderNumber}`}
                            type="button"
                            title={`${st.sceneTitle || `Sahne #${st.orderNumber}`} — ${st.detailTr} (02 Zaman Çizelgesi'nde bu sahneye git)`}
                            onClick={() => {
                              onJumpToScene?.(st.sceneIndex, st.orderNumber);
                              onClose();
                            }}
                            className="inline-flex cursor-pointer items-center rounded border border-violet-300/45 bg-violet-400/20 px-1.5 py-0.2 font-mono text-[10.5px] font-semibold text-violet-100 transition-all hover:border-violet-200/75 hover:bg-violet-400/35 active:scale-[0.97]"
                          >
                            #{st.orderNumber}
                          </button>
                        ))}
                        {report.productionAudit.staleAnimations.scenes.length > 5 && (
                          <span className="font-mono text-[10.5px] text-violet-300">
                            +{report.productionAudit.staleAnimations.scenes.length - 5}
                          </span>
                        )}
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

              {/* v5.0.0: Quiet Single-Line Zero-Click Safe Auto-Heal Summary Strip + 1-Click Revert */}
              {((report.autoHeal && report.autoHeal.healedCount > 0) || autoHealRevertedMsg) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    {autoHealRevertedMsg || report.autoHeal?.reverted ? (
                      <span className="font-medium text-sky-200">
                        {autoHealRevertedMsg ||
                          '↩️ Otomatik teknik iyileştirmeler önceki hâline geri alındı.'}
                      </span>
                    ) : (
                      <span
                        className="truncate font-medium text-emerald-200"
                        title={report.autoHeal?.items.map((it) => it.detailTr).join('\n')}
                      >
                        {report.autoHeal?.summaryTr ||
                          `✅ ${report.autoHeal?.healedCount || 0} teknik detay otomatik iyileştirildi`}
                      </span>
                    )}
                  </div>

                  {report.autoHeal &&
                    !report.autoHeal.reverted &&
                    !autoHealRevertedMsg &&
                    report.autoHeal.previousSnapshots.length > 0 && (
                      <button
                        type="button"
                        disabled={isRevertingAutoHeal || isRunning}
                        onClick={() => void handleRevertAutoHeal()}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isRevertingAutoHeal ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>{isRevertingAutoHeal ? 'Geri Alınıyor...' : '↩️ Geri Al'}</span>
                      </button>
                    )}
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

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onJumpToScene(issue.sceneIndex, orderNum);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
                            >
                              <span>Sahneye Git</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleDismissed(issue)}
                              title={issue.dismissed ? 'Çözüldü / Yoksay işaretini kaldır' : 'Çözüldü veya Yoksay olarak işaretle'}
                              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-all active:scale-[0.98] disabled:opacity-50 ${
                                issue.dismissed
                                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                                  : 'border-white/[0.14] bg-white/[0.06] text-[#CBD5E1] hover:border-emerald-400/45 hover:bg-white/[0.12] hover:text-emerald-200'
                              }`}
                            >
                              <Check className="h-3 w-3" />
                              <span>{issue.dismissed ? 'Çözüldü' : 'Çözüldü / Yoksay'}</span>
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
                            <span className="font-semibold text-emerald-300">Yönetmen Notu: </span>
                            <span>{issue.fixHint}</span>
                          </div>
                        </div>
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
