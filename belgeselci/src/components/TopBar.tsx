import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  FileText,
  Film,
  Loader2,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { WizardStep } from '../types/editor';
import type { FinalRenderJobStatus } from '../services/editorApi';
import {
  isSoundNotificationsEnabled,
  playSuccessChime,
  setSoundNotificationsEnabled,
  subscribeNotificationPrefs,
} from '../utils/soundNotifier';
import {
  clearServerErrorBadge,
  copyTextToClipboard,
  fetchBugReportMarkdown,
  getClientErrorCount,
  subscribeErrorCount,
  syncServerErrorCount,
} from '../utils/clientLogger';

export type AppView = 'editor' | 'transcribe';

interface TopBarProps {
  activeView: AppView;
  activeStep: WizardStep;
  canAccessStep2: boolean;
  canAccessStep3: boolean;
  hasAnyData: boolean;
  projectSlug?: string;
  sceneCount?: number;
  workflowCriticalCount?: number;
  workflowAutopilotTaskCount?: number;
  workflowReadyForRender?: boolean;
  activeRenderJob?: FinalRenderJobStatus | null;
  onJumpToRender?: () => void;
  onOpenWorkflowGuide?: () => void;
  onOpenAssistant?: () => void;
  onSelectStep: (step: WizardStep) => void;
  onSelectTranscribeView: () => void;
  onOpenSettings: () => void;
  onResetPlanAndMedia: () => void;
  onResetSession: () => void;
}

