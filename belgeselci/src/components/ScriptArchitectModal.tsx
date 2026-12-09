import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eraser,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { EditorSettings } from '../types/editor';
import {
  analyzeScriptHealthApi,
  cleanScriptForTtsApi,
  compileScriptArchitectPrompt,
  generateScriptWithStudioApi,
  ScriptArchitectTone,
  ScriptHealthReport,
} from '../services/editorApi';
import { copyTextToClipboard } from '../utils/clientLogger';

const DRAFT_STORAGE_KEY = 'belgeselci_script_architect_draft_v1';
const NOTES_MAX_CHARS = 4000;
const QUICK_WORD_CHIPS = [2000, 2500, 3500, 5000] as const;

const TONE_OPTIONS: Array<{ value: ScriptArchitectTone; label: string }> = [
  { value: 'auto', label: 'Otomatik' },
  { value: 'history_myth', label: 'Tarih-Mitoloji' },
  { value: 'science', label: 'Bilim' },
  { value: 'politics_news', label: 'Siyaset-Haber' },
  { value: 'biography_story', label: 'Roman-Biyografi' },
];

interface ScriptArchitectModalProps {
  open: boolean;
  settings: EditorSettings;
  onClose: () => void;
}

interface SavedDraftState {
  topic: string;
  targetWords: number;
  tone: ScriptArchitectTone;
  notesAndBridge: string;
  scriptText: string;
}

function loadDraft(): Partial<SavedDraftState> {
  try {
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<SavedDraftState>;
  } catch {
    return {};
  }
}

function splitNotesAndBridge(raw: string): { notes: string; nextVideoBridge: string } {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return { notes: '', nextVideoBridge: '' };
  const bridgeMatch = text.match(
    /(?:^|\n)\s*(?:köprü|sıradaki\s+video|sonraki\s+video)\s*[:\-]\s*([^\n]+)/iu
  );
  if (!bridgeMatch) {
    return { notes: text.slice(0, NOTES_MAX_CHARS), nextVideoBridge: '' };
  }
  const nextVideoBridge = bridgeMatch[1].trim();
  const notes = text.replace(bridgeMatch[0], '').trim().slice(0, NOTES_MAX_CHARS);
  return { notes, nextVideoBridge };
}

function formatNumberTr(n: number): string {
  return new Intl.NumberFormat('tr-TR').format(Math.max(0, Math.round(n)));
}

