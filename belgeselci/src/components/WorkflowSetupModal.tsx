import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  ExternalLink,
  FolderSync,
  Loader2,
  Rocket,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AutoClassifyMediaIntakeResponse,
  PendingMediaIntakeResponse,
} from '../services/editorApi';
import {
  QualityIssue,
  WorkflowGuideEvaluation,
  WorkflowStepEvaluation,
  WorkflowStepId,
  WorkflowStepStatus,
} from '../utils/workflowGuide';
import { logAction } from '../utils/clientLogger';

export const WORKFLOW_GUIDE_PREFS_KEY = 'belgesel_workflow_guide_prefs_v1';

interface WorkflowGuidePrefs {
  autoOpenGlobal: boolean;
  disabledProjectSlugs: Record<string, boolean>;
}

function loadWorkflowGuidePrefs(): WorkflowGuidePrefs {
  try {
    const raw = window.localStorage.getItem(WORKFLOW_GUIDE_PREFS_KEY);
    if (!raw) return { autoOpenGlobal: true, disabledProjectSlugs: {} };
    const parsed = JSON.parse(raw) as Partial<WorkflowGuidePrefs>;
    return {
      autoOpenGlobal: parsed.autoOpenGlobal !== false,
      disabledProjectSlugs:
        parsed.disabledProjectSlugs && typeof parsed.disabledProjectSlugs === 'object'
          ? parsed.disabledProjectSlugs
          : {},
    };
  } catch {
    return { autoOpenGlobal: true, disabledProjectSlugs: {} };
  }
}

export function shouldAutoOpenWorkflowGuide(projectSlug?: string): boolean {
  const prefs = loadWorkflowGuidePrefs();
  const slug = (projectSlug || '').trim();
  if (slug && prefs.disabledProjectSlugs[slug] === true) {
    return false;
  }
  return prefs.autoOpenGlobal;
}

export function setAutoOpenWorkflowGuidePref(enabled: boolean, projectSlug?: string): void {
  const prefs = loadWorkflowGuidePrefs();
  const slug = (projectSlug || '').trim();
  if (slug) {
    if (enabled) {
      delete prefs.disabledProjectSlugs[slug];
      prefs.autoOpenGlobal = true;
    } else {
      prefs.disabledProjectSlugs[slug] = true;
    }
  } else {
    prefs.autoOpenGlobal = enabled;
  }
  try {
    window.localStorage.setItem(WORKFLOW_GUIDE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

interface WorkflowSetupModalProps {
  open: boolean;
  projectSlug?: string;
  evaluation: WorkflowGuideEvaluation;
  pendingMediaIntake?: PendingMediaIntakeResponse | null;
  isClassifyingMediaIntake?: boolean;
  lastMediaIntakeResult?: AutoClassifyMediaIntakeResponse | null;
  onAutoClassifyMediaIntake?: () => void;
  onClose: () => void;
  onStartAutopilot?: () => void;
  onNavigateStep: (step: WorkflowStepEvaluation) => void;
  onJumpToScene: (issue: QualityIssue) => void;
}

function renderStatusBadge(status: WorkflowStepStatus) {
  switch (status) {
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          ✅ Hazır
        </span>
      );
    case 'recommended':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-[#D99B26]/50 bg-[#D99B26]/20 px-2 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
          👉 Önerilen
        </span>
      );
    case 'optional':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
          ⏭️ Atlanabilir
        </span>
      );
    case 'blocked':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
          ⚠️ Eksik
        </span>
      );
  }
}

