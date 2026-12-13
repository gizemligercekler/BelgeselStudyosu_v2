import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Play, RotateCcw, Search, Square, VolumeX, X } from 'lucide-react';
import {
  AutoSfxPlanPreviewItem,
  SceneCustomSfxConfig,
  SfxLibraryEntryItem,
  TimelineScene,
} from '../types/editor';
import { getSfxPreviewUrl } from '../services/editorApi';

interface SceneSfxPopoverProps {
  scene: TimelineScene;
  autoMatch?: AutoSfxPlanPreviewItem | null;
  libraryItems: SfxLibraryEntryItem[];
  isLoadingLibrary?: boolean;
  onEnsureLibraryLoaded?: () => void;
  onChangeSceneSfx: (patch: {
    muteAutoSfx?: boolean;
    customSfx?: SceneCustomSfxConfig | null;
  }) => void;
}

function getBaseFilename(relPath: string): string {
  const parts = String(relPath || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

export const SceneSfxPopover: React.FC<SceneSfxPopoverProps> = ({
  scene,
  autoMatch = null,
  libraryItems,
  isLoadingLibrary = false,
  onEnsureLibraryLoaded,
  onChangeSceneSfx,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
    }
    setPlayingPath(null);
  };

  useEffect(() => {
    if (!open) {
      stopPreview();
      return;
    }
    onEnsureLibraryLoaded?.();
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onEnsureLibraryLoaded]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleTogglePlay = (relPath: string) => {
    if (playingPath === relPath) {
      stopPreview();
      return;
    }
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.addEventListener('ended', () => setPlayingPath(null));
      audioRef.current.addEventListener('error', () => setPlayingPath(null));
    }
    const el = audioRef.current;
    el.pause();
    el.src = getSfxPreviewUrl(relPath);
    el.volume = 0.85;
    setPlayingPath(relPath);
    el.play().catch(() => {
      setPlayingPath(null);
    });
  };

  const filteredItems = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr-TR');
    if (!q) return libraryItems;
    return libraryItems.filter(
      (item) =>
        item.name.toLocaleLowerCase('tr-TR').includes(q) ||
        item.category.toLocaleLowerCase('tr-TR').includes(q) ||
        item.relPath.toLocaleLowerCase('tr-TR').includes(q)
    );
  }, [libraryItems, query]);

  const hasCustom = Boolean(scene.customSfx && scene.customSfx.path);
  const isMuted = scene.muteAutoSfx === true;
  const hasAuto = Boolean(autoMatch && autoMatch.kind !== 'none');
  const hasOverride = hasCustom || isMuted;

  const customDisplayName = hasCustom
    ? scene.customSfx?.label || getBaseFilename(scene.customSfx?.path || '')
    : '';
  const autoDisplayLabel =
    autoMatch?.labelTr || autoMatch?.concept || autoMatch?.fileName || '';

  const badgeText = hasCustom
    ? `🔊 ${customDisplayName}`
    : isMuted
      ? '🔇 SFX Kapalı'
      : hasAuto
        ? `🔊 Oto: ${autoDisplayLabel}`
        : '+ 🔊 SFX';

  const badgeTitle = hasCustom
    ? `Özel SFX: ${scene.customSfx?.path} — Değiştirmek veya sıfırlamak için tıklayın`
    : isMuted
      ? 'Bu sahnede otomatik SFX susturuldu — Düzenlemek için tıklayın'
      : hasAuto
        ? `Otomatik SFX: ${autoDisplayLabel} (${autoMatch?.relPath || ''}) — Susturmak veya değiştirmek için tıklayın`
        : 'Sahne için SFX görüntüle, sustur veya seç';

  const badgeClass = hasCustom
    ? 'border-[#D99B26]/45 bg-[#D99B26]/12 text-[#FDE68A] hover:border-[#D99B26]/70 hover:bg-[#D99B26]/20'
    : isMuted
      ? 'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-white/[0.22] hover:text-[#E2E8F0]'
      : hasAuto
        ? 'border-sky-400/35 bg-sky-500/10 text-sky-200 hover:border-sky-400/60 hover:bg-sky-500/20'
        : 'border-white/[0.07] bg-transparent text-[#64748B] hover:border-white/[0.18] hover:text-[#CBD5E1]';

  const currentVolDb =
    typeof scene.customSfx?.volumeDb === 'number' && Number.isFinite(scene.customSfx.volumeDb)
      ? Math.max(-30, Math.min(-4, Math.round(scene.customSfx.volumeDb)))
      : -18;

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid={`scene-sfx-badge-${scene.id}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={badgeTitle}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex max-w-[185px] items-center gap-1 truncate rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${badgeClass}`}
      >
        <span className="truncate">{badgeText}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Sahne #${scene.orderNumber} SFX Kontrolü`}
          className="absolute left-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-white/[0.12] bg-[#111722] p-2.5 font-sans text-xs text-[#E2E8F0] shadow-2xl shadow-black/75 ring-1 ring-black/40 sm:w-80"
        >
          {/* Compact Header */}
          <div className="flex items-center justify-between gap-2 pb-2">
            <span className="text-[11px] font-semibold text-[#F1F5F9]">
              Sahne #{scene.orderNumber} · SFX
            </span>
            <button
              type="button"
              aria-label="Kapat"
              onClick={() => setOpen(false)}
              className="rounded p-0.5 text-[#64748B] transition-colors hover:bg-white/[0.06] hover:text-[#E2E8F0]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 1. Automatic Expected Effect Info */}
          <div className="mb-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-1.5 text-[11px]">
            {hasAuto ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[#94A3B8]">Otomatik: </span>
                  <span className="font-medium text-sky-200">{autoDisplayLabel}</span>
                  {isMuted && <span className="ml-1 text-[10px] text-[#64748B]">(susturuldu)</span>}
                  {hasCustom && <span className="ml-1 text-[10px] text-[#64748B]">(özel SFX aktif)</span>}
                </div>
                {autoMatch?.relPath && (
                  <button
                    type="button"
                    onClick={() => handleTogglePlay(autoMatch.relPath!)}
                    title="Otomatik eşleşen sesi dinle"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-sky-400/30 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20"
                  >
                    {playingPath === autoMatch.relPath ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Play className="h-2.5 w-2.5 fill-current" />
                    )}
                  </button>
                )}
              </div>
            ) : autoMatch?.blockedByDepictionShield ? (
              <span className="text-[#94A3B8]">
                Otomatik efekt yok ·{' '}
                <span className="text-emerald-300/85">
                  {autoMatch.blockedReason || 'Taş/kabartma kalkanı aktif'}
                </span>
              </span>
            ) : (
              <span className="text-[#64748B]">Bu sahnede otomatik Event-SFX tetiklenmiyor.</span>
            )}
          </div>

          {/* 2. One-click Mute Auto SFX + Reset */}
          <div className="mb-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (isMuted) {
                  onChangeSceneSfx({ muteAutoSfx: undefined });
                } else {
                  onChangeSceneSfx({ muteAutoSfx: true, customSfx: null });
                }
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                isMuted
                  ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-white/[0.2] hover:text-white'
              }`}
            >
              <VolumeX className="h-3 w-3 shrink-0" />
              <span>
                {isMuted ? 'Otomatik SFX Susturuldu' : "Bu Sahnede Otomatik SFX'i Sustur"}
              </span>
            </button>

            {hasOverride && (
              <button
                type="button"
                title="Varsayılana dön (özel SFX ve susturmayı temizle)"
                onClick={() => {
                  onChangeSceneSfx({ muteAutoSfx: undefined, customSfx: null });
                }}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.1] bg-[#0B0F17] px-2 py-1.5 text-[11px] text-[#94A3B8] transition-colors hover:border-[#D99B26]/45 hover:text-[#FDE68A]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>↺</span>
              </button>
            )}
          </div>

          {/* Optional Volume Control when Custom SFX is selected */}
          {hasCustom && scene.customSfx && (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-[#D99B26]/25 bg-[#D99B26]/8 px-2.5 py-1.5 text-[11px]">
              <span className="shrink-0 text-[#FDE68A]">Seviye</span>
              <input
                type="range"
                min={-30}
                max={-4}
                step={1}
                value={currentVolDb}
                onChange={(e) => {
                  const nextDb = Math.max(-30, Math.min(-4, Number(e.target.value)));
                  onChangeSceneSfx({
                    muteAutoSfx: undefined,
                    customSfx: {
                      ...scene.customSfx!,
                      volumeDb: nextDb,
                    },
                  });
                }}
                className="h-1 flex-1 cursor-pointer accent-[#D99B26]"
              />
              <span className="w-10 shrink-0 text-right font-mono text-[10px] tabular-nums text-[#FDE68A]">
                {currentVolDb} dB
              </span>
            </div>
          )}

          {/* 3. Real sfx-library/ Filter + Inline Play & Select */}
          <div className="relative mb-1.5">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#64748B]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="sfx-library/ içinde ara..."
              className="w-full rounded-md border border-white/[0.08] bg-[#0B0F17] py-1 pl-6 pr-2 text-[11px] text-[#E2E8F0] placeholder-[#64748B] focus:border-[#D99B26]/50 focus:outline-none"
            />
          </div>

          <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
            {isLoadingLibrary && libraryItems.length === 0 ? (
              <div className="py-4 text-center text-[11px] text-[#64748B]">
                SFX kütüphanesi taranıyor...
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="py-4 text-center text-[11px] text-[#64748B]">
                {libraryItems.length === 0
                  ? 'sfx-library/ içinde gerçek ses dosyası bulunamadı.'
                  : 'Aramanızla eşleşen ses yok.'}
              </div>
            ) : (
              filteredItems.map((item) => {
                const isSelected = scene.customSfx?.path === item.relPath;
                const isPlaying = playingPath === item.relPath;
                return (
                  <div
                    key={item.relPath}
                    className={`flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors ${
                      isSelected ? 'bg-[#D99B26]/14' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleTogglePlay(item.relPath)}
                      title={isPlaying ? 'Durdur' : `Dinle: ${item.relPath}`}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                        isPlaying
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                          : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-[#D99B26]/40 hover:text-[#FDE68A]'
                      }`}
                    >
                      {isPlaying ? (
                        <Square className="h-2.5 w-2.5 fill-current" />
                      ) : (
                        <Play className="h-2.5 w-2.5 fill-current" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-[11px] font-medium text-[#E2E8F0]"
                        title={item.relPath}
                      >
                        {item.name}
                      </p>
                      <p className="truncate font-mono text-[9px] text-[#64748B]">
                        {item.category}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        onChangeSceneSfx({
                          muteAutoSfx: undefined,
                          customSfx: {
                            path: item.relPath,
                            label: item.name,
                            volumeDb: currentVolDb,
                          },
                        });
                      }}
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                        isSelected
                          ? 'border-[#D99B26]/55 bg-[#D99B26]/25 text-[#FDE68A]'
                          : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/45 hover:text-[#FDE68A]'
                      }`}
                    >
                      {isSelected ? (
                        <span className="inline-flex items-center gap-0.5">
                          <Check className="h-2.5 w-2.5" />
                          Seçili
                        </span>
                      ) : (
                        'Seç'
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {hasOverride && (
            <div className="mt-2 border-t border-white/[0.07] pt-1.5 text-right">
              <button
                type="button"
                onClick={() => {
                  onChangeSceneSfx({ muteAutoSfx: undefined, customSfx: null });
                }}
                className="text-[10px] font-medium text-[#94A3B8] transition-colors hover:text-[#FDE68A]"
              >
                ↺ Varsayılana Dön
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
