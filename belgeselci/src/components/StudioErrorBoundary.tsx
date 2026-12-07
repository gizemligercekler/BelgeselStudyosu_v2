import React from 'react';
import { AlertTriangle, Check, Copy, RotateCcw } from 'lucide-react';
import { copyTextToClipboard, fetchBugReportMarkdown, logError } from '../utils/clientLogger';

interface StudioErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack: string;
  componentStack: string;
  copied: boolean;
}

export class StudioErrorBoundary extends React.Component<
  { children: React.ReactNode },
  StudioErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      stack: '',
      componentStack: '',
      copied: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<StudioErrorBoundaryState> {
    return {
      hasError: true,
      message: error?.message || 'Beklenmeyen bir arayüz hatası oluştu.',
      stack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    const compStack = (errorInfo?.componentStack || '').trim();
    this.setState({ componentStack: compStack });
    logError('ReactErrorBoundary', error?.message || 'React bileşen çökmesi', error, {
      ...(compStack ? { componentStack: compStack.split('\n').slice(0, 4).join(' | ') } : {}),
    });
  }

  private handleCopyError = async () => {
    let report = '';
    try {
      report = await fetchBugReportMarkdown();
    } catch {
      report = '';
    }

    const fallbackReport = [
      '# 🐞 Belgesel Stüdyosu — Arayüz Hatası',
      '',
      `- **Hata:** ${this.state.message}`,
      ...(this.state.stack ? ['', '```text', this.state.stack.slice(0, 1500), '```'] : []),
      ...(this.state.componentStack
        ? ['', '```text', this.state.componentStack.slice(0, 800), '```']
        : []),
    ].join('\n');

    const ok = await copyTextToClipboard(report || fallbackReport);
    if (ok) {
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 2500);
    }
  };

  render() {
    if (this.state.hasError) {
      const previewLines = this.state.stack
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.includes('node_modules'))
        .slice(0, 5)
        .join('\n');

      return (
        <div className="min-h-screen bg-[#0B0F17] text-slate-200 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#131924] border border-rose-500/30 rounded-2xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="font-display text-lg font-semibold text-slate-100">
                  Stüdyo Arayüzünde Beklenmeyen Bir Hata Oluştu
                </h1>
                <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                  Hata otomatik olarak CMD terminaline ve günlük log dosyasına iletildi.
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#0B0F17] p-3 space-y-2">
              <p className="text-xs font-medium text-rose-300 font-mono break-words">
                {this.state.message}
              </p>
              {previewLines && (
                <pre className="max-h-36 overflow-auto text-[11px] leading-relaxed text-slate-400 font-mono whitespace-pre-wrap break-all border-t border-white/[0.06] pt-2">
                  {previewLines}
                </pre>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void this.handleCopyError()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-100 bg-[#1A2230] hover:bg-[#232D3F] border border-white/[0.12] rounded-lg cursor-pointer transition-colors"
              >
                {this.state.copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Hata Kopyalandı</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-amber-400" />
                    <span>Hatayı Kopyala</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0B0F17] bg-[#D99B26] hover:bg-[#E8AF3C] rounded-lg cursor-pointer transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Sayfayı Yenile</span>
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