export const WorkflowSetupModal: React.FC<WorkflowSetupModalProps> = ({
  open,
  projectSlug,
  evaluation,
  pendingMediaIntake,
  isClassifyingMediaIntake = false,
  lastMediaIntakeResult,
  onAutoClassifyMediaIntake,
  onClose,
  onStartAutopilot,
  onNavigateStep,
  onJumpToScene,
}) => {
  const [selectedStepId, setSelectedStepId] = useState<WorkflowStepId>(evaluation.recommendedStepId);
  const [warningGuideOpen, setWarningGuideOpen] = useState<boolean>(false);
  const [showIgnoreGroup, setShowIgnoreGroup] = useState<boolean>(false);
  const [autoOpenEnabled, setAutoOpenEnabled] = useState<boolean>(() =>
    shouldAutoOpenWorkflowGuide(projectSlug)
  );

  useEffect(() => {
    if (open) {
      setSelectedStepId(evaluation.recommendedStepId);
      setShowIgnoreGroup(false);
      setAutoOpenEnabled(shouldAutoOpenWorkflowGuide(projectSlug));
    }
  }, [open, evaluation.recommendedStepId, projectSlug]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const {
    steps,
    audit,
    autopilotPlan,
    autopilotTasks,
    recommendedAutopilotCta,
    completedCount,
    totalSteps,
    readyForFinalRender,
  } = evaluation;
  const activeStepIdx = Math.max(
    0,
    steps.findIndex((s) => s.id === selectedStepId)
  );
  const activeStep = steps[activeStepIdx] || steps[0];
  const nextStep = activeStepIdx + 1 < steps.length ? steps[activeStepIdx + 1] : null;

  const handleToggleAutoOpen = (checked: boolean) => {
    setAutoOpenEnabled(checked);
    setAutoOpenWorkflowGuidePref(checked, projectSlug);
  };

  const handleGoToStep = () => {
    logAction('Sihirbaz', `Adım ${activeStep.stepNumber} açıldı: ${activeStep.shortTitle}`, {
      projectSlug: projectSlug || undefined,
      stepId: activeStep.id,
      status: activeStep.status,
    });
    onNavigateStep(activeStep);
  };

  const handleSkipToNext = () => {
    if (!nextStep) return;
    logAction(
      'Sihirbaz',
      `Adım ${activeStep.stepNumber} (${activeStep.shortTitle}) atlandı → Adım ${nextStep.stepNumber} (${nextStep.shortTitle})`,
      { projectSlug: projectSlug || undefined }
    );
    setSelectedStepId(nextStep.id);
  };

  const handleJumpSceneClick = (issue: QualityIssue) => {
    logAction('Sihirbaz', `Uyarıdan sahneye gidildi: ${issue.title}`, {
      projectSlug: projectSlug || undefined,
      sceneNumber: issue.orderNumber,
      sceneId: issue.sceneId,
      severity: issue.severity,
    });
    onJumpToScene(issue);
  };

  const colabIsLocal = activeStep.colabBadgeLabel.startsWith('🟢');
  const pendingIntakeCount = pendingMediaIntake?.pendingCount ?? 0;
  const effectiveOptionalCount = audit.counts.optional + (pendingIntakeCount > 0 ? 1 : 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Akıllı Üretim Sihirbazı"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#D99B26]/35 bg-[#D99B26]/10 text-[#D99B26]">
              <Compass className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-[#F1F5F9]">
                  🧭 Akıllı Üretim Sihirbazı
                </h2>
                {projectSlug && (
                  <span className="rounded border border-white/[0.09] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]">
                    {projectSlug}
                  </span>
                )}
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    readyForFinalRender
                      ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                      : autopilotTasks.length > 0
                        ? 'border border-[#D99B26]/45 bg-[#D99B26]/15 text-[#FDE68A]'
                        : 'border border-white/[0.08] bg-white/[0.04] text-[#94A3B8]'
                  }`}
                >
                  {readyForFinalRender
                    ? '✅ Final Render’a Tamamen Hazır!'
                    : autopilotTasks.length > 0
                      ? `🚀 ${autopilotTasks.length} otomatik görev bekliyor`
                      : `${completedCount}/${totalSteps} adım hazır`}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Mevcut dosyalarınız otomatik tanındı. İstediğiniz adıma serbestçe tıklayabilir veya hazır adımları atlayabilirsiniz.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setWarningGuideOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                warningGuideOpen
                  ? 'border-[#D99B26]/50 bg-[#D99B26]/15 text-[#FDE68A]'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-white/[0.2] hover:text-white'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Uyarı Kılavuzu</span>
              <span className="ml-0.5 flex items-center gap-1 font-mono text-[10px]">
                <span className={audit.counts.critical > 0 ? 'text-rose-300 font-bold' : 'text-[#64748B]'}>
                  🔴{audit.counts.critical}
                </span>
                <span className={effectiveOptionalCount > 0 ? 'text-amber-300' : 'text-[#64748B]'}>
                  🟡{effectiveOptionalCount}
                </span>
                <span className="text-emerald-300/80">🟢{audit.counts.ignore}</span>
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Sihirbazı kapat"
              className="rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* One-Click Autonomous Autopilot Recommendation Banner */}
          {autopilotTasks.length > 0 && onStartAutopilot && (
            <div className="flex flex-col gap-3 rounded-xl border border-[#D99B26]/45 bg-gradient-to-r from-[#D99B26]/15 via-[#1A2230] to-[#131924] p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#D99B26]/50 bg-[#D99B26]/20 px-2 py-0.5 text-[10px] font-bold text-[#FDE68A]">
                    👉 Önerilen Tek-Tık Aksiyon
                  </span>
                  {autopilotPlan.needsLlm ? (
                    <span className="rounded-full border border-violet-400/35 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200">
                      🟣 AI Küratör (Colab / Gemini)
                    </span>
                  ) : (
                    <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200">
                      🟢 Colab Gerekmez (Lokal)
                    </span>
                  )}
                </div>
                <p className="text-xs font-semibold text-[#F1F5F9]">
                  {autopilotPlan.summaryHeadline}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {autopilotTasks.map((task) => (
                    <span
                      key={task.id}
                      className="rounded border border-white/[0.1] bg-[#0B0F17]/80 px-2 py-0.5 font-mono text-[10px] text-[#CBD5E1]"
                    >
                      {task.unitLabel}
                    </span>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  logAction('Sihirbaz', 'Otonom Otopilot başlatıldı (Sihirbaz ana aksiyonu)', {
                    projectSlug: projectSlug || undefined,
                    autopilotTaskCount: autopilotTasks.length,
                  });
                  onStartAutopilot();
                }}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#D99B26] px-4 py-2.5 text-xs font-bold text-[#0B0F17] shadow-md transition-colors hover:bg-[#E8AF3C]"
              >
                <Rocket className="h-4 w-4" />
                <span>
                  {recommendedAutopilotCta ||
                    `🚀 Otopilotla Eksikleri Tamamla (${autopilotTasks.length} otomatik görev)`}
                </span>
              </button>
            </div>
          )}

          {/* Proactive Pending Media Intake Banner (ONLY when pendingCount > 0) */}
          {pendingIntakeCount > 0 && onAutoClassifyMediaIntake && (
            <div className="flex flex-col gap-2.5 rounded-xl border border-amber-400/35 bg-amber-950/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                    🟡 İsteğe Bağlı · Proaktif Öneri
                  </span>
                  <span className="text-xs font-semibold text-amber-100">
                    📦 <code className="rounded bg-black/30 px-1 py-0.5 font-mono text-[11px]">yeni_kategoriler/</code> klasöründe tasnif bekleyen {pendingIntakeCount} dosya var
                  </span>
                </div>
                <p className="text-[11px] text-[#CBD5E1]/90">
                  {pendingMediaIntake && pendingMediaIntake.aiArchiveCount > 0
                    ? `${pendingMediaIntake.aiArchiveCount} YZ arşivi, ${pendingMediaIntake.manualCount} manuel dosya`
                    : `${pendingIntakeCount} dosya`}{' '}
                  — yalnızca Hydrogen / Colab (qwen4) ile otomatik adlandırılıp ilgili kategoriye taşınır (izinsiz Flash kullanılmaz).
                </p>
                {lastMediaIntakeResult && (
                  <p className="text-[11px] text-amber-200/90">
                    {lastMediaIntakeResult.deferredLlmOffline
                      ? `⚠️ ${lastMediaIntakeResult.warningMessage || 'Hydrogen/Colab şu an kapalı; dosyalar güvenle beklemede bırakıldı.'}`
                      : `Son işlem: ${lastMediaIntakeResult.moved} taşındı, ${lastMediaIntakeResult.deduplicated} duplikat elendi, ${lastMediaIntakeResult.manualReviewNeeded} manuel incelemede.`}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={isClassifyingMediaIntake}
                onClick={onAutoClassifyMediaIntake}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isClassifyingMediaIntake ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-200" />
                    <span>Tasnif Ediliyor...</span>
                  </>
                ) : (
                  <>
                    <FolderSync className="h-3.5 w-3.5 text-amber-200" />
                    <span>🗂️ Otomatik Tasnif Et (Hydrogen/Qwen)</span>
                  </>
                )}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            {/* Left Sidebar: 5 Flexible Clickable Steps */}
            <nav aria-label="Üretim Adımları" className="space-y-1.5 md:col-span-5">
              {steps.map((step) => {
                const isSelected = step.id === activeStep.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setSelectedStepId(step.id)}
                    className={`w-full rounded-lg border p-3 text-left transition-all ${
                      isSelected
                        ? 'border-[#D99B26]/60 bg-[#1A2230] shadow-md'
                        : 'border-white/[0.07] bg-[#131924]/70 hover:border-white/[0.16] hover:bg-[#172030]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold ${
                            isSelected
                              ? 'bg-[#D99B26] text-[#0B0F17]'
                              : step.status === 'completed'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-white/[0.08] text-[#94A3B8]'
                          }`}
                        >
                          {step.stepNumber}
                        </span>
                        <span className="truncate text-xs font-semibold text-[#F1F5F9]">
                          {step.shortTitle}
                        </span>
                      </div>
                      <div className="shrink-0">{renderStatusBadge(step.status)}</div>
                    </div>
                    <p className="mt-1.5 line-clamp-2 pl-7 text-[11px] leading-relaxed text-[#94A3B8]">
                      {step.summary}
                    </p>
                  </button>
                );
              })}
            </nav>

            {/* Right Main Panel: Selected Step Details */}
            <div className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#131924] p-4 sm:p-5 md:col-span-7">
              <div className="space-y-4">
                {/* Step Title & Status */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#D99B26]">
                        Adım {activeStep.stepNumber} / {totalSteps}
                      </span>
                      {renderStatusBadge(activeStep.status)}
                    </div>
                    <h3 className="mt-1 font-display text-lg font-semibold text-[#F1F5F9]">
                      {activeStep.title}
                    </h3>
                  </div>
                </div>

                {/* Plain Turkish description */}
                <div className="rounded-lg border border-white/[0.06] bg-[#0B0F17]/80 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                    Bu adımda ne yapılır?
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">
                    {activeStep.description}
                  </p>
                </div>

                {/* Colab Status Badge */}
                <div
                  className={`rounded-lg border px-3 py-2.5 ${
                    colabIsLocal
                      ? 'border-emerald-500/25 bg-emerald-500/[0.07]'
                      : 'border-violet-400/30 bg-violet-500/[0.08]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span
                      className={`text-xs font-semibold ${
                        colabIsLocal ? 'text-emerald-200' : 'text-violet-200'
                      }`}
                    >
                      {activeStep.colabBadgeLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#CBD5E1]/90">
                    {activeStep.colabNote}
                  </p>
                </div>

                {/* Current Project Status Box */}
                <div className="rounded-lg border border-white/[0.08] bg-[#0B0F17]/70 p-3.5 space-y-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#CBD5E1]">
                    Mevcut Proje Durumu
                  </p>

                  {activeStep.canSkip && activeStep.skipMessage && (
                    <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-200">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <span>{activeStep.skipMessage}</span>
                    </div>
                  )}

                  <p className="text-xs leading-relaxed text-[#E2E8F0]">{activeStep.summary}</p>

                  {activeStep.details.length > 0 && (
                    <ul className="space-y-1 border-t border-white/[0.06] pt-2 text-[11px] text-[#94A3B8]">
                      {activeStep.details.map((line, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#D99B26]" />
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-4">
                <button
                  type="button"
                  onClick={handleGoToStep}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] shadow-sm transition-colors hover:bg-[#E8AF3C]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{activeStep.targetNav.actionLabel}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>

                {nextStep && (
                  <button
                    type="button"
                    onClick={handleSkipToNext}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#1A2230] px-3 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.24] hover:bg-[#232D3F] hover:text-white"
                  >
                    <SkipForward className="h-3.5 w-3.5 text-[#94A3B8]" />
                    <span>⏭️ Bu Adımı Atla → {nextStep.shortTitle}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Collapsible 3-Level Warning & Drift Guide */}
          <div className="rounded-xl border border-white/[0.08] bg-[#131924]">
            <button
              type="button"
              onClick={() => setWarningGuideOpen((v) => !v)}
              className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-white/[0.02]"
            >
              <div className="flex items-center gap-2">
                {warningGuideOpen ? (
                  <ChevronDown className="h-4 w-4 text-[#D99B26]" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-[#94A3B8]" />
                )}
                <span className="text-xs font-semibold text-[#F1F5F9]">
                  📖 Uyarı &amp; Kayma Kılavuzu (Hangisi Önemli?)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                <span className="rounded border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-rose-200">
                  🔴 {audit.counts.critical} Kritik
                </span>
                <span className="rounded border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-amber-200">
                  🟡 {effectiveOptionalCount} İsteğe Bağlı
                </span>
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-200">
                  🟢 {audit.counts.ignore} Önemsiz (Normal)
                </span>
              </div>
            </button>

            {warningGuideOpen && (
              <div className="space-y-3 border-t border-white/[0.07] p-4">
                {/* 🔴 Critical Group */}
                <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-rose-200">
                      🔴 Kritik — Render öncesi düzeltilmeli ({audit.counts.critical})
                    </h4>
                  </div>
                  {audit.critical.length === 0 ? (
                    <p className="mt-1.5 text-[11px] text-emerald-300/90">
                      ✅ Kritik engel bulunmuyor. Eksik medya, render edilmemiş animasyon veya 1.5 sn üstü zaman kopması yok.
                    </p>
                  ) : (
                    <ul className="mt-2 max-h-52 space-y-2 overflow-y-auto pr-1">
                      {audit.critical.map((issue) => (
                        <li
                          key={issue.id}
                          className="flex flex-col gap-1.5 rounded-md border border-rose-500/20 bg-[#0B0F17]/80 p-2.5 sm:flex-row sm:items-start sm:justify-between"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-medium text-rose-200">{issue.title}</p>
                            <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                              {issue.explanation}
                            </p>
                            <p className="text-[11px] text-rose-300/90">👉 {issue.actionHint}</p>
                          </div>
                          {typeof issue.orderNumber === 'number' && (
                            <button
                              type="button"
                              onClick={() => handleJumpSceneClick(issue)}
                              className="inline-flex shrink-0 items-center gap-1 self-start rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-100 transition-colors hover:bg-rose-500/30"
                            >
                              <span>Sahneye Git (#{issue.orderNumber})</span>
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* 🟡 Optional Group */}
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-3">
                  <h4 className="text-xs font-semibold text-amber-200">
                    🟡 İsteğe Bağlı — Geçilebilir, yapılırsa kalite artar ({effectiveOptionalCount})
                  </h4>
                  {audit.optional.length === 0 && pendingIntakeCount === 0 ? (
                    <p className="mt-1.5 text-[11px] text-[#94A3B8]">
                      İsteğe bağlı iyileştirme uyarısı yok (kısa stok video veya 0.6–1.5 sn orta kayma bulunmadı).
                    </p>
                  ) : (
                    <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1">
                      {pendingIntakeCount > 0 && onAutoClassifyMediaIntake && (
                        <li className="flex flex-col gap-1.5 rounded-md border border-amber-500/30 bg-[#0B0F17]/80 p-2.5 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-medium text-amber-200">
                              📦 yeni_kategoriler/ klasöründe tasnif bekleyen {pendingIntakeCount} dosya var
                            </p>
                            <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                              AI Küratörün bu medyaları anında bulabilmesi için Hydrogen / Colab qwen4 ile otomatik kategorilendirip temiz dosya adlarına dönüştürebilirsiniz.
                            </p>
                            {lastMediaIntakeResult?.warningMessage && (
                              <p className="text-[11px] text-amber-300/85">
                                💡 {lastMediaIntakeResult.warningMessage}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={isClassifyingMediaIntake}
                            onClick={onAutoClassifyMediaIntake}
                            className="inline-flex shrink-0 items-center gap-1 self-start rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 transition-colors hover:bg-amber-500/30 disabled:opacity-55"
                          >
                            {isClassifyingMediaIntake ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>Tasnif Ediliyor...</span>
                              </>
                            ) : (
                              <span>🗂️ Otomatik Tasnif Et (Hydrogen/Qwen)</span>
                            )}
                          </button>
                        </li>
                      )}
                      {audit.optional.map((issue) => (
                        <li
                          key={issue.id}
                          className="flex flex-col gap-1.5 rounded-md border border-amber-500/20 bg-[#0B0F17]/80 p-2.5 sm:flex-row sm:items-start sm:justify-between"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-medium text-amber-200">{issue.title}</p>
                            <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                              {issue.explanation}
                            </p>
                            <p className="text-[11px] text-amber-300/85">💡 {issue.actionHint}</p>
                          </div>
                          {typeof issue.orderNumber === 'number' && (
                            <button
                              type="button"
                              onClick={() => handleJumpSceneClick(issue)}
                              className="inline-flex shrink-0 items-center gap-1 self-start rounded-md border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 transition-colors hover:bg-amber-500/30"
                            >
                              <span>Sahneye Git (#{issue.orderNumber})</span>
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* 🟢 Ignore / Normal Group (Collapsed by default so it doesn't intimidate the user) */}
                <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/10">
                  <button
                    type="button"
                    onClick={() => setShowIgnoreGroup((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-semibold text-emerald-200 hover:bg-white/[0.02]"
                  >
                    <span className="flex items-center gap-1.5">
                      {showIgnoreGroup ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      <span>
                        🟢 Önemsiz / Normal — İşlem gerekmez ({audit.counts.ignore})
                      </span>
                    </span>
                    <span className="text-[11px] font-normal text-emerald-300/80">
                      {showIgnoreGroup ? 'Gizle' : 'Merak ediyorsanız açın'}
                    </span>
                  </button>

                  {showIgnoreGroup && (
                    <div className="border-t border-emerald-500/15 p-3">
                      {audit.ignore.length === 0 ? (
                        <p className="text-[11px] text-[#94A3B8]">
                          ≤ 0.6 sn Deepgram nefes/cümle kayması veya kilitli bölüm başlığı yuvarlaması tespit edilmedi; bu tür küçük farklar tamamen normaldir ve işlem gerektirmez.
                        </p>
                      ) : (
                        <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                          {audit.ignore.map((issue) => (
                            <li
                              key={issue.id}
                              className="rounded border border-emerald-500/15 bg-[#0B0F17]/60 px-2.5 py-1.5"
                            >
                              <p className="font-medium text-emerald-200">{issue.title}</p>
                              <p className="text-[#94A3B8]">{issue.explanation}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#131924] px-5 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#94A3B8] select-none hover:text-[#CBD5E1]">
            <input
              type="checkbox"
              checked={autoOpenEnabled}
              onChange={(e) => handleToggleAutoOpen(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-white/20 bg-[#0B0F17] accent-[#D99B26]"
            />
            <span>Bu proje açıldığında otomatik göster</span>
          </label>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.22] hover:text-white"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
};
