import React, { useEffect, useState } from 'react';
import { Bell, Eye, MessageSquare, Plus, Sparkles, ThumbsUp, Trash2, Tv, X } from 'lucide-react';
import type {
  YoutubeCtaAnchor,
  YoutubeCtaPlacement,
  YoutubeCtaVariantId,
} from '../types/editor';
import {
  clampCtaCustomPercent,
  clampCtaDurationSec,
  clampCtaScale,
  createDefaultYoutubeCtaPlacement,
  formatCtaTimecode,
  getYoutubeCtaAnchorLabel,
  getYoutubeCtaVariantMeta,
  parseCtaTimecodeToSeconds,
  YOUTUBE_CTA_GRID_ANCHORS,
  YOUTUBE_CTA_MAX_CUSTOM_PERCENT,
  YOUTUBE_CTA_MAX_DURATION_SEC,
  YOUTUBE_CTA_MAX_SCALE,
  YOUTUBE_CTA_MIN_CUSTOM_PERCENT,
  YOUTUBE_CTA_MIN_DURATION_SEC,
  YOUTUBE_CTA_MIN_SCALE,
  YOUTUBE_CTA_VARIANTS,
} from '../utils/youtubeCtaCatalog';

export interface YoutubeCtaOverlayCardProps {
  placement: Pick<
    YoutubeCtaPlacement,
    'variantId' | 'customTitle' | 'customSubtitle'
  >;
  channelName?: string;
  compact?: boolean;
}

/**
 * Broadcast-safe flat 2D YouTube engagement card (zero 3D skew, zero heavy blur).
 * Shared 1:1 between the Step2Timeline live player preview and the modal mini previews.
 */
