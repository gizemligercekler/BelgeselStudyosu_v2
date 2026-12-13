import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Loader2,
  Package,
  ShieldCheck,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  BrandIntroPlacement,
  ChapterTitleEntry,
  EditorSettings,
  TimelineScene,
  TranscriptSegment,
  YoutubeChaptersResponse,
} from '../types/editor';
import {
  compileYoutubePackagerPromptApi,
  computeYoutubeChaptersApi,
  generateYoutubePackageApi,
  YoutubePackagerClientPayload,
} from '../services/editorApi';
import { downloadTextFile } from '../utils/exportBundle';
import { auditYoutubePackage } from '../utils/packagerAudit';

interface YoutubePackagerModalProps {
  open: boolean;
  projectSlug?: string;
  scenes: TimelineScene[];
  transcriptSegments?: TranscriptSegment[];
  chapterTitles: ChapterTitleEntry[];
  introEnabled: boolean;
  introPlacement: BrandIntroPlacement;
  introDurationSec: number;
  chapterPauseSec: number;
  settings: EditorSettings;
  onStartFinalAiBundle?: () => void;
  onClose: () => void;
}

function prettifyProjectTitle(slug: string, chapterTitles: ChapterTitleEntry[]): string {
  const cleanedSlug = String(slug || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanedSlug) {
    return cleanedSlug
      .split(' ')
      .map((w) => (w ? w[0].toLocaleUpperCase('tr-TR') + w.slice(1) : ''))
      .join(' ');
  }
  if (chapterTitles.length > 0 && chapterTitles[0].title) {
    return chapterTitles[0].title;
  }
  return '';
}

