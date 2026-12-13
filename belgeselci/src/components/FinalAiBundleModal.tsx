import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Package,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  BrandIntroPlacement,
  ChapterTitleEntry,
  EditorSettings,
  QualityAuditProgress,
  QualityAuditReport,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  cancelQualityAudit,
  fetchQualityAuditState,
  generateYoutubePackageApi,
  startQualityAudit,
  YoutubePackagerClientPayload,
} from '../services/editorApi';
import { auditYoutubePackage } from '../utils/packagerAudit';
import { downloadTextFile } from '../utils/exportBundle';
import { getQualityAuditStatusSummary } from '../utils/qualityAuditFormat';
import { notifySuccess, notifyWarning } from '../utils/soundNotifier';

export interface FinalAiBundleModalProps {
  open: boolean;
  projectSlug: string;
  scenes: TimelineScene[];
  transcriptSegments?: TranscriptSegment[];
  chapterTitles: ChapterTitleEntry[];
  introEnabled: boolean;
  introPlacement: BrandIntroPlacement;
  introDurationSec: number;
  chapterPauseSec: number;
  editorSettings: EditorSettings;
  onQaReportChange?: (report: QualityAuditReport | null) => void;
  onOpenQaModal?: () => void;
  onOpenYoutubePackager?: () => void;
  onClose: () => void;
}

type BundleStepStatus = 'pending' | 'running' | 'done' | 'error' | 'cancelled';

export const FINAL_AI_BUNDLE_COLAB_CLOSE_BANNER =
  "🎉 Tüm YZ Final işleri bitti — compute unit harcamamak için Colab'ı şimdi kapatın (Runtime → Disconnect and delete runtime)!";

