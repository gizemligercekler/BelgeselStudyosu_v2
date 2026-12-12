import React, { useEffect } from 'react';
import { ExternalLink, X } from 'lucide-react';

interface ManualModalProps {
  open: boolean;
  onClose: () => void;
}

export const ManualModal: React.FC<ManualModalProps> = ({ open, onClose }) => {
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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-manual-modal-title"
      onClick={onClose}
    >
      <div
        className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#0B0F17] shadow-2xl shadow-black/75"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D131D] px-4 py-2.5">
          <h2
            id="offline-manual-modal-title"
            className="flex items-center gap-2 font-display text-sm font-semibold tracking-tight text-[#F8FAFC]"
          >
            <span aria-hidden="true">📖</span>
            <span>Belgesel Stüdyosu Kullanım Kılavuzu</span>
          </h2>

          <div className="flex items-center gap-1.5">
            <a
              href="/api/manual"
              target="_blank"
              rel="noopener noreferrer"
              title="Yeni sekmede aç"
              aria-label="Kılavuzu yeni sekmede aç"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#FDE68A]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              title="Kapat (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <iframe
          src="/api/manual"
          title="Belgesel Stüdyosu Çevrimdışı Kullanım Kılavuzu"
          className="h-full w-full flex-1 border-0 bg-[#0B0F17]"
        />
      </div>
    </div>
  );
};