function sanitizeFilenameSlug(raw: string): string {
  const base = String(raw || 'youtube_yayin_paketi')
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return base || 'youtube_yayin_paketi';
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const YoutubePackagerModal: React.FC<YoutubePackagerModalProps> = ({
  open,
  projectSlug = '',
  scenes,
  transcriptSegments = [],
  chapterTitles,
  introEnabled,
  introPlacement,
  introDurationSec,
  chapterPauseSec,
  settings,
  onStartFinalAiBundle,
  onClose,
}) => {
  const defaultTitle = useMemo(
    () => prettifyProjectTitle(projectSlug, chapterTitles),
    [projectSlug, chapterTitles]
  );

  const [projectTitle, setProjectTitle] = useState<string>(defaultTitle);
  const [focusNote, setFocusNote] = useState<string>('');
  const [packageText, setPackageText] = useState<string>('');
  const [chaptersData, setChaptersData] = useState<YoutubeChaptersResponse | null>(null);
  const [loadingChapters, setLoadingChapters] = useState<boolean>(false);

  const [copyingPrompt, setCopyingPrompt] = useState<boolean>(false);
  const [copiedPromptFeedback, setCopiedPromptFeedback] = useState<string | null>(null);
  const [copiedChapters, setCopiedChapters] = useState<boolean>(false);
  const [copiedPackage, setCopiedPackage] = useState<boolean>(false);

  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [modelUsed, setModelUsed] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastDefaultTitleRef = useRef<string>(defaultTitle);

  useEffect(() => {
    if (defaultTitle && (!projectTitle.trim() || projectTitle === lastDefaultTitleRef.current)) {
      setProjectTitle(defaultTitle);
    }
    lastDefaultTitleRef.current = defaultTitle;
  }, [defaultTitle, projectTitle]);

  const basePayload = useMemo<YoutubePackagerClientPayload>(
    () => ({
      projectSlug: projectSlug.trim() || undefined,
      projectTitle: projectTitle.trim() || defaultTitle || 'Belgesel Projesi',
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
      focusNote: focusNote.trim() || undefined,
    }),
    [
      projectSlug,
      projectTitle,
      defaultTitle,
      scenes,
      transcriptSegments,
      introEnabled,
      introPlacement,
      introDurationSec,
      chapterPauseSec,
      chapterTitles,
      focusNote,
    ]
  );

  // Live 0-quota deterministic chapter computation synced with active introPlacement & chapterPauseSec
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setLoadingChapters(true);
    computeYoutubeChaptersApi(basePayload, ctrl.signal)
      .then((res) => {
        setChaptersData(res);
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
      })
      .finally(() => {
        setLoadingChapters(false);
      });
    return () => ctrl.abort();
  }, [
    open,
    scenes,
    chapterTitles,
    introEnabled,
    introPlacement,
    introDurationSec,
    chapterPauseSec,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isGenerating) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isGenerating, onClose]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCopyChapters = useCallback(async () => {
    const text = chaptersData?.formattedText || '';
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedChapters(true);
      window.setTimeout(() => setCopiedChapters(false), 2000);
    }
  }, [chaptersData]);

  const handleCopyNeonHighPrompt = useCallback(async () => {
    const title = projectTitle.trim() || defaultTitle;
    if (!title) {
      setErrorMsg('Lütfen önce proje başlığını veya belgesel konusunu yazın.');
      return;
    }
    setErrorMsg(null);
    setCopyingPrompt(true);
    try {
      const compiled = await compileYoutubePackagerPromptApi({
        ...basePayload,
        projectTitle: title,
      });
      const ok = await copyTextToClipboard(compiled.prompt);
      if (!ok) {
        setErrorMsg('Pano erişimi engellendi; lütfen tarayıcı izinlerini kontrol edin.');
        return;
      }
      setCopiedPromptFeedback(
        `Neon High promptu kopyalandı (~${compiled.estimatedPromptTokens.toLocaleString('tr-TR')} token · 0 Kota)`
      );
      window.setTimeout(() => setCopiedPromptFeedback(null), 4000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Prompt derlenemedi.');
    } finally {
      setCopyingPrompt(false);
    }
  }, [basePayload, defaultTitle, projectTitle]);

  const handleGenerateInStudio = useCallback(async () => {
    const title = projectTitle.trim() || defaultTitle;
    if (!title) {
      setErrorMsg('Lütfen önce proje başlığını veya belgesel konusunu yazın.');
      return;
    }
    setErrorMsg(null);
    setModelUsed(null);
    setIsGenerating(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await generateYoutubePackageApi(
        {
          ...basePayload,
          projectTitle: title,
        },
        settings,
        ctrl.signal
      );
      setPackageText(res.packageText);
      setModelUsed(res.modelUsed);
      setChaptersData({ ok: true, ...res.chaptersResult });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setErrorMsg('Üretim iptal edildi.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Yayın paketi üretilemedi.');
      }
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
    }
  }, [basePayload, defaultTitle, projectTitle, settings]);

  const handleAbortGeneration = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleCopyPackage = useCallback(async () => {
    if (!packageText.trim()) return;
    const ok = await copyTextToClipboard(packageText);
    if (ok) {
      setCopiedPackage(true);
      window.setTimeout(() => setCopiedPackage(false), 2000);
    }
  }, [packageText]);

  const handleDownloadPackage = useCallback(() => {
    if (!packageText.trim()) return;
    const filename = `${sanitizeFilenameSlug(projectTitle || projectSlug)}_youtube_yayin_paketi.txt`;
    downloadTextFile(filename, packageText);
  }, [packageText, projectSlug, projectTitle]);

  if (!open) return null;

  const introSummary =
    chaptersData && chaptersData.effectiveIntroDurationSec > 0
      ? chaptersData.effectiveIntroPlacement === 'after_hook'
        ? `Kanca Sonrası (+${chaptersData.effectiveIntroDurationSec}s)`
        : `Video Başı (+${chaptersData.effectiveIntroDurationSec}s)`
      : 'İntro Kapalı';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="youtube-packager-title"
      onClick={() => !isGenerating && onClose()}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#111722] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D131D] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#D99B26]/35 bg-[#D99B26]/15 text-[#F2BA49]">
              <Package className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="youtube-packager-title"
                className="font-display text-base font-semibold tracking-tight text-[#F8FAFC]"
              >
                YouTube Yayın &amp; CTR Paketi
              </h2>
              <p className="text-[11px] text-[#94A3B8]">
                00:00 kesin bölüm damgaları · 5 CTR başlığı · 3 Nano Banana 3 thumbnail · SEO açıklaması
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isGenerating}
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-md p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 1) TOP: Live 0-Quota 00:00 Chapters Preview */}
          <section className="rounded-lg border border-white/[0.08] bg-[#0B0F17] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-[#F2BA49]" />
                <span className="text-xs font-semibold text-[#E2E8F0]">
                  Otomatik 00:00 Bölüm Zaman Damgaları (0 Kota)
                </span>
                {loadingChapters && <Loader2 className="h-3 w-3 animate-spin text-[#94A3B8]" />}
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded border border-white/[0.07] bg-[#131924] px-2 py-0.5 font-mono text-[10px] text-[#94A3B8]">
                  {introSummary} · Nefes: {chaptersData?.chapterPauseSec ?? chapterPauseSec}s
                </span>
                <button
                  type="button"
                  disabled={!chaptersData?.formattedText}
                  onClick={() => void handleCopyChapters()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#161E2E] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/50 hover:text-[#F8FAFC] disabled:opacity-40"
                >
                  {copiedChapters ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-300">Kopyalandı</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>📋 Damgaları Kopyala</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <pre className="mt-2.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-white/[0.06] bg-[#070A10] px-3 py-2 font-mono text-xs leading-relaxed text-[#CBD5E1]">
              {chaptersData?.formattedText || '00:00 Giriş'}
            </pre>
          </section>

          {/* 2) MIDDLE: Project Title + Compact Focus Note + Hybrid 2 Buttons */}
          <section className="space-y-3 rounded-lg border border-white/[0.08] bg-[#141B27]/80 p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#CBD5E1]">
                  Proje Başlığı / Belgesel Konusu
                </span>
                <input
                  type="text"
                  value={projectTitle}
                  onChange={(e) => setProjectTitle(e.target.value)}
                  placeholder="Örn: Göbeklitepe — Tarım Öncesi Tapınak Devrimi"
                  className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#CBD5E1]">
                  Opsiyonel Odak Notu (Hedef kitle / vurgulanan gizem)
                </span>
                <input
                  type="text"
                  value={focusNote}
                  onChange={(e) => setFocusNote(e.target.value)}
                  placeholder="Örn: Kazıdaki çelişkiyi ve insan ölçeğini kapakta öne çıkar"
                  className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {isGenerating ? (
                <button
                  type="button"
                  onClick={handleAbortGeneration}
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-500/25"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Durdur</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={copyingPrompt}
                  onClick={() => void handleGenerateInStudio()}
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-[#D99B26] px-4 py-2.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:opacity-50"
                >
                  <span>📦 Yayın Paketi Üret</span>
                </button>
              )}

              {projectSlug.trim() && onStartFinalAiBundle && (
                <button
                  type="button"
                  disabled={copyingPrompt || isGenerating}
                  onClick={onStartFinalAiBundle}
                  title="Aynı sıcak Colab / Hydrogen oturumunda önce Tam YZ Son Kontrol, ardından YouTube Yayın Paketi üretir"
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-violet-400/50 bg-violet-500/20 px-3.5 py-2.5 text-xs font-semibold text-violet-100 transition-colors hover:border-violet-300/75 hover:bg-violet-500/30 hover:text-white disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-violet-200" />
                  <span>⚡ Önce YZ Son Kontrol + Yayın Paketi (Colab Tek Oturum)</span>
                </button>
              )}

              <button
                type="button"
                disabled={copyingPrompt || isGenerating}
                onClick={() => void handleCopyNeonHighPrompt()}
                title="0 kota ile promptu panoya kopyalayıp AI Studio Neon High sohbetine yapıştırabilirsiniz"
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/[0.14] bg-[#1A2334] px-3 py-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/45 hover:bg-[#222D42] hover:text-[#F8FAFC] disabled:opacity-50"
              >
                {copyingPrompt ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>📋 Neon High Promptu (0 Kota)</span>
              </button>

              {modelUsed && (
                <span className="ml-auto font-mono text-[10px] text-emerald-300/90">
                  {modelUsed}
                </span>
              )}
            </div>

            {copiedPromptFeedback && (
              <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                ✓ {copiedPromptFeedback} — AI Studio Neon High sohbetine yapıştırıp sonucu aşağıya alabilirsiniz.
              </div>
            )}

            {errorMsg && (
              <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}
          </section>

          {/* 3) BOTTOM: Output Viewer / Editor + Copy All & Download .TXT */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#CBD5E1]">
                Yayın Paketi Çıktısı (Stüdyo içi üretim veya Neon High çıktısını yapıştırın)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!packageText.trim()}
                  onClick={() => void handleCopyPackage()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#161E2E] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/50 disabled:opacity-40"
                >
                  {copiedPackage ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-300">Kopyalandı</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>📋 Tümünü Kopyala</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={!packageText.trim()}
                  onClick={handleDownloadPackage}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#161E2E] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/50 disabled:opacity-40"
                >
                  <Download className="h-3 w-3" />
                  <span>.TXT İndir</span>
                </button>
              </div>
            </div>

            {packageText.trim().length > 0 && (() => {
              const audit = auditYoutubePackage(packageText);
              return (
                <div
                  aria-label="0-LLM Yayın Paketi Öz-Denetçi"
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0F17]/90 px-3 py-2"
                >
                  <span
                    className={`mr-1 inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                      audit.allPassed
                        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200'
                        : 'border-amber-400/40 bg-amber-500/12 text-amber-200'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    <span>
                      Öz-Denetim {audit.passedCount}/{audit.totalCount}
                    </span>
                  </span>
                  {audit.checks.map((item) => (
                    <span
                      key={item.id}
                      title={item.detail}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                        item.passed
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-400/40 bg-amber-500/12 text-amber-200'
                      }`}
                    >
                      {item.passed ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="h-3 w-3 shrink-0 text-amber-300" />
                      )}
                      <span>{item.label}</span>
                    </span>
                  ))}
                </div>
              );
            })()}

            <textarea
              value={packageText}
              onChange={(e) => setPackageText(e.target.value)}
              rows={11}
              placeholder="Doğrudan '📦 Yayın Paketi Üret' ile oluşturun, '⚡ Önce YZ Son Kontrol + Yayın Paketi' ile tek Colab oturumunda çalıştırın veya Neon High çıktısını yapıştırın..."
              className="w-full resize-y rounded-lg border border-white/[0.1] bg-[#0B0F17] p-3 font-mono text-xs leading-relaxed text-[#E2E8F0] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
            />
          </section>
        </div>
      </div>
    </div>
  );
};