function prettifyProjectTitle(slug: string, chapterTitles: ChapterTitleEntry[]): string {
  const cleaned = String(slug || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) {
    return cleaned
      .split(' ')
      .map((w) => (w ? w[0].toLocaleUpperCase('tr-TR') + w.slice(1) : ''))
      .join(' ');
  }
  return chapterTitles[0]?.title || 'Belgesel Projesi';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export const FinalAiBundleModal: React.FC<FinalAiBundleModalProps> = ({
  open,
  projectSlug,
  scenes,
  transcriptSegments = [],
  chapterTitles,
  introEnabled,
  introPlacement,
  introDurationSec,
  chapterPauseSec,
  editorSettings,
  onQaReportChange,
  onOpenQaModal,
  onOpenYoutubePackager,
  onClose,
}) => {
  const [qaStatus, setQaStatus] = useState<BundleStepStatus>('pending');
  const [qaProgress, setQaProgress] = useState<QualityAuditProgress | null>(null);
  const [qaReport, setQaReport] = useState<QualityAuditReport | null>(null);
  const [qaError, setQaError] = useState<string | null>(null);

  const [ytStatus, setYtStatus] = useState<BundleStepStatus>('pending');
  const [ytPackageText, setYtPackageText] = useState<string>('');
  const [ytModelUsed, setYtModelUsed] = useState<string | null>(null);
  const [ytError, setYtError] = useState<string | null>(null);
  const [copiedPackage, setCopiedPackage] = useState<boolean>(false);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [allCompleted, setAllCompleted] = useState<boolean>(false);
  const [cancelled, setCancelled] = useState<boolean>(false);

  const runIdRef = useRef<number>(0);
  const cancelRequestedRef = useRef<boolean>(false);
  const ytAbortRef = useRef<AbortController | null>(null);
  const autoStartedRef = useRef<boolean>(false);

  const projectTitle = useMemo(
    () => prettifyProjectTitle(projectSlug, chapterTitles),
    [projectSlug, chapterTitles]
  );

  const packagerAudit = useMemo(() => {
    if (!ytPackageText.trim()) return null;
    return auditYoutubePackage(ytPackageText);
  }, [ytPackageText]);

  const qaSummary = useMemo(() => getQualityAuditStatusSummary(qaReport), [qaReport]);

  const buildYoutubePayload = useCallback((): YoutubePackagerClientPayload & { projectTitle: string } => {
    return {
      projectSlug: projectSlug.trim() || undefined,
      projectTitle,
      scenes: scenes.map((s) => ({
        id: s.id,
        title: s.cleanTitle,
        cleanTitle: s.cleanTitle,
        startSec: s.startSec,
        endSec: s.endSec,
        durationSec: s.durationSec,
        text: s.matchedExcerpt || s.transcriptSnippet || '',
        matchedExcerpt: s.matchedExcerpt,
        transcriptSnippet: s.transcriptSnippet,
        era: s.era,
      })),
      transcriptSegments:
        Array.isArray(transcriptSegments) && transcriptSegments.length > 0
          ? transcriptSegments.map((seg) => ({
              start: seg.startSec,
              end: seg.endSec,
              text: seg.text,
            }))
          : undefined,
      introEnabled,
      introPlacement,
      introDurationSec,
      chapterPauseSec,
      chapterTitles: chapterTitles.map((c) => ({
        id: c.id,
        title: c.title,
        startSec: c.startSec,
        durationSec: c.durationSec,
        eyebrow: c.eyebrow,
      })),
    };
  }, [
    projectSlug,
    projectTitle,
    scenes,
    transcriptSegments,
    introEnabled,
    introPlacement,
    introDurationSec,
    chapterPauseSec,
    chapterTitles,
  ]);

  const runFinalAiBundle = useCallback(async () => {
    if (!projectSlug.trim()) return;
    const myRunId = ++runIdRef.current;
    cancelRequestedRef.current = false;

    setIsRunning(true);
    setAllCompleted(false);
    setCancelled(false);
    setQaStatus('running');
    setQaProgress(null);
    setQaReport(null);
    setQaError(null);
    setYtStatus('pending');
    setYtPackageText('');
    setYtModelUsed(null);
    setYtError(null);

    let step1Ok = false;

    // ------------------------------------------------------------------
    // STEP 1: Tam YZ + Lokal Son Kontrol (over active Colab / Hydrogen)
    // ------------------------------------------------------------------
    try {
      const startRes = await startQualityAudit(projectSlug, editorSettings, {
        scope: 'all',
        localOnly: false,
      });
      if (runIdRef.current !== myRunId) return;

      if (startRes.completed && startRes.report) {
        setQaReport(startRes.report);
        onQaReportChange?.(startRes.report);
        setQaStatus('done');
        step1Ok = true;
      } else {
        while (true) {
          if (runIdRef.current !== myRunId) return;
          if (cancelRequestedRef.current) {
            setQaStatus('cancelled');
            break;
          }
          await sleep(1800);
          if (runIdRef.current !== myRunId) return;

          const state = await fetchQualityAuditState(projectSlug);
          if (runIdRef.current !== myRunId) return;
          setQaProgress(state.progress);
          if (state.report) {
            setQaReport(state.report);
            onQaReportChange?.(state.report);
          }

          if (!state.progress.running) {
            if (state.progress.cancelled || cancelRequestedRef.current) {
              setQaStatus('cancelled');
            } else if (state.progress.error && !state.report) {
              setQaStatus('error');
              setQaError(state.progress.error);
            } else {
              setQaStatus('done');
              step1Ok = true;
            }
            break;
          }
        }
      }
    } catch (err) {
      if (runIdRef.current !== myRunId) return;
      setQaStatus('error');
      setQaError(err instanceof Error ? err.message : 'YZ Son Kontrol başlatılamadı.');
    }

    if (runIdRef.current !== myRunId) return;
    if (cancelRequestedRef.current) {
      setIsRunning(false);
      setCancelled(true);
      return;
    }

    // ------------------------------------------------------------------
    // STEP 2: YouTube Yayın Paketi (same warm Colab / Hydrogen route!)
    // ------------------------------------------------------------------
    setYtStatus('running');
    const abortCtrl = new AbortController();
    ytAbortRef.current = abortCtrl;

    try {
      const ytRes = await generateYoutubePackageApi(
        buildYoutubePayload(),
        editorSettings,
        abortCtrl.signal
      );
      if (runIdRef.current !== myRunId) return;

      setYtPackageText(ytRes.packageText || '');
      setYtModelUsed(ytRes.modelUsed || null);
      setYtStatus('done');
      setAllCompleted(true);

      if (step1Ok) {
        notifySuccess(
          '🎉 Final YZ Paketi Tamamlandı!',
          "Son Kontrol ve YouTube Yayın Paketi hazır — Colab'ı şimdi güvenle kapatabilirsiniz."
        );
      } else {
        notifyWarning(
          'Yayın Paketi tamamlandı (Son Kontrol kısmi)',
          "Colab işleri bitti — isterseniz şimdi kapatabilirsiniz."
        );
      }
    } catch (err) {
      if (runIdRef.current !== myRunId) return;
      if (cancelRequestedRef.current || (err as { name?: string })?.name === 'AbortError') {
        setYtStatus('cancelled');
        setCancelled(true);
      } else {
        setYtStatus('error');
        setYtError(err instanceof Error ? err.message : 'YouTube Yayın Paketi üretilemedi.');
        if (step1Ok) {
          setAllCompleted(true);
        }
      }
    } finally {
      if (ytAbortRef.current === abortCtrl) {
        ytAbortRef.current = null;
      }
      if (runIdRef.current === myRunId) {
        setIsRunning(false);
      }
    }
  }, [projectSlug, editorSettings, buildYoutubePayload, onQaReportChange]);

  useEffect(() => {
    if (!open) {
      autoStartedRef.current = false;
      runIdRef.current += 1;
      cancelRequestedRef.current = true;
      ytAbortRef.current?.abort();
      ytAbortRef.current = null;
      return;
    }
    if (!autoStartedRef.current && projectSlug.trim()) {
      autoStartedRef.current = true;
      void runFinalAiBundle();
    }
  }, [open, projectSlug, runFinalAiBundle]);

  const handleStop = async () => {
    cancelRequestedRef.current = true;
    setCancelled(true);
    ytAbortRef.current?.abort();
    if (qaStatus === 'running' && projectSlug.trim()) {
      try {
        await cancelQualityAudit(projectSlug);
      } catch {
        // ignore
      }
    }
  };

  const handleCopyPackage = async () => {
    if (!ytPackageText.trim()) return;
    try {
      await navigator.clipboard.writeText(ytPackageText);
      setCopiedPackage(true);
      window.setTimeout(() => setCopiedPackage(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleDownloadPackage = () => {
    if (!ytPackageText.trim()) return;
    downloadTextFile(`${projectSlug || 'belgesel'}_youtube_yayin_paketi.txt`, ytPackageText);
  };

  if (!open) return null;

  const qaPct =
    qaProgress && qaProgress.total > 0
      ? Math.min(100, Math.round((qaProgress.checked / qaProgress.total) * 100))
      : qaStatus === 'done'
        ? 100
        : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Final YZ Paketi (Colab Tek Oturum)"
      onClick={() => !isRunning && onClose()}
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
                allCompleted
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#D99B26]/45 bg-[#D99B26]/15 text-[#F6C866]'
              }`}
            >
              {isRunning ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : allCompleted ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <Zap className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-[#F1F5F9]">
                ⚡ Final YZ Paketi (Son Kontrol + Yayın Paketi)
              </h2>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Aynı sıcak Colab / Hydrogen oturumunda arka arkaya 2 final YZ adımı
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isRunning}
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Prominent Colab Shutdown Celebration Banner */}
          {allCompleted && !isRunning && (
            <div className="rounded-xl border-2 border-emerald-400/60 bg-emerald-950/40 p-4 shadow-lg shadow-emerald-950/30">
              <div className="flex items-start gap-3">
                <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
                <div className="space-y-1">
                  <p className="text-sm font-bold leading-snug text-emerald-100">
                    {FINAL_AI_BUNDLE_COLAB_CLOSE_BANNER}
                  </p>
                  <p className="text-[11.5px] text-emerald-200/85">
                    Bundan sonraki 1080p Final Render tamamen bilgisayarınızda (Intel QSV / lokal
                    FFmpeg) 0-LLM ile çalışır.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Step 1: Tam YZ + Lokal Son Kontrol */}
          <div
            className={`rounded-xl border p-4 ${
              qaStatus === 'running'
                ? 'border-cyan-400/45 bg-cyan-950/20'
                : qaStatus === 'done'
                  ? 'border-emerald-500/35 bg-emerald-950/15'
                  : qaStatus === 'error'
                    ? 'border-rose-500/40 bg-rose-950/20'
                    : 'border-white/[0.08] bg-[#131924]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/[0.08] font-mono text-[10px] font-bold text-[#CBD5E1]">
                  1
                </span>
                <span className="text-xs font-semibold text-[#F1F5F9]">
                  🕵️ Tam YZ + Lokal Son Kontrol
                </span>
              </div>
              <span className="text-[11px] font-semibold text-[#CBD5E1]">
                {qaStatus === 'running'
                  ? `⏳ ${qaProgress?.checked ?? 0}/${qaProgress?.total ?? scenes.length} (%${qaPct})`
                  : qaStatus === 'done'
                    ? qaSummary.criticalCount > 0
                      ? `⚠️ ${qaSummary.criticalCount} Kritik · ${qaSummary.warningCount} Uyarı`
                      : '✅ Tamamlandı'
                    : qaStatus === 'error'
                      ? '❌ Hata'
                      : qaStatus === 'cancelled'
                        ? '⏹️ İptal'
                        : '⏸️ Sırada'}
              </span>
            </div>

            {qaStatus === 'running' && (
              <div className="mt-2.5 space-y-1.5 pl-7">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-sky-300 transition-all duration-300"
                    style={{ width: `${Math.max(4, qaPct)}%` }}
                  />
                </div>
                <p className="truncate text-[11px] text-[#94A3B8]">
                  {qaProgress?.stage || 'Sahneler adli Vision denetiminden geçiriliyor...'}
                </p>
              </div>
            )}

            {qaStatus === 'done' && qaReport && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pl-7 text-[11px] text-[#CBD5E1]">
                <span>
                  {qaReport.stats.auditedScenes}/{qaReport.stats.totalScenes} sahne denetlendi ·{' '}
                  {qaSummary.label}
                  {qaReport.modelUsed ? ` · ${qaReport.modelUsed}` : ''}
                </span>
                {onOpenQaModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenQaModal();
                    }}
                    className="rounded border border-white/[0.14] bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-[#FDE68A] hover:bg-white/[0.1]"
                  >
                    Detaylı QA Raporunu Aç →
                  </button>
                )}
              </div>
            )}

            {qaError && (
              <p className="mt-2 pl-7 text-[11px] text-rose-200">
                <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                {qaError}
              </p>
            )}
          </div>

          {/* Step 2: YouTube Yayın Paketi + 0-LLM 5'li Öz-Denetçi */}
          <div
            className={`rounded-xl border p-4 ${
              ytStatus === 'running'
                ? 'border-cyan-400/45 bg-cyan-950/20'
                : ytStatus === 'done'
                  ? 'border-emerald-500/35 bg-emerald-950/15'
                  : ytStatus === 'error'
                    ? 'border-rose-500/40 bg-rose-950/20'
                    : 'border-white/[0.08] bg-[#131924]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/[0.08] font-mono text-[10px] font-bold text-[#CBD5E1]">
                  2
                </span>
                <span className="text-xs font-semibold text-[#F1F5F9]">
                  📦 YouTube Yayın Paketi (0-LLM 5&apos;li Öz-Denetçi)
                </span>
              </div>
              <span className="text-[11px] font-semibold text-[#CBD5E1]">
                {ytStatus === 'running'
                  ? '⏳ Üretiliyor...'
                  : ytStatus === 'done'
                    ? '✅ Hazır'
                    : ytStatus === 'error'
                      ? '❌ Hata'
                      : ytStatus === 'cancelled'
                        ? '⏹️ İptal'
                        : '⏸️ Sırada'}
              </span>
            </div>

            {ytStatus === 'running' && (
              <p className="mt-2 pl-7 text-[11px] text-[#94A3B8]">
                Aynı sıcak model bağlantısıyla başlıklar, Nano Banana 3 kapaklar, 0-hashtag açıklama
                ve kaynakça üretiliyor...
              </p>
            )}

            {ytStatus === 'done' && packagerAudit && (
              <div className="mt-3 space-y-2.5 pl-7">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                      packagerAudit.allPassed
                        ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                        : 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    Öz-Denetçi: {packagerAudit.passedCount}/{packagerAudit.totalCount}
                  </span>
                  {packagerAudit.checks.map((chk) => (
                    <span
                      key={chk.id}
                      title={chk.detail}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        chk.passed
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      {chk.passed ? '✓' : '!'}{' '}
                      {chk.label}
                    </span>
                  ))}
                  {ytModelUsed && (
                    <span className="ml-auto font-mono text-[10px] text-[#94A3B8]">
                      {ytModelUsed}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyPackage()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/15 px-3 py-1.5 text-[11px] font-semibold text-[#FDE68A] hover:bg-[#D99B26]/25"
                  >
                    {copiedPackage ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-300" />
                        <span>Kopyalandı!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Paketi Kopyala</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadPackage}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#1A2230] px-3 py-1.5 text-[11px] font-medium text-[#E2E8F0] hover:bg-[#243044]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>.TXT İndir</span>
                  </button>
                  {onOpenYoutubePackager && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenYoutubePackager();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-[#CBD5E1] hover:bg-white/[0.08]"
                    >
                      <Package className="h-3.5 w-3.5" />
                      <span>Yayın Paketini Aç</span>
                    </button>
                  )}
                </div>

                <pre className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/[0.08] bg-[#0B0F17] p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                  {ytPackageText}
                </pre>
              </div>
            )}

            {ytError && (
              <p className="mt-2 pl-7 text-[11px] text-rose-200">
                <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                {ytError}
              </p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#131924] px-5 py-3.5">
          {isRunning ? (
            <>
              <span className="text-[11px] text-[#94A3B8]">
                Aynı sıcak model bağlantısıyla yürütülüyor...
              </span>
              <button
                type="button"
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-100 hover:bg-rose-500/25"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Durdur</span>
              </button>
            </>
          ) : (
            <>
              <span className="text-[11px] text-[#94A3B8]">
                {cancelled ? 'İşlem durduruldu.' : allCompleted ? 'Colab kapatılabilir.' : ''}
              </span>
              <div className="flex items-center gap-2">
                {(!allCompleted || qaStatus === 'error' || ytStatus === 'error') && (
                  <button
                    type="button"
                    onClick={() => void runFinalAiBundle()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D99B26]/45 bg-[#D99B26]/15 px-3.5 py-2 text-xs font-semibold text-[#FDE68A] hover:bg-[#D99B26]/25"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    <span>Tekrar Çalıştır</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-bold text-[#0B0F17] hover:bg-[#E8AF3C]"
                >
                  Kapat
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
