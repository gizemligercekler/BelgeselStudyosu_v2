import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  FileText,
  Film,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { WizardStep } from '../types/editor';
import {
  listProjects,
  type FinalRenderJobStatus,
  type ProjectSummaryItem,
} from '../services/editorApi';
import { formatMMSS } from '../utils/timelineMath';
import { sanitizeSlugClient } from '../utils/sceneMediaMeta';
import {
  getDesktopNotificationPermission,
  isDesktopNotificationsEnabled,
  isSoundNotificationsEnabled,
  playSuccessChime,
  setDesktopNotificationsEnabled,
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

export type AppView = 'editor' | 'transcribe' | 'archive';

export interface ArchiveBackgroundStatus {
  active: boolean;
  label?: string;
  percent?: number;
}

interface TopBarProps {
  activeView: AppView;
  activeStep: WizardStep;
  canAccessStep2: boolean;
  canAccessStep3: boolean;
  hasAnyData: boolean;
  projectSlug?: string;
  sceneCount?: number;
  isSwitchingProject?: boolean;
  projectsRefreshNonce?: number;
  activeRenderJob?: FinalRenderJobStatus | null;
  archiveBackgroundStatus?: ArchiveBackgroundStatus | null;
  onSwitchProject?: (targetSlug: string) => void;
  onStartNewProject?: (projectTitle: string) => void;
  onJumpToRender?: () => void;
  onOpenManual?: () => void;
  onOpenArchive?: () => void;
  onOpenAssistant?: () => void;
  onSelectStep: (step: WizardStep) => void;
  onSelectTranscribeView: () => void;
  onOpenSettings: () => void;
  onResetPlanAndMedia: () => void;
  onResetSession: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  undoCount?: number;
  redoCount?: number;
  onUndo?: () => void;
  onRedo?: () => void;
}

function formatSlugFallbackName(slug?: string): string {
  const clean = (slug || '').trim();
  if (!clean) return 'Proje Seç';
  const words = clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toLocaleUpperCase('tr-TR') + part.slice(1));
  return words.length > 0 ? words.join(' ') : clean;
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
  isSwitchingProject = false,
  projectsRefreshNonce = 0,
  activeRenderJob = null,
  archiveBackgroundStatus = null,
  onSwitchProject,
  onStartNewProject,
  onJumpToRender,
  onOpenManual,
  onOpenArchive,
  onOpenAssistant,
  onSelectStep,
  onSelectTranscribeView,
  onOpenSettings,
  onResetPlanAndMedia,
  onResetSession,
  canUndo = false,
  canRedo = false,
  undoCount = 0,
  redoCount = 0,
  onUndo,
  onRedo,
}) => {
  const isStepClickable = (step: WizardStep) => {
    if (step === 1) return true;
    if (step === 2) return canAccessStep2;
    return canAccessStep3;
  };

  const isTranscribeActive = activeView === 'transcribe';
  const isArchiveActive = activeView === 'archive';
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isSoundNotificationsEnabled());
  const [desktopNotifyEnabled, setDesktopNotifyEnabled] = useState<boolean>(() =>
    isDesktopNotificationsEnabled()
  );
  const [desktopNotifyPerm, setDesktopNotifyPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getDesktopNotificationPermission()
  );
  const [errorCount, setErrorCount] = useState<number>(() => getClientErrorCount());
  const [bugCopyState, setBugCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const [projectsMenuOpen, setProjectsMenuOpen] = useState(false);
  const [projectsList, setProjectsList] = useState<ProjectSummaryItem[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [newProjectError, setNewProjectError] = useState<string | null>(null);
  const projectsContainerRef = useRef<HTMLDivElement | null>(null);
  const newProjectInputRef = useRef<HTMLInputElement | null>(null);

  const refreshProjectsList = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) {
      setIsLoadingProjects(true);
      setProjectsError(null);
    }
    try {
      const items = await listProjects();
      setProjectsList(items);
      if (!opts?.silent) setProjectsError(null);
    } catch (err) {
      if (!opts?.silent) {
        setProjectsError(err instanceof Error ? err.message : 'Projeler listelenemedi.');
      }
    } finally {
      if (!opts?.silent) setIsLoadingProjects(false);
    }
  }, []);

  const hasProjectActions = Boolean(onSwitchProject || onStartNewProject);

  useEffect(() => {
    if (!hasProjectActions) return;
    void refreshProjectsList({ silent: true });
  }, [projectSlug, projectsRefreshNonce, hasProjectActions, refreshProjectsList]);

  useEffect(() => {
    if (!projectsMenuOpen) return;
    void refreshProjectsList();
    const onPointerDown = (e: MouseEvent) => {
      if (projectsContainerRef.current && !projectsContainerRef.current.contains(e.target as Node)) {
        setProjectsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjectsMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [projectsMenuOpen, refreshProjectsList]);

  const activeProjectDisplayName = useMemo(() => {
    const clean = (projectSlug || '').trim();
    if (!clean) return 'Proje Seç';
    const found = projectsList.find((p) => p.projectSlug === clean);
    return found?.displayName || formatSlugFallbackName(clean);
  }, [projectSlug, projectsList]);

  const trimmedNewProjectTitle = newProjectTitle.trim();
  const previewNewProjectSlug = useMemo(
    () => (trimmedNewProjectTitle ? sanitizeSlugClient(trimmedNewProjectTitle) : ''),
    [trimmedNewProjectTitle]
  );

  const handleCloseNewProjectModal = useCallback(() => {
    setNewProjectModalOpen(false);
    setNewProjectTitle('');
    setNewProjectError(null);
  }, []);

  useEffect(() => {
    if (!newProjectModalOpen) return;
    const focusTimer = window.setTimeout(() => {
      newProjectInputRef.current?.focus();
    }, 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseNewProjectModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [newProjectModalOpen, handleCloseNewProjectModal]);

  const handleOpenNewProjectModal = () => {
    if (!onStartNewProject || isSwitchingProject) return;
    setProjectsMenuOpen(false);
    setNewProjectTitle('');
    setNewProjectError(null);
    setNewProjectModalOpen(true);
  };

  const handleSubmitNewProject = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!onStartNewProject || isSwitchingProject) return;
    const cleanName = newProjectTitle.trim();
    if (!cleanName) {
      setNewProjectError('Lütfen yeni belgesel için bir proje adı girin (ör. baal_belgeseli).');
      newProjectInputRef.current?.focus();
      return;
    }
    setNewProjectError(null);
    setNewProjectTitle('');
    setNewProjectModalOpen(false);
    onStartNewProject(cleanName);
  };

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

  const handleToggleDesktopNotify = async () => {
    const next = !desktopNotifyEnabled;
    const res = await setDesktopNotificationsEnabled(next);
    setDesktopNotifyEnabled(res.enabled);
    setDesktopNotifyPerm(res.permission);
  };

  return (
    <>
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#0B0F17]/95 backdrop-blur-md">
      <div className="mx-auto w-full max-w-[1680px] px-4 xl:px-6">
        <div className="flex h-14 flex-nowrap items-center justify-between gap-2 lg:gap-3">
          {/* Left: Compact Logo + 3 Core Step Tabs + Truncating Project Switcher + 📖 Kılavuz */}
          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 lg:gap-2.5">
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

            <nav aria-label="Ana Gezinme" className="hidden shrink-0 flex-nowrap items-center gap-1 md:flex">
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
                      className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-sm transition-all lg:px-2.5 ${
                        active
                          ? 'border-white/20 bg-[#1A2230] font-medium text-[#F1F5F9] shadow-sm'
                          : enabled
                            ? 'cursor-pointer border-white/[0.12] bg-white/[0.04] text-[#CBD5E1] hover:border-white/25 hover:bg-white/[0.10] hover:text-[#F1F5F9] active:scale-[0.98]'
                            : 'cursor-not-allowed border-transparent bg-transparent text-[#475569]'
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
                      <span className="mx-0.5 h-px w-2 shrink-0 bg-white/[0.08]" aria-hidden="true" />
                    )}
                  </React.Fragment>
                );
              })}
              {isTranscribeActive && (
                <span className="ml-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#D99B26]/35 bg-[#D99B26]/10 px-2 py-0.5 text-[11px] font-medium text-[#FDE68A]">
                  <FileText className="h-3 w-3" />
                  Transkript &amp; Plan
                </span>
              )}
            </nav>

            {/* Compact Multi-Project Switcher Pill (min-w-0 + truncate so it never collides with right controls) */}
            {(onSwitchProject || onStartNewProject) && (
              <>
                <span className="hidden h-4 w-px shrink-0 bg-white/[0.1] sm:inline-block" aria-hidden="true" />
                <div ref={projectsContainerRef} className="relative min-w-0 shrink">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={projectsMenuOpen}
                    disabled={isSwitchingProject}
                    title={
                      projectSlug
                        ? `Aktif proje: ${activeProjectDisplayName} (${projectSlug}) — Proje değiştirmek veya yeni proje başlatmak için tıklayın`
                        : 'Proje seç veya yeni proje başlat'
                    }
                    onClick={() => {
                      setMenuOpen(false);
                      setProjectsMenuOpen((v) => !v);
                    }}
                    className={`flex h-8 w-full max-w-[150px] min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors lg:max-w-[210px] ${
                      projectsMenuOpen
                        ? 'border-[#D99B26]/55 bg-[#1A2230] text-[#FDE68A]'
                        : projectSlug
                          ? 'border-white/[0.12] bg-[#131924] text-[#E2E8F0] hover:border-[#D99B26]/40 hover:bg-[#1A2230] hover:text-[#F1F5F9]'
                          : 'border-[#D99B26]/35 bg-[#D99B26]/10 text-[#FDE68A] hover:border-[#D99B26]/60 hover:bg-[#D99B26]/18'
                    } disabled:cursor-wait disabled:opacity-70`}
                  >
                    {isSwitchingProject ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D99B26]" />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
                    )}
                    <span className="min-w-0 truncate">
                      {isSwitchingProject ? 'Yükleniyor...' : activeProjectDisplayName}
                    </span>
                    <ChevronDown
                      className={`h-3 w-3 shrink-0 text-[#64748B] transition-transform ${
                        projectsMenuOpen ? 'rotate-180 text-[#D99B26]' : ''
                      }`}
                    />
                  </button>

                  {projectsMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Projeler"
                      className="absolute left-0 mt-2 w-80 origin-top-left overflow-hidden rounded-xl border border-white/[0.1] bg-[#111722] p-2 shadow-2xl shadow-black/70 ring-1 ring-black/40"
                    >
                      {/* Top Action: + Yeni Proje Başlat (always prompts for a project name) */}
                      {onStartNewProject && (
                        <div className="pb-2">
                          <button
                            type="button"
                            role="menuitem"
                            disabled={isSwitchingProject}
                            onClick={handleOpenNewProjectModal}
                            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#D99B26]/45 bg-[#D99B26]/15 px-3 py-2 text-xs font-semibold text-[#FDE68A] transition-colors hover:border-[#D99B26]/70 hover:bg-[#D99B26]/25 disabled:opacity-50"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Yeni Proje Başlat</span>
                          </button>
                        </div>
                      )}

                      <div className="border-t border-white/[0.07] pt-2">
                        <div className="mb-1.5 flex items-center justify-between px-1.5">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                            Diskteki Projeler ({projectsList.length})
                          </span>
                          <button
                            type="button"
                            onClick={() => void refreshProjectsList()}
                            disabled={isLoadingProjects}
                            title="Proje listesini yenile"
                            className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98] disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${isLoadingProjects ? 'animate-spin text-[#D99B26]' : ''}`}
                            />
                          </button>
                        </div>

                        {isLoadingProjects && projectsList.length === 0 ? (
                          <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#94A3B8]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                            <span>Projeler taranıyor...</span>
                          </div>
                        ) : projectsError ? (
                          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                            {projectsError}
                          </div>
                        ) : projectsList.length === 0 ? (
                          <div className="px-2 py-4 text-center text-xs text-[#64748B]">
                            Henüz kayıtlı proje bulunmuyor.
                          </div>
                        ) : (
                          <div className="max-h-72 space-y-1 overflow-y-auto pr-0.5">
                            {projectsList.map((item) => {
                              const isActive = item.projectSlug === (projectSlug || '').trim();
                              return (
                                <button
                                  key={item.projectSlug}
                                  type="button"
                                  role="menuitem"
                                  disabled={isSwitchingProject}
                                  onClick={() => {
                                    setProjectsMenuOpen(false);
                                    if (!isActive && onSwitchProject) {
                                      onSwitchProject(item.projectSlug);
                                    }
                                  }}
                                  className={`flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                    isActive
                                      ? 'border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F1F5F9]'
                                      : 'border-transparent bg-transparent text-[#CBD5E1] hover:border-white/[0.08] hover:bg-white/[0.05] hover:text-[#F1F5F9]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span
                                      className="truncate text-xs font-medium"
                                      title={item.displayName}
                                    >
                                      {item.displayName}
                                    </span>
                                    {isActive && (
                                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#D99B26]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
                                        <Check className="h-2.5 w-2.5" />
                                        Aktif
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center justify-between gap-2 text-[10px]">
                                    <span className="truncate font-mono text-[#64748B]">
                                      {item.projectSlug}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      <span className="font-mono tabular-nums text-[#94A3B8]">
                                        {item.sceneCount} sahne
                                        {item.totalDurationSec > 0
                                          ? ` · ${formatMMSS(item.totalDurationSec)}`
                                          : ''}
                                      </span>
                                      {item.hasFinalVideo ? (
                                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-300">
                                          ✓ Final MP4
                                        </span>
                                      ) : item.detectedAudioFile ? (
                                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-300">
                                          ✓ Ses
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <p className="mt-2 border-t border-white/[0.06] px-1.5 pt-1.5 text-[10px] text-[#64748B]">
                        Geçişte mevcut proje yerel olarak korunur; diskteki projeler silinmez.
                      </p>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* v4.7.4 + v4.7.7: Compact In-App Offline User Manual Trigger (zero collision across 1280px–1920px) */}
            {onOpenManual && (
              <button
                type="button"
                onClick={onOpenManual}
                aria-label="Kullanım Kılavuzu"
                title="Kullanım Kılavuzu"
                className="flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#131924] px-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/45 hover:bg-[#1A2230] hover:text-[#FDE68A] 2xl:px-2.5"
              >
                <span aria-hidden="true">📖</span>
                <span className="hidden 2xl:inline">Kılavuz</span>
              </button>
            )}
          </div>

          {/* Right: Compact Controls (Canlı Render, Asistan, Bug, Sound, Menü) */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5 lg:gap-2">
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
                  className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-semibold transition-colors lg:px-2.5 ${
                    activeRenderJob.status === 'running'
                      ? 'border-[#D99B26]/55 bg-[#D99B26]/18 text-[#FDE68A] hover:border-[#D99B26]/80 hover:bg-[#D99B26]/28'
                      : 'border-amber-400/45 bg-amber-500/12 text-amber-200 hover:border-amber-300/70 hover:bg-amber-500/20'
                  }`}
                >
                  {activeRenderJob.status === 'running' ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D99B26]" />
                      <span className="font-mono tabular-nums">
                        🎬 Render %{Math.round(Number(activeRenderJob.progressPct || 0))}
                      </span>
                    </>
                  ) : (
                    <span className="font-mono tabular-nums">
                      <span className="hidden xl:inline">⏸️ Render Duraklatıldı </span>
                      <span className="xl:hidden">⏸️ </span>
                      (%{Math.round(Number(activeRenderJob.progressPct || 0))})
                    </span>
                  )}
                </button>
              )}

            {/* v5.2.3: Global Multi-Step Undo (Ctrl+Z) & Redo (Ctrl+Y) Tactile Icon Buttons */}
            {(onUndo || onRedo) && (
              <div
                className="flex shrink-0 items-center overflow-hidden rounded-md border border-white/[0.1] bg-[#131924]"
                role="group"
                aria-label="Geçmiş Geri Al ve İleri Al"
              >
                <button
                  type="button"
                  data-testid="topbar-undo-btn"
                  disabled={!canUndo || !onUndo}
                  onClick={() => onUndo?.()}
                  aria-label="Geri Al (Ctrl+Z)"
                  title={
                    canUndo
                      ? `Geri Al (Ctrl+Z)${undoCount > 0 ? ` · ${undoCount} adım` : ''}`
                      : 'Geri Al (Ctrl+Z)'
                  }
                  className={`flex h-8 w-8 items-center justify-center text-xs transition-all ${
                    canUndo && onUndo
                      ? 'cursor-pointer text-[#E2E8F0] hover:bg-white/[0.08] hover:text-[#FDE68A] active:scale-[0.95]'
                      : 'cursor-not-allowed text-[#475569] opacity-45'
                  }`}
                >
                  <span aria-hidden="true">↩️</span>
                </button>
                <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
                <button
                  type="button"
                  data-testid="topbar-redo-btn"
                  disabled={!canRedo || !onRedo}
                  onClick={() => onRedo?.()}
                  aria-label="İleri Al (Ctrl+Y)"
                  title={
                    canRedo
                      ? `İleri Al (Ctrl+Y)${redoCount > 0 ? ` · ${redoCount} adım` : ''}`
                      : 'İleri Al (Ctrl+Y)'
                  }
                  className={`flex h-8 w-8 items-center justify-center text-xs transition-all ${
                    canRedo && onRedo
                      ? 'cursor-pointer text-[#E2E8F0] hover:bg-white/[0.08] hover:text-[#FDE68A] active:scale-[0.95]'
                      : 'cursor-not-allowed text-[#475569] opacity-45'
                  }`}
                >
                  <span aria-hidden="true">↪️</span>
                </button>
              </div>
            )}

            {/* ✨ Asistan (Ctrl+K) */}
            {onOpenAssistant && (
              <button
                type="button"
                onClick={onOpenAssistant}
                title="Yönetmen Komut Asistanı (Ctrl+K)"
                className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D99B26]/35 bg-[#D99B26]/10 px-2 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20 lg:px-2.5"
              >
                <span aria-hidden="true">✨</span>
                <span>Asistan</span>
                <kbd className="hidden rounded border border-[#D99B26]/30 bg-[#0B0F17]/70 px-1 py-0.5 font-mono text-[10px] leading-none text-[#FDE68A]/85 xl:inline-block">
                  Ctrl+K
                </kbd>
              </button>
            )}

            {/* 1. 🐞 Bug Report (compact icon + optional small red badge) */}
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

            {/* 2.5. Full-Page Persistent Media Archive Center Entry (v4.9.7 / v5.2.12) */}
            {onOpenArchive && (
              <button
                type="button"
                data-testid="topbar-archive-btn"
                aria-current={isArchiveActive ? 'page' : undefined}
                onClick={onOpenArchive}
                title={
                  archiveBackgroundStatus?.active
                    ? `Arşiv arka planda çalışıyor (${archiveBackgroundStatus.label || 'İşlem sürüyor'}) — Arşiv sayfasına geçmek için tıklayın`
                    : 'Medya Arşivi Yönetim Merkezi (Tam Sayfa — işlemler başka sekmeye geçseniz de arka planda devam eder)'
                }
                className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  isArchiveActive
                    ? 'border-[#D99B26]/70 bg-[#D99B26]/20 font-semibold text-[#FDE68A] shadow-sm shadow-[#D99B26]/10'
                    : archiveBackgroundStatus?.active
                      ? 'border-[#D99B26]/55 bg-[#D99B26]/14 text-[#FDE68A] hover:border-[#D99B26]/80 hover:bg-[#D99B26]/24'
                      : 'border-white/[0.08] bg-[#131924] text-[#CBD5E1] hover:border-[#D99B26]/45 hover:bg-[#1A2230] hover:text-[#FDE68A]'
                }`}
              >
                <span aria-hidden="true">🗂️</span>
                <span className="hidden sm:inline">Arşiv</span>
                {archiveBackgroundStatus?.active && (
                  <span
                    data-testid="topbar-archive-busy-badge"
                    className="inline-flex items-center gap-1 rounded bg-[#D99B26]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[#FDE68A]"
                  >
                    <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-[#D99B26]" />
                    <span>
                      ·{' '}
                      {archiveBackgroundStatus.label ||
                        (typeof archiveBackgroundStatus.percent === 'number'
                          ? `%${archiveBackgroundStatus.percent}`
                          : '...')}
                    </span>
                  </span>
                )}
              </button>
            )}

            {/* 3. Audio Notification Icon (HTMLAudioElement PCM->WAV works in background tabs) */}
            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={soundEnabled ? 'Sesli bildirimleri kapat' : 'Sesli bildirimleri aç'}
              title={
                soundEnabled
                  ? 'Sesli bildirimler açık — arka sekmede de çalışır (kapatmak için tıklayın)'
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

            {/* 3b. v5.2.4: One-click Desktop Notification Permission Toggle */}
            {desktopNotifyPerm !== 'unsupported' && (
              <button
                type="button"
                data-testid="topbar-desktop-notify-btn"
                onClick={() => void handleToggleDesktopNotify()}
                aria-label={
                  desktopNotifyEnabled
                    ? 'Masaüstü bildirimlerini kapat'
                    : 'Masaüstü bildirimlerini etkinleştir'
                }
                title={
                  desktopNotifyPerm === 'denied'
                    ? 'Masaüstü bildirimleri tarayıcı ayarlarından engellenmiş'
                    : desktopNotifyEnabled && desktopNotifyPerm === 'granted'
                      ? 'Masaüstü bildirimleri açık — başka sekmedeyken Windows bildirimi gösterir (kapatmak için tıklayın)'
                      : 'Masaüstü bildirimlerini tek tıkla etkinleştir (render/tarama bittiğinde başka sekmede bildirir)'
                }
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
                  desktopNotifyEnabled && desktopNotifyPerm === 'granted'
                    ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-white/[0.08] bg-[#131924] text-[#64748B] hover:border-white/[0.16] hover:text-[#CBD5E1]'
                }`}
              >
                {desktopNotifyEnabled && desktopNotifyPerm === 'granted' ? (
                  <Bell className="h-3.5 w-3.5" />
                ) : (
                  <BellOff className="h-3.5 w-3.5" />
                )}
              </button>
            )}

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

                  {onOpenManual ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenManual();
                      }}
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
                    </button>
                  ) : (
                    <a
                      href="/api/manual"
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
                  )}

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
                        <div className="min-w-0 flex-1">
                          <p>Her Şeyi Temizle</p>
                          <p className="text-[10px] font-normal text-[#64748B]">
                            Yalnızca açık oturumu sıfırlar, diskteki projeleri silmez
                          </p>
                        </div>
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

    {/* v4.8.3: Compact New Project Name Prompt Modal (never opens an unnamed workspace) */}
    {newProjectModalOpen && (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-modal-title"
        onClick={handleCloseNewProjectModal}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      >
        <form
          onSubmit={handleSubmitNewProject}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-xl border border-white/[0.12] bg-[#111722] p-5 shadow-2xl shadow-black/70 ring-1 ring-black/40"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id="new-project-modal-title"
                className="font-display text-base font-medium text-[#F1F5F9]"
              >
                Yeni Belgesel Proje Adı
              </h2>
              <p className="mt-1 text-xs text-[#94A3B8]">
                Proje klasörünüz otomatik oluşturulur; önceki projeleriniz güvenle korunur.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCloseNewProjectModal}
              aria-label="Kapat"
              className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#E2E8F0] active:scale-[0.98]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 space-y-2.5">
            <label
              htmlFor="new-project-name-input"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Yeni Belgesel Proje Adı
            </label>
            <input
              ref={newProjectInputRef}
              id="new-project-name-input"
              type="text"
              autoFocus
              value={newProjectTitle}
              onChange={(e) => {
                setNewProjectTitle(e.target.value);
                if (newProjectError) setNewProjectError(null);
              }}
              placeholder="ör. baal_belgeseli"
              className={`w-full rounded-lg border bg-[#0B0F17] px-3 py-2.5 text-sm text-[#F1F5F9] placeholder-[#64748B] focus:outline-none ${
                newProjectError
                  ? 'border-amber-400/70 focus:border-amber-400'
                  : 'border-white/[0.12] focus:border-[#D99B26]/65'
              }`}
            />

            <div className="flex items-center justify-between gap-2 rounded-md border border-white/[0.07] bg-[#0B0F17]/80 px-3 py-2">
              <span className="text-[11px] text-[#64748B]">Klasör önizlemesi</span>
              <code className="truncate font-mono text-xs text-[#FDE68A]">
                projects/{previewNewProjectSlug || '<slug>'}/
              </code>
            </div>

            {newProjectError && (
              <p
                role="alert"
                className="rounded-md border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                {newProjectError}
              </p>
            )}
          </div>

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleCloseNewProjectModal}
              className="rounded-md border border-white/[0.1] px-3.5 py-2 text-xs font-medium text-[#94A3B8] transition-colors hover:bg-white/[0.05] hover:text-[#F1F5F9]"
            >
              İptal
            </button>
            <button
              type="submit"
              disabled={isSwitchingProject}
              className="flex items-center gap-1.5 rounded-md bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:opacity-55"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Projeyi Oluştur ve Başlat</span>
            </button>
          </div>
        </form>
      </div>
    )}
    </>
  );
};