export const ScriptArchitectModal: React.FC<ScriptArchitectModalProps> = ({
  open,
  settings,
  onClose,
}) => {
  const initialDraft = useMemo(() => loadDraft(), []);

  const [topic, setTopic] = useState<string>(initialDraft.topic || '');
  const [targetWords, setTargetWords] = useState<number>(
    typeof initialDraft.targetWords === 'number' &&
      initialDraft.targetWords >= 1500 &&
      initialDraft.targetWords <= 6500
      ? initialDraft.targetWords
      : 2500
  );
  const [tone, setTone] = useState<ScriptArchitectTone>(
    initialDraft.tone && TONE_OPTIONS.some((o) => o.value === initialDraft.tone)
      ? initialDraft.tone
      : 'auto'
  );
  const [notesAndBridge, setNotesAndBridge] = useState<string>(initialDraft.notesAndBridge || '');
  const [scriptText, setScriptText] = useState<string>(initialDraft.scriptText || '');

  const [compiledPrompt, setCompiledPrompt] = useState<string>('');
  const [compiledTokens, setCompiledTokens] = useState<number>(0);
  const [showPromptPreview, setShowPromptPreview] = useState<boolean>(false);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [scriptCopied, setScriptCopied] = useState<boolean>(false);

  const [isCopyingPrompt, setIsCopyingPrompt] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState<boolean>(false);
  const [isCleaningTts, setIsCleaningTts] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [generatedModelLabel, setGeneratedModelLabel] = useState<string | null>(null);

  const [health, setHealth] = useState<ScriptHealthReport | null>(null);
  const [showHealthDetails, setShowHealthDetails] = useState<boolean>(false);

  const generateAbortRef = useRef<AbortController | null>(null);

  // Persist lightweight UI draft in localStorage (never touches projects/ or media-library/)
  useEffect(() => {
    try {
      const payload: SavedDraftState = {
        topic,
        targetWords,
        tone,
        notesAndBridge,
        scriptText,
      };
      window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota/private-mode errors
    }
  }, [topic, targetWords, tone, notesAndBridge, scriptText]);

  // Close on Escape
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

  // Debounced 0-quota read-only live health analysis whenever scriptText changes
  useEffect(() => {
    if (!open) return;
    const trimmed = scriptText.trim();
    if (!trimmed) {
      setHealth(null);
      setShowHealthDetails(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void analyzeScriptHealthApi(scriptText, targetWords, controller.signal)
        .then((report) => {
          setHealth(report);
        })
        .catch(() => {
          // ignore aborts or transient errors during typing
        });
    }, 260);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, scriptText, targetWords]);

  if (!open) return null;

  const estimatedMinutes = Math.max(1, Math.round(targetWords / 135));

  const buildPayload = () => {
    const clampedWords = Math.max(1500, Math.min(6500, Math.round(Number(targetWords) || 2500)));
    const { notes, nextVideoBridge } = splitNotesAndBridge(notesAndBridge);
    return {
      topic: topic.trim(),
      targetWords: clampedWords,
      tone,
      notes,
      nextVideoBridge,
    };
  };

  const handleCopyPromptForNeon = async () => {
    setActionError(null);
    setCopyNotice(null);
    setConfirmOverwrite(false);
    if (!topic.trim()) {
      setActionError('Lütfen önce bir belgesel konusu veya başlığı yazın.');
      return;
    }
    setIsCopyingPrompt(true);
    try {
      const res = await compileScriptArchitectPrompt(buildPayload());
      setCompiledPrompt(res.prompt);
      setCompiledTokens(res.estimatedPromptTokens);
      const copied = await copyTextToClipboard(res.prompt);
      if (copied) {
        setCopyNotice(
          "✓ Prompt kopyalandı! Neon High'a yapıştırıp çıkan senaryoyu aşağıdaki kutuya aktar."
        );
      } else {
        setShowPromptPreview(true);
        setCopyNotice(
          'Tarayıcı pano erişimini kısıtladı — aşağıdaki önizlemeden promptu seçip kopyalayabilirsiniz.'
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Master prompt derlenemedi.');
    } finally {
      setIsCopyingPrompt(false);
    }
  };

  const runInStudioGenerate = async () => {
    setActionError(null);
    setCopyNotice(null);
    setConfirmOverwrite(false);
    setGeneratedModelLabel(null);
    if (!topic.trim()) {
      setActionError('Lütfen önce bir belgesel konusu veya başlığı yazın.');
      return;
    }

    const controller = new AbortController();
    generateAbortRef.current = controller;
    setIsGenerating(true);
    try {
      const res = await generateScriptWithStudioApi(buildPayload(), settings, controller.signal);
      setScriptText(res.script);
      setHealth(res.health);
      setGeneratedModelLabel(res.modelUsed);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setActionError(
          err instanceof Error
            ? err.message
            : 'Stüdyo içi senaryo üretimi başarısız oldu. "Neon High İçin Prompt Kopyala" seçeneğini kullanabilirsiniz.'
        );
      }
    } finally {
      setIsGenerating(false);
      generateAbortRef.current = null;
    }
  };

  const handleClickGenerate = () => {
    setActionError(null);
    if (!topic.trim()) {
      setActionError('Lütfen önce bir belgesel konusu veya başlığı yazın.');
      return;
    }
    if (scriptText.trim().length > 0 && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    void runInStudioGenerate();
  };

  const handleCleanTts = async () => {
    if (!scriptText.trim() || isCleaningTts) return;
    setActionError(null);
    setIsCleaningTts(true);
    try {
      const res = await cleanScriptForTtsApi(scriptText, targetWords);
      setScriptText(res.cleanedScript);
      setHealth(res.health);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'TTS temizleme başarısız oldu.');
    } finally {
      setIsCleaningTts(false);
    }
  };

  const handleCopyScript = async () => {
    if (!scriptText.trim()) return;
    const ok = await copyTextToClipboard(scriptText);
    if (ok) {
      setScriptCopied(true);
      window.setTimeout(() => setScriptCopied(false), 2000);
    }
  };

  const handleDownloadScriptTxt = () => {
    if (!scriptText.trim()) return;
    const safeSlug =
      topic
        .trim()
        .toLocaleLowerCase('tr-TR')
        .replace(/[^a-z0-9ğüşıöç]+/gi, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'belgesel_senaryo';
    const blob = new Blob([scriptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}_senaryo.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const hasHealthIssues = Boolean(
    health && (health.status === 'warn' || health.status === 'issue')
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="script-architect-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isGenerating) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#111722] shadow-2xl shadow-black/70">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id="script-architect-title"
              className="flex items-center gap-2 text-sm font-semibold text-[#F1F5F9]"
            >
              <span aria-hidden="true">✍️</span>
              <span>Evrensel Senaryo Mimarı</span>
              <span className="rounded border border-[#D99B26]/30 bg-[#D99B26]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#FDE68A]">
                05_script_architect
              </span>
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              2026 YouTube retention mimarisi · Gemini 3.8 Flash TTS uyumlu saf Türkçe senaryo
            </p>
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

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 3 Core Fields + Compact Tone Selector */}
          <div className="space-y-3">
            {/* Field 1: Topic */}
            <div className="space-y-1">
              <label
                htmlFor="sa-topic"
                className="block text-xs font-medium text-[#CBD5E1]"
              >
                1. Konu / Başlık
              </label>
              <input
                id="sa-topic"
                type="text"
                disabled={isGenerating}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Örn: Baal kimdir, Baal'e nasıl iman edilirdi?"
                className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-sm text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
              />
            </div>

            {/* Field 2: Target Words + Quick Chips + Live Duration + Tone Selector */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="space-y-1 sm:col-span-8">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="sa-target-words"
                    className="text-xs font-medium text-[#CBD5E1]"
                  >
                    2. Hedef Kelime
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-[#D99B26]">
                    ~{estimatedMinutes} dk (135 klm/dk)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_WORD_CHIPS.map((preset) => {
                    const active = targetWords === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={isGenerating}
                        onClick={() => setTargetWords(preset)}
                        className={`rounded-md border px-2.5 py-1.5 font-mono text-xs tabular-nums transition-colors ${
                          active
                            ? 'border-[#D99B26]/60 bg-[#D99B26]/20 font-semibold text-[#FDE68A]'
                            : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                        }`}
                      >
                        {formatNumberTr(preset)}
                      </button>
                    );
                  })}
                  <input
                    id="sa-target-words"
                    type="number"
                    min={1500}
                    max={6500}
                    step={100}
                    disabled={isGenerating}
                    value={targetWords}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) setTargetWords(val);
                    }}
                    onBlur={() =>
                      setTargetWords((prev) =>
                        Math.max(1500, Math.min(6500, Math.round(Number(prev) || 2500)))
                      )
                    }
                    className="w-24 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="space-y-1 sm:col-span-4">
                <label
                  htmlFor="sa-tone"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  Tür / Ton
                </label>
                <select
                  id="sa-tone"
                  disabled={isGenerating}
                  value={tone}
                  onChange={(e) => setTone(e.target.value as ScriptArchitectTone)}
                  className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
                >
                  {TONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Field 3: Optional Multi-Line Director Notes, Research, Claims & Next Video Bridge */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="sa-notes"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  3. Yönetmen Notu &amp; Sıradaki Video Köprüsü{' '}
                  <span className="font-normal text-[#64748B]">(Opsiyonel)</span>
                </label>
                <span
                  className={`font-mono text-[10.5px] tabular-nums ${
                    notesAndBridge.length >= NOTES_MAX_CHARS
                      ? 'text-rose-300'
                      : notesAndBridge.length >= 3400
                        ? 'text-amber-300'
                        : 'text-[#64748B]'
                  }`}
                >
                  {notesAndBridge.length} / {NOTES_MAX_CHARS}
                </span>
              </div>
              <textarea
                id="sa-notes"
                rows={3}
                maxLength={NOTES_MAX_CHARS}
                disabled={isGenerating}
                value={notesAndBridge}
                onChange={(e) => setNotesAndBridge(e.target.value.slice(0, NOTES_MAX_CHARS))}
                placeholder="İşlenecek özel bilgiler, iddialar, çürütülecek popüler komplo teorileri, kilit kaynaklar/tabletler veya sıradaki video köprüsü — madde madde yapıştırabilirsin..."
                className="w-full resize-y rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-xs leading-relaxed text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>

          {/* Hybrid 2 Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={isCopyingPrompt || isGenerating}
              onClick={() => void handleCopyPromptForNeon()}
              className="flex flex-1 items-center justify-center gap-2 rounded-md bg-[#D99B26] px-4 py-2.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isCopyingPrompt ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>📋 Neon High İçin Prompt Kopyala</span>
              <span className="hidden rounded bg-[#0B0F17]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold sm:inline">
                0 Kota
              </span>
            </button>

            {isGenerating ? (
              <button
                type="button"
                onClick={() => generateAbortRef.current?.abort()}
                className="flex items-center justify-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-300" />
                <span>Üretiliyor... İptal Et</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isCopyingPrompt}
                onClick={handleClickGenerate}
                title="Hydrogen → Colab qwen4 rotasıyla stüdyo içi otomatik senaryo üret (Flash yasak)"
                className="flex items-center justify-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3.5 py-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#D99B26]" />
                <span>✨ Stüdyo İçi Üret</span>
              </button>
            )}
          </div>

          {/* Overwrite Confirmation (No window.confirm) */}
          {confirmOverwrite && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
              <span>
                Senaryo kutusu dolu. Stüdyo içi üretim mevcut metnin üzerine yazsın mı?
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runInStudioGenerate()}
                  className="rounded bg-[#D99B26] px-2.5 py-1 text-[11px] font-semibold text-[#0B0F17] hover:bg-[#E5AA38]"
                >
                  Üzerine Yaz ve Üret
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOverwrite(false)}
                  className="rounded border border-white/[0.12] px-2.5 py-1 text-[11px] text-[#CBD5E1] hover:bg-white/[0.06]"
                >
                  Vazgeç
                </button>
              </div>
            </div>
          )}

          {/* Copy Success Notice + 1-Line Collapsible Prompt Preview */}
          {copyNotice && (
            <div className="space-y-2 rounded-md border border-emerald-500/30 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{copyNotice}</span>
                {compiledPrompt && (
                  <button
                    type="button"
                    onClick={() => setShowPromptPreview((v) => !v)}
                    className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-emerald-300 underline decoration-emerald-400/40 underline-offset-4 hover:text-emerald-100"
                  >
                    <span>
                      {showPromptPreview
                        ? 'Promptu Gizle'
                        : `Promptu Önizle (~${formatNumberTr(compiledTokens)} token)`}
                    </span>
                    {showPromptPreview ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
              {showPromptPreview && compiledPrompt && (
                <textarea
                  readOnly
                  rows={6}
                  value={compiledPrompt}
                  className="w-full rounded border border-white/[0.08] bg-[#0B0F17] p-2.5 font-mono text-[11px] leading-relaxed text-[#CBD5E1] focus:outline-none"
                />
              )}
            </div>
          )}

          {/* Error Banner */}
          {actionError && (
            <div className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <p className="leading-relaxed">{actionError}</p>
            </div>
          )}

          {/* Script Editor Textarea */}
          <div className="space-y-1.5 border-t border-white/[0.07] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="sa-script-editor"
                  className="text-xs font-medium text-[#E2E8F0]"
                >
                  Senaryo Metni (TTS&apos;e Hazır Editör)
                </label>
                {generatedModelLabel && (
                  <span className="font-mono text-[10px] text-[#64748B]">
                    · {generatedModelLabel}
                  </span>
                )}
              </div>

              {scriptText.trim().length > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyScript()}
                    className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-white/[0.2] hover:text-[#F1F5F9]"
                  >
                    {scriptCopied ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span>Kopyalandı</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3 text-[#94A3B8]" />
                        <span>Metni Kopyala</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadScriptTxt}
                    className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
                  >
                    <Download className="h-3 w-3 text-[#D99B26]" />
                    <span>.TXT İndir</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScriptText('');
                      setHealth(null);
                      setConfirmOverwrite(false);
                      setGeneratedModelLabel(null);
                    }}
                    className="rounded px-2 py-1 text-[11px] text-[#64748B] hover:text-rose-400"
                  >
                    Temizle
                  </button>
                </div>
              )}
            </div>

            <textarea
              id="sa-script-editor"
              rows={10}
              disabled={isGenerating}
              value={scriptText}
              onChange={(e) => setScriptText(e.target.value)}
              placeholder="Neon High çıktısını buraya yapıştırın veya yukarıdan Stüdyo İçi Üret ile oluşturun..."
              className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] p-3 text-xs leading-relaxed text-[#E2E8F0] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-50"
            />

            {/* 1-Line Live Script Health Strip (Visible only when non-empty) */}
            {health && scriptText.trim().length > 0 && (
              <div className="space-y-2">
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-[11px] ${
                    health.status === 'clean'
                      ? 'border-emerald-500/25 bg-emerald-950/20 text-emerald-200'
                      : health.status === 'warn'
                        ? 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                        : 'border-rose-500/35 bg-rose-950/25 text-rose-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => hasHealthIssues && setShowHealthDetails((v) => !v)}
                    className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left font-mono tabular-nums ${
                      hasHealthIssues ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    {health.status === 'clean' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <AlertTriangle
                        className={`h-3.5 w-3.5 shrink-0 ${
                          health.status === 'issue' ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      />
                    )}
                    <span>{formatNumberTr(health.wordCount)} kelime</span>
                    <span className="opacity-40">·</span>
                    <span>~{Math.max(1, Math.round(health.estimatedMinutes))} dk</span>
                    <span className="opacity-40">·</span>
                    <span>{health.chapterCount} bölüm</span>
                    <span className="opacity-40">·</span>
                    <span>
                      {health.totalClicheCount === 0
                        ? '✓ 0 klişe'
                        : `${health.totalClicheCount} klişe`}
                    </span>
                    <span className="opacity-40">·</span>
                    <span>
                      {health.totalTtsIssueCount === 0
                        ? '✓ TTS hazır'
                        : `${health.totalTtsIssueCount} TTS engeli`}
                    </span>
                    {hasHealthIssues && (
                      <span className="ml-1 inline-flex items-center text-[10px] opacity-80">
                        {showHealthDetails ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </span>
                    )}
                  </button>

                  {health.totalTtsIssueCount > 0 && (
                    <button
                      type="button"
                      disabled={isCleaningTts}
                      onClick={() => void handleCleanTts()}
                      className="flex shrink-0 items-center gap-1 rounded border border-[#D99B26]/50 bg-[#D99B26]/20 px-2 py-0.5 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/30 disabled:opacity-50"
                    >
                      {isCleaningTts ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Eraser className="h-3 w-3" />
                      )}
                      <span>🧹 TTS Temizle</span>
                    </button>
                  )}
                </div>

                {/* Expandable Compact Health Detail Box */}
                {showHealthDetails && hasHealthIssues && (
                  <div className="space-y-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17]/90 px-3 py-2 text-[11px] text-[#CBD5E1]">
                    <p className="font-medium text-[#F1F5F9]">{health.summary}</p>
                    {health.chapterCount > 0 && health.hookStatus !== 'ideal' && (
                      <p className="text-amber-200/90">
                        Cold Open kancası: {health.hookWords} kelime (önerilen 50–120 kelime).
                      </p>
                    )}
                    {health.clichesFound.length > 0 && (
                      <p className="text-amber-200/90">
                        YZ Klişeleri:{' '}
                        {health.clichesFound
                          .map((c) => `"${c.phrase}" (${c.count})`)
                          .join(', ')}
                      </p>
                    )}
                    {health.ttsIssues.length > 0 && (
                      <div className="space-y-0.5 text-rose-200/90">
                        {health.ttsIssues.map((issue) => (
                          <p key={issue.kind}>
                            {issue.label} ({issue.count}):{' '}
                            <span className="font-mono text-[10px] text-rose-300/80">
                              {issue.samples.join(' · ')}
                            </span>
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
