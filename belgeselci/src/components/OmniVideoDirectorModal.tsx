import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Film,
  Image as ImageIcon,
  Loader2,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import type { EditorSettings, TimelineScene } from '../types/editor';
import {
  compileVideoDirectorPromptApi,
  generateVideoJobsApi,
  selectGoldenVideoScenesApi,
  type GoldenVideoSceneDto,
  type OmniVideoJobSpec,
} from '../services/editorApi';

interface OmniVideoDirectorModalProps {
  open: boolean;
  onClose: () => void;
  projectSlug: string;
  projectTitle: string;
  scenes: TimelineScene[];
  editorSettings: EditorSettings;
  isAiBotActive: boolean;
  onEnsureProjectSlug: () => Promise<string>;
  onStartOmniVideoBot: (jobs: OmniVideoJobSpec[]) => Promise<void>;
}

function fmtMmSs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const OmniVideoDirectorModal: React.FC<OmniVideoDirectorModalProps> = ({
  open,
  onClose,
  projectSlug,
  projectTitle,
  scenes,
  editorSettings,
  isAiBotActive,
  onEnsureProjectSlug,
  onStartOmniVideoBot,
}) => {
  const [maxClips, setMaxClips] = useState<number>(8);
  const [defaultDurationSec, setDefaultDurationSec] = useState<number>(8);
  const [selectedScenes, setSelectedScenes] = useState<GoldenVideoSceneDto[]>([]);
  const [isSelecting, setIsSelecting] = useState(false);
  const [isCopyingPrompt, setIsCopyingPrompt] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [isGeneratingJobs, setIsGeneratingJobs] = useState(false);
  const [isStartingBot, setIsStartingBot] = useState(false);
  const [generatedJobs, setGeneratedJobs] = useState<OmniVideoJobSpec[] | null>(null);
  const [modelUsed, setModelUsed] = useState<string | null>(null);
  const [pasteJsonOpen, setPasteJsonOpen] = useState(false);
  const [pasteJsonText, setPasteJsonText] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const serializedScenes = useMemo(
    () =>
      scenes.map((sc, idx) => {
        const extra = sc as unknown as {
          title?: string;
          imagePath?: string;
          isChapterStart?: boolean;
          chapterTitle?: string;
        };
        return {
          id: sc.id,
          orderNumber: sc.orderNumber ?? idx + 1,
          title: extra.title || sc.cleanTitle,
          cleanTitle: sc.cleanTitle,
          text: sc.matchedExcerpt || sc.transcriptSnippet || '',
          startSec: sc.startSec,
          endSec: sc.endSec,
          durationSec: sc.durationSec,
          mediaType: sc.mediaType,
          motionSpec: sc.motionSpec,
          filename: sc.filename,
          imagePath: extra.imagePath,
          imagePrompt: sc.imagePrompt,
          videoClips: sc.videoClips,
          isChapterStart: extra.isChapterStart,
          chapterTitle: extra.chapterTitle,
          era: sc.era,
        };
      }),
    [scenes]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setErrorMessage(null);
    setStatusMessage(null);

    const runSelect = async () => {
      setIsSelecting(true);
      try {
        const res = await selectGoldenVideoScenesApi({
          projectSlug: projectSlug || undefined,
          scenes: serializedScenes,
          maxClips,
          defaultDurationSec,
        });
        if (!cancelled) {
          setSelectedScenes(res.selectedScenes);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : 'Altın sahneler seçilemedi.');
        }
      } finally {
        if (!cancelled) setIsSelecting(false);
      }
    };

    void runSelect();
    return () => {
      cancelled = true;
    };
  }, [open, projectSlug, serializedScenes, maxClips, defaultDurationSec]);

  if (!open) return null;

  const effectiveTitle = (projectTitle || projectSlug || 'Belgesel Projesi').trim();

  const handleCopyNeonPrompt = async () => {
    setIsCopyingPrompt(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await compileVideoDirectorPromptApi({
        projectSlug: projectSlug || undefined,
        projectTitle: effectiveTitle,
        scenes: serializedScenes,
        maxClips,
        defaultDurationSec,
      });
      await navigator.clipboard.writeText(res.prompt);
      setCopiedPrompt(true);
      setStatusMessage(
        `Neon High Video Promptu kopyalandı (${res.selectedScenes.length} altın sahne · ~${res.estimatedPromptTokens} token · 0 Kota).`
      );
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Prompt kopyalanamadı.');
    } finally {
      setIsCopyingPrompt(false);
    }
  };

  const handleGenerateJobsInStudio = async () => {
    setIsGeneratingJobs(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await generateVideoJobsApi(
        {
          projectSlug: slug,
          projectTitle: effectiveTitle,
          scenes: serializedScenes,
          maxClips,
          defaultDurationSec,
        },
        editorSettings
      );
      setGeneratedJobs(res.jobs);
      setModelUsed(res.modelUsed);
      setStatusMessage(
        `video_jobs.json hazır (${res.jobs.length} sahne · ${res.modelUsed}). Şimdi AIStudioBot'u Video Modunda başlatabilirsiniz.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'video_jobs.json üretilemedi.');
    } finally {
      setIsGeneratingJobs(false);
    }
  };

  const handleParsePastedJobs = (): OmniVideoJobSpec[] | null => {
    const raw = pasteJsonText.trim();
    if (!raw) return null;
    try {
      const fenced = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
      const parsed = JSON.parse(fenced ? fenced[1].trim() : raw);
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.jobs)
          ? parsed.jobs
          : null;
      if (!arr || arr.length === 0) {
        setErrorMessage('Yapıştırılan JSON boş veya geçerli bir dizi değil.');
        return null;
      }
      setGeneratedJobs(arr as OmniVideoJobSpec[]);
      setPasteJsonOpen(false);
      setErrorMessage(null);
      setStatusMessage(`Neon High çıktısı yüklendi (${arr.length} video işi hazır).`);
      return arr as OmniVideoJobSpec[];
    } catch {
      setErrorMessage('Geçersiz JSON formatı. Lütfen Neon High JSON dizisini kontrol edin.');
      return null;
    }
  };

  const handleLaunchBot = async () => {
    setErrorMessage(null);
    let jobsToRun = generatedJobs;
    if ((!jobsToRun || jobsToRun.length === 0) && pasteJsonText.trim()) {
      jobsToRun = handleParsePastedJobs();
    }
    if (!jobsToRun || jobsToRun.length === 0) {
      setErrorMessage('Önce "video_jobs.json Üret" ile oluşturun veya Neon High JSON çıktısını yapıştırın.');
      return;
    }
    setIsStartingBot(true);
    try {
      await onStartOmniVideoBot(jobsToRun);
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'AIStudioBot Video Modu başlatılamadı.');
    } finally {
      setIsStartingBot(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Omni 1.2 Flash Altın Sahne Video Yönetmeni"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-violet-400/35 bg-[#0D1320] text-[#E2E8F0] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-violet-300" />
            <h3 className="text-sm font-bold text-white">
              Omni 1.2 Flash Video (5–10 Altın Sahne)
            </h3>
            <span className="rounded border border-violet-400/35 bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-200">
              16:9 · 1080p
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-white"
            aria-label="Kapat"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#0A0F1A] px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-[#94A3B8]">
              <span>Altın Sahne:</span>
              <select
                value={maxClips}
                onChange={(e) => setMaxClips(Number(e.target.value))}
                className="rounded border border-white/[0.12] bg-[#131B2B] px-2 py-0.5 text-xs text-white"
              >
                {[5, 6, 7, 8, 9, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} Sahne
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[#94A3B8]">
              <span>Klip Süresi:</span>
              <select
                value={defaultDurationSec}
                onChange={(e) => setDefaultDurationSec(Number(e.target.value))}
                className="rounded border border-white/[0.12] bg-[#131B2B] px-2 py-0.5 text-xs text-white"
              >
                {[5, 6, 8, 10, 12, 15].map((d) => (
                  <option key={d} value={d}>
                    {d} sn
                  </option>
                ))}
              </select>
            </label>
          </div>
          <span className="font-mono text-[11px] text-[#94A3B8]">
            0 Kota Seçim · Image-to-Video öncelikli
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {isSelecting ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#94A3B8]">
              <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
              <span>Altın sahneler hesaplanıyor...</span>
            </div>
          ) : selectedScenes.length === 0 ? (
            <p className="rounded-lg border border-white/[0.08] bg-[#090D16] p-4 text-xs text-[#94A3B8]">
              Bu projede videoya dönüştürülebilecek uygun sahne bulunamadı (tüm sahneler infografik veya halihazırda MP4).
            </p>
          ) : (
            <div className="space-y-1.5">
              {selectedScenes.map((sc) => (
                <div
                  key={`${sc.sceneId}-${sc.sceneIndex}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#111827]/75 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-bold text-violet-300">
                        #{sc.sceneIndex}
                      </span>
                      <span className="font-mono text-[10px] text-[#94A3B8]">
                        {fmtMmSs(sc.startSec)}–{fmtMmSs(sc.endSec)}
                      </span>
                      <span className="truncate font-semibold text-white">{sc.title}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[#94A3B8]">
                      {sc.reasonSummary}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        sc.generationType === 'image_to_video'
                          ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      <ImageIcon className="h-2.5 w-2.5" />
                      {sc.generationType === 'image_to_video' ? 'I2V' : 'T2V'}
                    </span>
                    <span className="font-mono text-[10px] text-[#CBD5E1]">
                      {sc.suggestedDurationSec}s
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Optional Neon High JSON paste area */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setPasteJsonOpen((v) => !v)}
              className="text-[11px] text-violet-300 underline-offset-2 hover:underline"
            >
              {pasteJsonOpen
                ? 'Neon High JSON yapıştırma alanını gizle'
                : 'Neon High JSON çıktısı yapıştır (opsiyonel)'}
            </button>
            {pasteJsonOpen && (
              <div className="mt-2 space-y-1.5">
                <textarea
                  rows={4}
                  value={pasteJsonText}
                  onChange={(e) => setPasteJsonText(e.target.value)}
                  placeholder='[{"sceneIndex": 1, "title": "...", "prompt": "...", "durationSec": 8, "outputFilename": "001_..._omni.mp4"}]'
                  className="w-full rounded-md border border-white/[0.12] bg-[#070B12] p-2 font-mono text-[11px] text-[#E2E8F0] focus:border-violet-400/60 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleParsePastedJobs()}
                  className="rounded border border-violet-400/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-500/25"
                >
                  JSON İş Listesini Doğrula
                </button>
              </div>
            )}
          </div>

          {statusMessage && (
            <div className="rounded-md border border-emerald-400/35 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-200">
              {statusMessage}
            </div>
          )}
          {errorMessage && (
            <div className="rounded-md border border-rose-400/40 bg-rose-950/35 px-3 py-2 text-xs text-rose-200">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0A0F1A] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isCopyingPrompt || selectedScenes.length === 0}
              onClick={() => void handleCopyNeonPrompt()}
              className="flex items-center gap-1.5 rounded-md border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:opacity-50"
            >
              {copiedPrompt ? (
                <Check className="h-3.5 w-3.5 text-emerald-300" />
              ) : isCopyingPrompt ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>Neon High Prompt Kopyala (0 Kota)</span>
            </button>

            <button
              type="button"
              disabled={isGeneratingJobs || selectedScenes.length === 0}
              onClick={() => void handleGenerateJobsInStudio()}
              className="flex items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
            >
              {isGeneratingJobs ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                video_jobs.json Üret
                {generatedJobs && modelUsed ? ` (${generatedJobs.length})` : ''}
              </span>
            </button>
          </div>

          <button
            type="button"
            disabled={isAiBotActive || isStartingBot || !generatedJobs || generatedJobs.length === 0}
            onClick={() => void handleLaunchBot()}
            className="flex items-center gap-1.5 rounded-md bg-violet-500 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm shadow-violet-500/25 transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isStartingBot ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Botu Video Modunda Başlat</span>
          </button>
        </div>
      </div>
    </div>
  );
};
