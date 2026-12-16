import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CornerDownLeft,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  DirectorAction,
  DirectorInterpretResponse,
  EditorSettings,
} from '../types/editor';
import { interpretDirectorCommandApi } from '../services/editorApi';

export interface DirectorUndoHandle {
  restore: () => void;
  summaryTr: string;
}

interface DirectorAssistantModalProps {
  open: boolean;
  editorSettings: EditorSettings;
  onClose: () => void;
  onExecuteActions: (actions: DirectorAction[]) =>
    | {
        appliedSummaryTr: string;
        undoHandle: DirectorUndoHandle | null;
        autoCloseModal?: boolean;
      }
    | Promise<{
        appliedSummaryTr: string;
        undoHandle: DirectorUndoHandle | null;
        autoCloseModal?: boolean;
      }>;
}

const QUICK_EXAMPLE_CHIPS = [
  'Deniz ambiyans sesini -18 dB yap',
  'Bölüm duraklamasını 4 saniye yap, atmosferi belirgin yap',
  'Introyu kanca sonrasına al ve ortam sesini aç',
  'Kalite denetimini aç',
  'Senaryo Mimarını aç',
];

export const DirectorAssistantModal: React.FC<DirectorAssistantModalProps> = ({
  open,
  editorSettings,
  onClose,
  onExecuteActions,
}) => {
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<DirectorInterpretResponse | null>(null);
  const [appliedSummary, setAppliedSummary] = useState<string | null>(null);
  const [undoHandle, setUndoHandle] = useState<DirectorUndoHandle | null>(null);
  const [undoneNotice, setUndoneNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const runCommand = async (rawCommand: string) => {
    const trimmed = rawCommand.trim();
    if (!trimmed || busy) return;

    setBusy(true);
    setErrorMsg(null);
    setUndoneNotice(null);

    try {
      const res = await interpretDirectorCommandApi(trimmed, editorSettings);
      setLastResult(res);

      if (res.source !== 'blocked' && res.actions.length > 0) {
        const exec = await onExecuteActions(res.actions);
        setAppliedSummary(exec.appliedSummaryTr || res.summaryTr);
        setUndoHandle(exec.undoHandle);
        if (exec.autoCloseModal) {
          onClose();
        }
      } else {
        setAppliedSummary(null);
        setUndoHandle(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Komut çalıştırılamadı.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runCommand(command);
  };

  const handleUndo = () => {
    if (!undoHandle) return;
    undoHandle.restore();
    setUndoneNotice('Önceki ayarlar tek tıkla geri yüklendi.');
    setUndoHandle(null);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 px-3 pt-16 sm:pt-24 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Yönetmen Komut Asistanı"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1520] shadow-2xl shadow-black/70"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#D99B26]/35 bg-[#D99B26]/12 text-[#D99B26]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate font-display text-sm font-semibold text-[#F1F5F9]">
                  ✨ Yönetmen Komut Asistanı
                </h2>
                <kbd className="rounded border border-white/[0.12] bg-[#0B0F17] px-1.5 py-0.5 font-mono text-[10px] text-[#94A3B8]">
                  Ctrl+K
                </kbd>
              </div>
              <p className="truncate text-[11px] text-[#94A3B8]">
                Doğal Türkçe ile render ayarlarını ve ekran gezintisini anında yönetin (0-kota öncelikli).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Asistanı kapat"
            className="shrink-0 rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Input Form */}
        <form onSubmit={handleSubmit} className="p-4">
          <div className="flex items-center gap-2 rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3 py-2 focus-within:border-[#D99B26]/70">
            <input
              ref={inputRef}
              type="text"
              value={command}
              maxLength={500}
              disabled={busy}
              onChange={(e) => setCommand(e.target.value)}
              placeholder='Örn: "Bölüm duraklamasını 4 sn yap, atmosferi belirgin yap, introyu kanca sonrasına al"'
              className="w-full bg-transparent text-sm text-[#F1F5F9] placeholder-[#64748B] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={busy || !command.trim()}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#D99B26] px-3 py-1.5 text-xs font-bold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CornerDownLeft className="h-3.5 w-3.5" />
              )}
              <span>Uygula</span>
            </button>
          </div>

          {/* 4 Quick Example Chips */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {QUICK_EXAMPLE_CHIPS.map((example) => (
              <button
                key={example}
                type="button"
                disabled={busy}
                onClick={() => {
                  setCommand(example);
                  void runCommand(example);
                }}
                className="rounded-md border border-white/[0.08] bg-[#131924] px-2.5 py-1 text-left text-[11px] text-[#CBD5E1] transition-colors hover:border-[#D99B26]/45 hover:bg-[#1A2230] hover:text-[#FDE68A] disabled:opacity-50"
              >
                {example}
              </button>
            ))}
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Result Summary + Source Badge + 1-Click Undo */}
          {lastResult && (
            <div
              className={`mt-3 rounded-lg border px-3.5 py-3 text-xs ${
                lastResult.source === 'blocked'
                  ? 'border-rose-500/35 bg-rose-950/25 text-rose-100'
                  : lastResult.actions.length > 0
                    ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-100'
                    : 'border-amber-400/30 bg-amber-950/20 text-amber-100'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {lastResult.source === 'blocked' ? (
                    <span className="inline-flex items-center gap-1 rounded border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                      <ShieldAlert className="h-3 w-3" />
                      Güvenlik Kalkanı
                    </span>
                  ) : lastResult.source === 'local' ? (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                      <Zap className="h-3 w-3" />
                      0 Kota (Lokal)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-[#D99B26]/45 bg-[#D99B26]/20 px-2 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
                      <Sparkles className="h-3 w-3" />
                      YZ{lastResult.modelUsed ? ` · ${lastResult.modelUsed}` : ''}
                    </span>
                  )}

                  {lastResult.actions.length > 0 && lastResult.source !== 'blocked' && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {lastResult.actions.length} işlem uygulandı
                    </span>
                  )}
                </div>

                {undoHandle && (
                  <button
                    type="button"
                    onClick={handleUndo}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.15] bg-[#0B0F17] px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:border-[#D99B26]/60 hover:bg-[#1A2230]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>↩️ Geri Al</span>
                  </button>
                )}
              </div>

              <p className="mt-2 leading-relaxed text-[#E2E8F0]">
                {appliedSummary || lastResult.summaryTr}
              </p>

              {lastResult.warningTr && (
                <p className="mt-1.5 text-[11px] leading-relaxed text-amber-200/90">
                  {lastResult.warningTr}
                </p>
              )}

              {undoneNotice && (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded border border-sky-400/30 bg-sky-500/15 px-2 py-1 text-[11px] text-sky-200">
                  <RotateCcw className="h-3 w-3" />
                  <span>{undoneNotice}</span>
                </p>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