const STEPS: Array<{ step: WizardStep; num: string; label: string }> = [
  { step: 1, num: '01', label: 'Başlat' },
  { step: 2, num: '02', label: 'Stüdyo' },
  { step: 3, num: '03', label: 'Dışa Aktar' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  activeStep,
  canAccessStep2,
  canAccessStep3,
  hasAnyData,
  projectSlug,
  sceneCount,
  workflowCriticalCount = 0,
  workflowAutopilotTaskCount = 0,
  workflowReadyForRender = false,
  activeRenderJob = null,
  onJumpToRender,
  onOpenWorkflowGuide,
  onOpenAssistant,
  onSelectStep,
  onSelectTranscribeView,
  onOpenSettings,
  onResetPlanAndMedia,
  onResetSession,
}) => {
  const isStepClickable = (step: WizardStep) => {
    if (step === 1) return true;
    if (step === 2) return canAccessStep2;
    return canAccessStep3;
  };

  const isTranscribeActive = activeView === 'transcribe';
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isSoundNotificationsEnabled());
  const [errorCount, setErrorCount] = useState<number>(() => getClientErrorCount());
  const [bugCopyState, setBugCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return subscribeNotificationPrefs(() => {
      setSoundEnabled(isSoundNotificationsEnabled());
    });
  }, []);

  useEffect(() => {
    const unsub = subscribeErrorCount(setErrorCount);
    void syncServerErrorCount();
    const onFocus = () => {
      void syncServerErrorCount();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsub();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const handleCopyBugReport = async () => {
    if (bugCopyState === 'copying') return;
    setBugCopyState('copying');
    try {
      const md = await fetchBugReportMarkdown({
        projectSlug,
        sceneCount,
        activeView,
        activeStep,
      });
      const ok = await copyTextToClipboard(md);
      setBugCopyState(ok ? 'copied' : 'failed');
    } catch {
      setBugCopyState('failed');
    } finally {
      window.setTimeout(() => setBugCopyState('idle'), 2400);
    }
  };

  const handleClearErrorBadge = () => {
    void clearServerErrorBadge();
    setMenuOpen(false);
  };

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundNotificationsEnabled(next);
    setSoundEnabled(next);
    if (next) {
      playSuccessChime(true);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0B0F17]/95 backdrop-blur-md">
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6">
        <div className="flex h-14 flex-nowrap items-center justify-between gap-3">
          {/* Left: Compact Logo + 3 Core Step Tabs */}
          <div className="flex min-w-0 flex-nowrap items-center gap-3">
            <button
              type="button"
              onClick={() => onSelectStep(canAccessStep2 ? 2 : 1)}
              title={canAccessStep2 ? 'Stüdyo ekranına dön' : 'Başlangıç ekranına dön'}
              className="flex shrink-0 items-center gap-2 rounded-md text-left focus:outline-none"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 text-[#D99B26]">
                <Film className="h-4 w-4" />
              </div>
              <span className="whitespace-nowrap font-display text-base font-medium tracking-tight text-[#F1F5F9]">
                Belgesel Stüdyosu
              </span>
            </button>

            <span className="hidden h-4 w-px shrink-0 bg-white/[0.1] md:inline-block" aria-hidden="true" />

            <nav aria-label="Ana Gezinme" className="hidden flex-nowrap items-center gap-1 md:flex">
              {STEPS.map((item, idx) => {
                const active = activeView === 'editor' && activeStep === item.step;
                const enabled = isStepClickable(item.step);
                const stepTitle = !enabled
                  ? `${item.num} ${item.label} — Önce bir sahne planı oluşturun`
                  : item.step === 1
                    ? '01 Başlat — Ses yükleme, Senaryo Mimarı ve ön hazırlık'
                    : item.step === 2
                      ? '02 Stüdyo — Zaman çizelgesi, medya ve animasyon düzenleme'
                      : '03 Dışa Aktar — Final 1080p render, ses miksajı ve yayın paketi';
                return (
                  <React.Fragment key={item.step}>
                    <button
                      type="button"
                      disabled={!enabled}
                      title={stepTitle}
                      onClick={() => enabled && onSelectStep(item.step)}
                      className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm transition-colors ${
                        active
                          ? 'bg-[#1A2230] font-medium text-[#F1F5F9] ring-1 ring-white/[0.08]'
                          : enabled
                            ? 'text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9]'
                            : 'cursor-not-allowed text-[#475569]'
                      }`}
                    >
                      <span
                        className={`font-mono text-xs tabular-nums ${
                          active ? 'text-[#D99B26]' : enabled ? 'text-[#64748B]' : 'text-[#334155]'
                        }`}
                      >
                        {item.num}
                      </span>
                      <span>{item.label}</span>
                    </button>
                    {idx < STEPS.length - 1 && (
                      <span className="mx-0.5 h-px w-2.5 shrink-0 bg-white/[0.08]" aria-hidden="true" />
                    )}
                  </React.Fragment>
                );
              })}
              {isTranscribeActive && (
                <span className="ml-1.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#D99B26]/35 bg-[#D99B26]/10 px-2 py-0.5 text-[11px] font-medium text-[#FDE68A]">
                  <FileText className="h-3 w-3" />
                  Transkript &amp; Plan
                </span>
              )}
            </nav>
          </div>

          {/* Right: Compact Controls (Canlı Render, Asistan, Rehber, Bug, Sound, Menü) */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5 sm:gap-2">
            {/* 🎬 Live Global Render Indicator (Running or Paused — visible on every page) */}
            {activeRenderJob &&
              (activeRenderJob.status === 'running' || activeRenderJob.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => (onJumpToRender ? onJumpToRender() : onSelectStep(3))}
                  title={
                    activeRenderJob.status === 'running'
                      ? `${activeRenderJob.phaseLabel || activeRenderJob.currentStage} — 03 Dışa Aktar ekranına dönmek için tıklayın`
                      : `${activeRenderJob.currentStage} — Kaldığı yerden devam etmek için 03 Dışa Aktar ekranına gidin`
                  }
                  className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-semibold transition-colors ${
                    activeRenderJob.status === 'running'
                      ? 'border-[#D99B26]/55 bg-[#D99B26]/18 text-[#FDE68A] hover:border-[#D99B26]/80 hover:bg-[#D99B26]/28'
                      : 'border-amber-400/45 bg-amber-500/12 text-amber-200 hover:border-amber-300/70 hover:bg-amber-500/20'
                  }`}
                >
                  {activeRenderJob.status === 'running' ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                      <span className="font-mono tabular-nums">
                        🎬 Render %{Math.round(Number(activeRenderJob.progressPct || 0))}
                      </span>
                    </>
                  ) : (
                    <span className="font-mono tabular-nums">
                      ⏸️ Render Duraklatıldı (%{Math.round(Number(activeRenderJob.progressPct || 0))})
                    </span>
                  )}
                </button>
              )}

            {/* ✨ Asistan (Ctrl+K) */}
            {onOpenAssistant && (
              <button
                type="button"
                onClick={onOpenAssistant}
                title="Yönetmen Komut Asistanı (Ctrl+K)"
                className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D99B26]/35 bg-[#D99B26]/10 px-2.5 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20"
              >
                <span aria-hidden="true">✨</span>
                <span>Asistan</span>
                <kbd className="hidden rounded border border-[#D99B26]/30 bg-[#0B0F17]/70 px-1 py-0.5 font-mono text-[10px] leading-none text-[#FDE68A]/85 sm:inline-block">
                  Ctrl+K
                </kbd>
              </button>
            )}

            {/* 1. 🧭 Rehber */}
            {onOpenWorkflowGuide && (
              <button
                type="button"
                onClick={onOpenWorkflowGuide}
                title={
                  workflowCriticalCount > 0
                    ? `Üretim Rehberi — ${workflowCriticalCount} kritik eksik var`
                    : workflowAutopilotTaskCount > 0
                      ? `Üretim Rehberi — ${workflowAutopilotTaskCount} otomatik otopilot görevi bekliyor`
                      : workflowReadyForRender
                        ? 'Üretim Rehberi — Proje Final Render için tamamen hazır!'
                        : 'Akıllı Üretim Rehberini Aç'
                }
                className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  workflowCriticalCount > 0
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-100 hover:border-rose-400/60 hover:bg-rose-500/20'
                    : workflowAutopilotTaskCount > 0
                      ? 'border-[#D99B26]/45 bg-[#D99B26]/12 text-[#FDE68A] hover:border-[#D99B26]/65 hover:bg-[#D99B26]/20'
                      : workflowReadyForRender
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:border-emerald-400/55 hover:bg-emerald-500/20'
                        : 'border-[#D99B26]/35 bg-[#D99B26]/10 text-[#FDE68A] hover:border-[#D99B26]/55 hover:bg-[#D99B26]/20'
                }`}
              >
                <span aria-hidden="true">🧭</span>
                <span>Rehber</span>
                {workflowCriticalCount > 0 ? (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                    {workflowCriticalCount > 99 ? '99+' : workflowCriticalCount}
                  </span>
                ) : workflowAutopilotTaskCount > 0 ? (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#D99B26] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[#0B0F17]">
                    {workflowAutopilotTaskCount}
                  </span>
                ) : (
                  <span
                    className={`h-2 w-2 rounded-full ${
                      workflowReadyForRender ? 'bg-emerald-400' : 'bg-sky-400'
                    }`}
                  />
                )}
              </button>
            )}

            {/* 2. 🐞 Bug Report (compact icon + optional small red badge) */}
            <button
              type="button"
              onClick={() => void handleCopyBugReport()}
              aria-label="Bug Raporu Kopyala"
              title={
                bugCopyState === 'copied'
                  ? 'Bug raporu panoya kopyalandı'
                  : errorCount > 0
                    ? `Bu oturumda ${errorCount} hata kaydedildi — Bug Raporunu Markdown olarak kopyalamak için tıklayın`
                    : 'Bug Raporunu panoya kopyala'
              }
              className={`relative flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors ${
                bugCopyState === 'copied'
                  ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                  : bugCopyState === 'failed'
                    ? 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                    : errorCount > 0
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:border-rose-400/60 hover:bg-rose-500/20'
                      : 'border-white/[0.08] bg-[#131924] text-[#94A3B8] hover:border-white/[0.16] hover:bg-[#1A2230] hover:text-[#F1F5F9]'
              }`}
            >
              {bugCopyState === 'copied' ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <span aria-hidden="true" className={errorCount > 0 ? '' : 'opacity-75'}>
                  🐞
                </span>
              )}
              {errorCount > 0 && bugCopyState !== 'copied' && (
                <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                  {errorCount > 99 ? '99+' : errorCount}
                </span>
              )}
            </button>

            {/* 3. Audio Notification Icon */}
            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={soundEnabled ? 'Sesli bildirimleri kapat' : 'Sesli bildirimleri aç'}
              title={
                soundEnabled
                  ? 'Sesli bildirimler açık (kapatmak için tıklayın)'
                  : 'Sesli bildirimler kapalı (açmak için tıklayın)'
              }
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
                soundEnabled
                  ? 'border-[#D99B26]/35 bg-[#D99B26]/10 text-[#D99B26] hover:bg-[#D99B26]/20'
                  : 'border-white/[0.08] bg-[#131924] text-[#64748B] hover:border-white/[0.16] hover:text-[#CBD5E1]'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
            </button>

            {/* 4. ⚙️ Menü / Ayarlar Dropdown */}
            <div ref={menuContainerRef} className="relative shrink-0">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title="Ayarlar, Transkript & Plan ve Proje Sıfırlama Menüsü"
                onClick={() => setMenuOpen((v) => !v)}
                className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  menuOpen || isTranscribeActive
                    ? 'border-[#D99B26]/45 bg-[#1A2230] text-[#F1F5F9]'
                    : 'border-white/[0.08] bg-[#131924] text-[#CBD5E1] hover:border-white/[0.16] hover:bg-[#1A2230] hover:text-[#F1F5F9]'
                }`}
              >
                <Settings className="h-3.5 w-3.5 text-[#94A3B8]" />
                <span>Menü</span>
                <ChevronDown
                  className={`h-3 w-3 text-[#64748B] transition-transform ${menuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-64 origin-top-right overflow-hidden rounded-xl border border-white/[0.1] bg-[#111722] p-1.5 shadow-2xl shadow-black/60 ring-1 ring-black/40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenSettings();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-white/[0.06]"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[#D99B26]" />
                    <div className="min-w-0 flex-1">
                      <p>Ayarlar</p>
                      <p className="text-[10px] font-normal text-[#64748B]">
                        API, LLM, sahne oranları ve arşiv
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onSelectTranscribeView();
                    }}
                    className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                      isTranscribeActive
                        ? 'bg-[#D99B26]/15 text-[#FDE68A]'
                        : 'text-[#E2E8F0] hover:bg-white/[0.06]'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5 text-[#D99B26]" />
                    <div className="min-w-0 flex-1">
                      <p>Transkript &amp; Plan</p>
                      <p className="text-[10px] font-normal text-[#64748B]">
                        Ön hazırlık, transkript ve hibrit plan
                      </p>
                    </div>
                    {isTranscribeActive && (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-[#D99B26]" />
                    )}
                  </button>

                  <a
                    href="/docs/kullanim-kilavuzu"
                    target="_blank"
                    rel="noopener noreferrer"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-white/[0.06] hover:text-[#FDE68A]"
                  >
                    <span className="text-sm leading-none" aria-hidden="true">
                      📖
                    </span>
                    <div className="min-w-0 flex-1">
                      <p>Görsel Kullanım Kılavuzu</p>
                      <p className="text-[10px] font-normal text-[#64748B]">
                        Resimli, çevrimdışı 8 adımlı rehber
                      </p>
                    </div>
                  </a>

                  <div className="my-1.5 border-t border-white/[0.07]" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={errorCount === 0}
                    onClick={handleClearErrorBadge}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true">🐞</span>
                      <span>Hata Sayacını Sıfırla</span>
                    </span>
                    {errorCount > 0 && (
                      <span className="rounded-full bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                        {errorCount}
                      </span>
                    )}
                  </button>

                  {hasAnyData && (
                    <>
                      <div className="my-1.5 border-t border-white/[0.07]" />
                      <p className="px-3 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                        Proje Sıfırlama
                      </p>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onResetPlanAndMedia();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/12"
                      >
                        <RefreshCw className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span>Plan &amp; Medyayı Sıfırla</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onResetSession();
                        }}
                        className="mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/12"
                      >
                        <RotateCcw className="h-3.5 w-3.5 shrink-0 text-rose-300" />
                        <span>Her Şeyi Temizle</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile Navigation Bar */}
        <nav
          aria-label="Ana Gezinme Mobil"
          className="flex items-center justify-between gap-1 border-t border-white/[0.05] py-2 md:hidden"
        >
          {STEPS.map((item) => {
            const active = activeView === 'editor' && activeStep === item.step;
            const enabled = isStepClickable(item.step);
            return (
              <button
                key={item.step}
                type="button"
                disabled={!enabled}
                onClick={() => enabled && onSelectStep(item.step)}
                className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors ${
                  active
                    ? 'bg-[#1A2230] font-medium text-[#F1F5F9]'
                    : enabled
                      ? 'text-[#94A3B8]'
                      : 'cursor-not-allowed text-[#475569]'
                }`}
              >
                <span className={`font-mono tabular-nums ${active ? 'text-[#D99B26]' : ''}`}>
                  {item.num}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
};