export const YoutubeCtaOverlayCard: React.FC<YoutubeCtaOverlayCardProps> = ({
  placement,
  channelName,
  compact = false,
}) => {
  const meta = getYoutubeCtaVariantMeta(placement.variantId);
  const titleText =
    placement.customTitle?.trim() ||
    (meta.id === 'subscribe_bell' || meta.id === 'triple_engage' || meta.id === 'minimal_badge'
      ? channelName?.trim() || meta.defaultTitle
      : meta.defaultTitle);
  const subtitleText = placement.customSubtitle?.trim() || meta.defaultSubtitle;

  if (meta.id === 'minimal_badge') {
    return (
      <div
        className={`inline-flex items-center gap-2 rounded-full border border-amber-300/35 bg-[#0B0F17]/82 text-[#F8FAFC] shadow-lg shadow-black/50 ${
          compact ? 'px-2.5 py-1 text-[10px]' : 'px-3.5 py-1.5 text-xs'
        }`}
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-400/20 text-[11px] text-amber-300">
          🏛️
        </span>
        <span className="max-w-[170px] truncate font-semibold tracking-tight">{titleText}</span>
        <span className="rounded-full bg-[#DC2626] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
          {subtitleText}
        </span>
      </div>
    );
  }

  if (meta.id === 'like_support') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-amber-400/35 bg-[#0E141F]/92 text-[#F8FAFC] shadow-xl shadow-black/60 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/40 bg-amber-500/18 text-amber-300">
          <ThumbsUp className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className={`truncate font-semibold text-[#F8FAFC] ${compact ? 'text-[11px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`truncate text-[#CBD5E1] ${compact ? 'text-[9px]' : 'text-[11px]'}`}>
            {subtitleText}
          </p>
        </div>
        <span className="shrink-0 rounded-md bg-amber-400 px-2 py-1 text-[10px] font-bold uppercase text-[#0B0F17]">
          BEĞEN
        </span>
      </div>
    );
  }

  if (meta.id === 'comment_question') {
    return (
      <div
        className={`flex items-start gap-2.5 rounded-xl border border-sky-400/40 bg-[#0E141F]/94 text-[#F8FAFC] shadow-xl shadow-black/60 ${
          compact ? 'max-w-[270px] px-2.5 py-1.5' : 'max-w-[360px] px-3.5 py-2.5'
        }`}
      >
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-400/35 bg-sky-500/18 text-sky-300">
          <MessageSquare className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[9px] font-bold uppercase tracking-wider text-sky-300">
            YORUMLARDA BULUŞALIM
          </p>
          <p className={`mt-0.5 font-semibold leading-snug text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`mt-0.5 text-[#94A3B8] ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
            {subtitleText}
          </p>
        </div>
      </div>
    );
  }

  if (meta.id === 'triple_engage') {
    return (
      <div
        className={`flex items-center gap-2 rounded-full border border-white/15 bg-[#0C111B]/94 text-white shadow-xl shadow-black/60 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-400/20 text-amber-300">
          <Sparkles className="h-3.5 w-3.5" />
        </span>
        <span className={`max-w-[140px] truncate font-semibold ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {titleText}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
          <ThumbsUp className="h-2.5 w-2.5" /> Beğen
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-[#DC2626] px-2.5 py-0.5 text-[10px] font-bold uppercase text-white">
          Abone Ol
        </span>
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-300/40 bg-amber-400/15 text-amber-200">
          <Bell className="h-3 w-3" />
        </span>
      </div>
    );
  }

  if (meta.id === 'archive_series') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border-l-4 border-[#D99B26] border-y border-r border-y-white/12 border-r-white/12 bg-[#0E141F]/94 text-[#F8FAFC] shadow-xl shadow-black/60 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#D99B26]/18 text-[#FDE68A]">
          <Tv className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[9px] font-bold uppercase tracking-wider text-[#D99B26]">
            BELGESEL SERİSİ
          </p>
          <p className={`truncate font-semibold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`truncate text-[#94A3B8] ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
            {subtitleText}
          </p>
        </div>
      </div>
    );
  }

  // Default: subscribe_bell
  return (
    <div
      className={`flex items-center gap-2.5 rounded-full border border-white/15 bg-[#0D131E]/94 text-[#F8FAFC] shadow-xl shadow-black/60 ${
        compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
      }`}
    >
      <div className="min-w-0">
        <p className={`truncate font-semibold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {titleText}
        </p>
        <p className={`truncate text-[#94A3B8] ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
          {subtitleText}
        </p>
      </div>
      <span className="shrink-0 rounded-full bg-[#DC2626] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
        ABONE OL
      </span>
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-300/40 bg-amber-400/18 text-amber-200">
        <Bell className="h-3 w-3" />
      </span>
    </div>
  );
};

interface YoutubeCtaManagerModalProps {
  isOpen: boolean;
  placements: YoutubeCtaPlacement[];
  youtubeCtaEnabled: boolean;
  currentPlaybackSec?: number;
  totalDurationSec?: number;
  channelName?: string;
  onChangePlacements: (next: YoutubeCtaPlacement[]) => void;
  onChangeYoutubeCtaEnabled?: (enabled: boolean) => void;
  onPreviewAtTime?: (sec: number) => void;
  onClose: () => void;
}

export const YoutubeCtaManagerModal: React.FC<YoutubeCtaManagerModalProps> = ({
  isOpen,
  placements,
  youtubeCtaEnabled,
  currentPlaybackSec = 0,
  totalDurationSec = 0,
  channelName,
  onChangePlacements,
  onChangeYoutubeCtaEnabled,
  onPreviewAtTime,
  onClose,
}) => {
  const [timeDrafts, setTimeDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const nextDrafts: Record<string, string> = {};
    placements.forEach((p) => {
      nextDrafts[p.id] = formatCtaTimecode(p.startSec);
    });
    setTimeDrafts(nextDrafts);
  }, [isOpen, placements]);

  if (!isOpen) return null;

  const updateItem = (id: string, patch: Partial<YoutubeCtaPlacement>) => {
    const next = placements.map((item) => {
      if (item.id !== id) return item;
      const merged: YoutubeCtaPlacement = { ...item, ...patch };
      if (merged.anchor === 'custom') {
        merged.customXPercent = clampCtaCustomPercent(merged.customXPercent ?? 80, 80);
        merged.customYPercent = clampCtaCustomPercent(merged.customYPercent ?? 84, 84);
      } else {
        delete merged.customXPercent;
        delete merged.customYPercent;
      }
      merged.durationSec = clampCtaDurationSec(merged.durationSec, 6);
      merged.scale = clampCtaScale(merged.scale ?? 1.0, 1.0);
      return merged;
    });
    onChangePlacements(next);
  };

  const handleAddPlacement = () => {
    const safeStart = Math.max(0, Math.round(currentPlaybackSec));
    const variantCycle: YoutubeCtaVariantId[] = YOUTUBE_CTA_VARIANTS.map((v) => v.id);
    const nextVariant = variantCycle[placements.length % variantCycle.length] || 'subscribe_bell';
    const created = createDefaultYoutubeCtaPlacement(safeStart, nextVariant);
    const next = [...placements, created].sort((a, b) => a.startSec - b.startSec);
    onChangePlacements(next);
  };

  const handleDeletePlacement = (id: string) => {
    onChangePlacements(placements.filter((item) => item.id !== id));
  };

  const handleCommitTimeDraft = (id: string, rawText: string) => {
    const parsed = parseCtaTimecodeToSeconds(rawText);
    if (parsed === null) {
      const existing = placements.find((p) => p.id === id);
      setTimeDrafts((prev) => ({
        ...prev,
        [id]: formatCtaTimecode(existing?.startSec ?? 0),
      }));
      return;
    }
    const maxCap = totalDurationSec > 0 ? Math.max(0, totalDurationSec - 1) : parsed;
    const clamped = Math.min(parsed, maxCap);
    updateItem(id, { startSec: Number(clamped.toFixed(2)) });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="youtube-cta-manager-title"
      onClick={onClose}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0F1520] shadow-2xl shadow-black/80"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div>
            <h2
              id="youtube-cta-manager-title"
              className="flex items-center gap-2 font-display text-base font-semibold text-[#F8FAFC]"
            >
              <span aria-hidden="true">📺</span>
              <span>YouTube Etkileşim Animasyonları ({placements.length})</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              6 farklı broadcast-kalitesi düz 2D şablon · İstediğiniz dakika ve 9 bölge / özel koordinatta.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAddPlacement}
              data-testid="add-youtube-cta-btn"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#D99B26] px-3.5 py-2 text-xs font-semibold text-[#0B0F17] transition-all hover:bg-[#E5AA38] active:scale-[0.98]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Yeni Etkileşim Ekle</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.05] text-[#94A3B8] transition-colors hover:border-white/25 hover:bg-white/[0.1] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Fallback Mode Info Banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#131A27] px-5 py-2.5 text-xs">
          {placements.length > 0 ? (
            <span className="text-emerald-300">
              ✓ Özel zamanlı yerleşimler aktif ({placements.length} kart). Final render ve canlı önizlemede tam seçtiğiniz saniye ve konumda görünür.
            </span>
          ) : (
            <span className="text-[#94A3B8]">
              Henüz özel yerleşim eklenmedi. Boşken mevcut otomatik YouTube CTA ayarı ({youtubeCtaEnabled ? 'Açık' : 'Kapalı'}) korunur.
            </span>
          )}
          {onChangeYoutubeCtaEnabled && placements.length === 0 && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={youtubeCtaEnabled}
                onChange={(e) => onChangeYoutubeCtaEnabled(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#D99B26]"
              />
              <span>Otomatik CTA (yedek)</span>
            </label>
          )}
        </div>

        {/* Body List */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {placements.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.12] bg-[#0B1018] px-6 py-10 text-center">
              <p className="text-sm font-medium text-[#E2E8F0]">
                İstediğiniz dakikaya kendi YouTube etkileşim kartlarınızı ekleyin
              </p>
              <p className="mt-1 max-w-md text-xs text-[#94A3B8]">
                Örneğin 02:15&apos;te Sol Alt&apos;ta Beğen kartı, 20:00&apos;da Alt Orta&apos;da Yorum Merak Sorusu veya 35:00&apos;da Sağ Üst&apos;te Belgesel Şeridi yerleştirebilirsiniz.
              </p>
              <button
                type="button"
                onClick={handleAddPlacement}
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#D99B26]/50 bg-[#D99B26]/15 px-4 py-2 text-xs font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>+ Yeni Etkileşim Ekle (Şu an: {formatCtaTimecode(currentPlaybackSec)})</span>
              </button>
            </div>
          ) : (
            placements.map((item, idx) => {
              const variantMeta = getYoutubeCtaVariantMeta(item.variantId);
              const draftVal = timeDrafts[item.id] ?? formatCtaTimecode(item.startSec);
              const isCustomAnchor = item.anchor === 'custom';
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-white/[0.1] bg-[#131A26] p-4 shadow-lg shadow-black/30"
                >
                  {/* Card Top Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#D99B26]/20 font-mono text-xs font-bold text-[#FDE68A]">
                        {idx + 1}
                      </span>
                      <span className="text-xs font-semibold text-[#F1F5F9]">
                        {variantMeta.label}
                      </span>
                      <span className="rounded-full border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#D99B26]">
                        {formatCtaTimecode(item.startSec)} · {item.durationSec}sn
                      </span>
                      <span className="rounded-full border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 text-[11px] text-[#94A3B8]">
                        {getYoutubeCtaAnchorLabel(item.anchor)}
                        {isCustomAnchor
                          ? ` (${Math.round(item.customXPercent ?? 80)}%, ${Math.round(item.customYPercent ?? 84)}%)`
                          : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {onPreviewAtTime && (
                        <button
                          type="button"
                          onClick={() => {
                            onPreviewAtTime(item.startSec + 0.25);
                            onClose();
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/12 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/22"
                        >
                          <Eye className="h-3 w-3" />
                          <span>Konumda Test Et</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeletePlacement(item.id)}
                        title="Bu etkileşim kartını sil"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition-colors hover:bg-rose-500/25"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Sil</span>
                      </button>
                    </div>
                  </div>

                  {/* Card Body Grid */}
                  <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-12">
                    {/* Left Column: Variant, Live Mini Preview, Time & Text */}
                    <div className="space-y-3 lg:col-span-7">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                          Etkileşim Şablonu
                        </label>
                        <select
                          value={item.variantId}
                          onChange={(e) =>
                            updateItem(item.id, {
                              variantId: e.target.value as YoutubeCtaVariantId,
                            })
                          }
                          className="w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3 py-2 text-xs text-[#F8FAFC] focus:border-[#D99B26]/65 focus:outline-none"
                        >
                          {YOUTUBE_CTA_VARIANTS.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Live Mini Preview */}
                      <div className="flex min-h-[68px] items-center justify-center rounded-lg border border-white/[0.08] bg-[#080C13] p-3">
                        <YoutubeCtaOverlayCard
                          placement={item}
                          channelName={channelName}
                          compact
                        />
                      </div>

                      {/* Time + Duration + Scale */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                            Başlangıç (DK:SN)
                          </label>
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={draftVal}
                              onChange={(e) =>
                                setTimeDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                              onBlur={(e) => handleCommitTimeDraft(item.id, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  handleCommitTimeDraft(item.id, draftVal);
                                }
                              }}
                              placeholder="20:00"
                              className="w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-[#F8FAFC] focus:border-[#D99B26]/65 focus:outline-none"
                            />
                            <button
                              type="button"
                              title={`Şu anki oynatıcı süresini al (${formatCtaTimecode(currentPlaybackSec)})`}
                              onClick={() => {
                                const snapped = Math.max(0, Math.round(currentPlaybackSec));
                                updateItem(item.id, { startSec: snapped });
                                setTimeDrafts((prev) => ({
                                  ...prev,
                                  [item.id]: formatCtaTimecode(snapped),
                                }));
                              }}
                              className="shrink-0 cursor-pointer rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 px-2 py-1.5 text-[11px] font-medium text-[#FDE68A] hover:bg-[#D99B26]/22"
                            >
                              📍 Al
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                            Ekranda Kalma ({YOUTUBE_CTA_MIN_DURATION_SEC}–{YOUTUBE_CTA_MAX_DURATION_SEC} sn)
                          </label>
                          <input
                            type="number"
                            min={YOUTUBE_CTA_MIN_DURATION_SEC}
                            max={YOUTUBE_CTA_MAX_DURATION_SEC}
                            step={0.5}
                            value={item.durationSec}
                            onChange={(e) =>
                              updateItem(item.id, {
                                durationSec: clampCtaDurationSec(Number(e.target.value), 6),
                              })
                            }
                            className="w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-[#F8FAFC] focus:border-[#D99B26]/65 focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                            Ölçek ({Math.round((item.scale ?? 1) * 100)}%)
                          </label>
                          <input
                            type="range"
                            min={YOUTUBE_CTA_MIN_SCALE}
                            max={YOUTUBE_CTA_MAX_SCALE}
                            step={0.05}
                            value={item.scale ?? 1.0}
                            onChange={(e) =>
                              updateItem(item.id, {
                                scale: clampCtaScale(Number(e.target.value), 1.0),
                              })
                            }
                            className="mt-2 w-full accent-[#D99B26]"
                          />
                        </div>
                      </div>

                      {/* Custom Title & Subtitle */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                            {item.variantId === 'comment_question'
                              ? 'Yorum / Merak Sorusu (İsteğe Bağlı)'
                              : 'Özel Başlık (İsteğe Bağlı)'}
                          </label>
                          <input
                            type="text"
                            value={item.customTitle || ''}
                            onChange={(e) =>
                              updateItem(item.id, {
                                customTitle: e.target.value.trim() ? e.target.value : undefined,
                              })
                            }
                            placeholder={variantMeta.defaultTitle}
                            className="w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder-[#475569] focus:border-[#D99B26]/65 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                            Alt Satır (İsteğe Bağlı)
                          </label>
                          <input
                            type="text"
                            value={item.customSubtitle || ''}
                            onChange={(e) =>
                              updateItem(item.id, {
                                customSubtitle: e.target.value.trim() ? e.target.value : undefined,
                              })
                            }
                            placeholder={variantMeta.defaultSubtitle}
                            className="w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder-[#475569] focus:border-[#D99B26]/65 focus:outline-none"
                          />
                        </div>
                      </div>

                      <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#CBD5E1]">
                        <input
                          type="checkbox"
                          checked={item.playClickSfx !== false}
                          onChange={(e) => updateItem(item.id, { playClickSfx: e.target.checked })}
                          className="h-3.5 w-3.5 accent-[#D99B26]"
                        />
                        <span>Hafif etkileşim tık sesi çal (varsayılan açık)</span>
                      </label>
                    </div>

                    {/* Right Column: 3x3 Visual Safe-Area Position Grid + Custom X/Y */}
                    <div className="space-y-2.5 lg:col-span-5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#94A3B8]">
                          Ekran Konumu (3×3 Güvenli Alan)
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateItem(item.id, {
                              anchor: isCustomAnchor ? 'bottom_right' : 'custom',
                              ...(isCustomAnchor
                                ? {}
                                : {
                                    customXPercent: item.customXPercent ?? 80,
                                    customYPercent: item.customYPercent ?? 84,
                                  }),
                            })
                          }
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                            isCustomAnchor
                              ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                              : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:text-white'
                          }`}
                        >
                          🎯 Özel Koordinat
                        </button>
                      </div>

                      {/* 3x3 Grid */}
                      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.08] bg-[#090D14] p-2">
                        {YOUTUBE_CTA_GRID_ANCHORS.map((zone) => {
                          const selected = item.anchor === zone.id;
                          return (
                            <button
                              key={zone.id}
                              type="button"
                              onClick={() =>
                                updateItem(item.id, { anchor: zone.id as YoutubeCtaAnchor })
                              }
                              className={`cursor-pointer rounded-lg border px-2 py-2.5 text-[11px] font-medium transition-all ${
                                selected
                                  ? 'border-[#D99B26] bg-[#D99B26]/22 text-[#FDE68A] shadow-sm'
                                  : 'border-white/[0.07] bg-[#111723] text-[#94A3B8] hover:border-white/20 hover:text-white'
                              }`}
                            >
                              {zone.shortLabel}
                            </button>
                          );
                        })}
                      </div>

                      {/* Custom Coordinate Sliders */}
                      {isCustomAnchor && (
                        <div className="space-y-2 rounded-lg border border-[#D99B26]/30 bg-[#0B0F17] p-2.5">
                          <div className="flex items-center justify-between text-[11px] text-[#CBD5E1]">
                            <span>Yatay (X%)</span>
                            <span className="font-mono text-[#FDE68A]">
                              {Math.round(item.customXPercent ?? 80)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={YOUTUBE_CTA_MIN_CUSTOM_PERCENT}
                            max={YOUTUBE_CTA_MAX_CUSTOM_PERCENT}
                            step={1}
                            value={item.customXPercent ?? 80}
                            onChange={(e) =>
                              updateItem(item.id, {
                                customXPercent: clampCtaCustomPercent(Number(e.target.value), 80),
                              })
                            }
                            className="w-full accent-[#D99B26]"
                          />
                          <div className="flex items-center justify-between text-[11px] text-[#CBD5E1]">
                            <span>Dikey (Y%)</span>
                            <span className="font-mono text-[#FDE68A]">
                              {Math.round(item.customYPercent ?? 84)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={YOUTUBE_CTA_MIN_CUSTOM_PERCENT}
                            max={YOUTUBE_CTA_MAX_CUSTOM_PERCENT}
                            step={1}
                            value={item.customYPercent ?? 84}
                            onChange={(e) =>
                              updateItem(item.id, {
                                customYPercent: clampCtaCustomPercent(Number(e.target.value), 84),
                              })
                            }
                            className="w-full accent-[#D99B26]"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#0B0F17] px-5 py-3">
          <span className="text-[11px] text-[#64748B]">
            Tüm değişiklikler otomatik olarak timeline.json ve Ctrl+Z / Ctrl+Y geçmişine kaydedilir.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-white/[0.14] bg-white/[0.07] px-4 py-1.5 text-xs font-medium text-[#F1F5F9] transition-colors hover:bg-white/[0.14]"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
};
