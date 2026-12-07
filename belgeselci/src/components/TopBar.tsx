import React, { useEffect, useState } from 'react';
import { RotateCcw, RefreshCw, Settings, Film, FileText, Volume2, VolumeX, Check, X } from 'lucide-react';
import { WizardStep } from '../types/editor';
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
  workflowReadyForRender?: boolean;
  onOpenWorkflowGuide?: () => void;
  onSelectStep: (step: WizardStep) => void;
  onSelectTranscribeView: () => void;
  onOpenSettings: () => void;
  onResetPlanAndMedia: () => void;
  onResetSession: () => void;
}

const STEPS: Array<{ step: WizardStep; num: string; label: string }> = [
  { step: 1, num: '01', label: 'Ses & Görseller' },
  { step: 2, num: '02', label: 'Zaman Çizelgesi' },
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
  workflowReadyForRender = false,
  onOpenWorkflowGuide,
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
      window.setTimeout(() => setBugCopyState('idle'), 2600);
    }
  };

  const handleClearErrorBadge = (e: React.MouseEvent) => {
    e.stopPropagation();
    void clearServerErrorBadge();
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
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6">
        <div className="flex h-14 items-center justify-between gap-4">
          {/* Left: Minimalist Wordmark */}
          <div className="flex shrink-0 items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 text-[#D99B26]">
              <Film className="h-4 w-4" />
            </div>
            <span className="whitespace-nowrap font-display text-lg font-medium tracking-tight text-[#F1F5F9]">
              Belgesel Kurgu Asistanı
            </span>
          </div>

          {/* Center: 3-step editor navigation + separate standalone Transkript tool (desktop) */}
          <nav aria-label="Ana Gezinme" className="hidden items-center gap-1 md:flex">
            {STEPS.map((item, idx) => {
              const active = activeView === 'editor' && activeStep === item.step;
              const enabled = isStepClickable(item.step);
              return (
                <React.Fragment key={item.step}>
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => enabled && onSelectStep(item.step)}
                    className={`flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${
                      active
                        ? 'bg-[#1A2230] font-medium text-[#F1F5F9]'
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
                    <span className="mx-0.5 h-px w-3 bg-white/[0.08]" aria-hidden="true" />
                  )}
                </React.Fragment>
              );
            })}

            <span className="mx-2 h-4 w-px bg-white/[0.12]" aria-hidden="true" />

            <button
              type="button"
              onClick={onSelectTranscribeView}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${
                isTranscribeActive
                  ? 'bg-[#1A2230] font-medium text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9]'
              }`}
            >
              <FileText
                className={`h-3.5 w-3.5 ${isTranscribeActive ? 'text-[#D99B26]' : 'text-[#64748B]'}`}
              />
              <span>Transkript &amp; Plan</span>
            </button>
          </nav>

          {/* Right: Quiet Actions */}
          <div className="flex shrink-0 items-center gap-2">
            {hasAnyData && (
              <>
                <button
                  type="button"
                  onClick={onResetPlanAndMedia}
                  title="Sadece Sahne Planı, Zaman Çizelgesi ve proje medyalarını sıfırla — Transkript, Bölüm Başlıkları, Seçme Altyazı, Ayarlar ve Kendi Arşivim korunur"
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-400/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:border-amber-400/50 hover:bg-amber-500/15 hover:text-amber-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">♻️ Plan &amp; Medyayı Sıfırla</span>
                </button>
                <button
                  type="button"
                  onClick={onResetSession}
                  title="Tüm çalışma verilerini (Transkript, Plan, Başlıklar, Kurgu) temizle — stil ve renk ayarlarınız korunur"
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-transparent px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Her Şeyi Temizle</span>
                </button>
              </>
            )}
            {onOpenWorkflowGuide && (
              <button
                type="button"
                onClick={onOpenWorkflowGuide}
                title={
                  workflowCriticalCount > 0
                    ? `Akıllı Üretim Rehberi — ${workflowCriticalCount} kritik engel var`
                    : workflowReadyForRender
                      ? 'Akıllı Üretim Rehberi — Proje Final Render için hazır!'
                      : 'Akıllı Üretim Sihirbazı ve 3 Seviyeli Uyarı Kılavuzu'
                }
                className={`relative flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  workflowCriticalCount > 0
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-100 hover:border-rose-400/60 hover:bg-rose-500/20'
                    : workflowReadyForRender
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:border-emerald-400/55 hover:bg-emerald-500/20'
                      : 'border-[#D99B26]/35 bg-[#D99B26]/10 text-[#FDE68A] hover:border-[#D99B26]/55 hover:bg-[#D99B26]/20'
                }`}
              >
                <span aria-hidden="true">🧭</span>
                <span className="hidden xl:inline">Üretim Rehberi</span>
                {workflowCriticalCount > 0 ? (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                    {workflowCriticalCount > 99 ? '99+' : workflowCriticalCount}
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
            <div className="relative flex items-center">
              <button
                type="button"
                onClick={() => void handleCopyBugReport()}
                title={
                  errorCount > 0
                    ? `Bu oturumda ${errorCount} hata kaydedildi — son hataları ve 25 işlemi Markdown olarak kopyalamak için tıklayın`
                    : 'Son hataları ve son 25 işlemi kopyala-yapıştır Markdown bug raporu olarak panoya kopyala'
                }
                className={`relative flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  bugCopyState === 'copied'
                    ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                    : bugCopyState === 'failed'
                      ? 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                      : errorCount > 0
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:border-rose-400/60 hover:bg-rose-500/20'
                        : 'border-white/[0.08] bg-[#131924] text-[#94A3B8] hover:border-white/[0.16] hover:bg-[#1A2230] hover:text-[#F1F5F9]'
                } ${errorCount > 0 ? 'rounded-r-none border-r-0' : ''}`}
              >
                {bugCopyState === 'copied' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="hidden sm:inline">Kopyalandı</span>
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">🐞</span>
                    <span className="hidden lg:inline">
                      {bugCopyState === 'failed' ? 'Kopyalanamadı' : 'Bug Raporu'}
                    </span>
                  </>
                )}
                {errorCount > 0 && bugCopyState !== 'copied' && (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white shadow-sm">
                    {errorCount > 99 ? '99+' : errorCount}
                  </span>
                )}
              </button>
              {errorCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearErrorBadge}
                  aria-label="Hata sayacını sıfırla"
                  title="Hata rozeti sayacını sıfırla"
                  className="flex h-[30px] items-center justify-center rounded-r-md border border-rose-500/40 bg-rose-500/10 px-1.5 text-rose-300 transition-colors hover:bg-rose-500/25 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={soundEnabled ? 'Sesli bildirimleri kapat' : 'Sesli bildirimleri aç'}
              title={
                soundEnabled
                  ? 'Sesli bildirimler açık (kapatmak için tıklayın)'
                  : 'Sesli bildirimler kapalı (açmak için tıklayın)'
              }
              className={`flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                soundEnabled
                  ? 'border-[#D99B26]/35 bg-[#D99B26]/10 text-[#FDE68A] hover:bg-[#D99B26]/20'
                  : 'border-white/[0.08] bg-[#131924] text-[#64748B] hover:border-white/[0.16] hover:text-[#CBD5E1]'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-[#D99B26]" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-[#64748B]" />
              )}
              <span className="hidden lg:inline">{soundEnabled ? '🔊' : '🔇'}</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.08] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.16] hover:bg-[#1A2230] hover:text-[#F1F5F9]"
            >
              <Settings className="h-3.5 w-3.5 text-[#94A3B8]" />
              <span>Ayarlar</span>
            </button>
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
          <button
            type="button"
            onClick={onSelectTranscribeView}
            className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors ${
              isTranscribeActive
                ? 'bg-[#1A2230] font-medium text-[#F1F5F9]'
                : 'text-[#94A3B8]'
            }`}
          >
            <FileText className={`h-3 w-3 shrink-0 ${isTranscribeActive ? 'text-[#D99B26]' : ''}`} />
            <span className="truncate">Transkript &amp; Plan</span>
          </button>
        </nav>
      </div>
    </header>
  );
};
