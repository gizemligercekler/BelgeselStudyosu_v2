import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  Eye,
  Flame,
  MessageSquare,
  Play,
  Plus,
  Share2,
  ThumbsUp,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import type {
  YoutubeCtaAnchor,
  YoutubeCtaPlacement,
  YoutubeCtaVariantId,
} from '../types/editor';
import {
  clampCtaCustomPercent,
  clampCtaDurationSec,
  clampCtaScale,
  computeNextYoutubeCtaStartSec,
  createDefaultYoutubeCtaPlacement,
  formatCtaTimecode,
  getYoutubeCtaAnchorLabel,
  getYoutubeCtaChannelInitials,
  getYoutubeCtaVariantMeta,
  isChannelBrandedCtaVariant,
  isGenericCtaChannelPlaceholder,
  isValidRealCtaChannelName,
  parseCtaTimecodeToSeconds,
  resolveYoutubeCtaChannelName,
  resolveYoutubeCtaDisplayTitle,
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
  logoUrl?: string | null;
  compact?: boolean;
  /** Live playback elapsed seconds inside this CTA's [0..durationSec] window */
  elapsedSec?: number;
  durationSec?: number;
}

/**
 * Broadcast-safe flat 2D YouTube engagement card (v5.2.6: dynamic project channel name & real logo
 * 100% WYSIWYG across all 10 templates with broken-image-free red/white YouTube fallback).
 */
export const YoutubeCtaOverlayCard: React.FC<YoutubeCtaOverlayCardProps> = ({
  placement,
  channelName,
  logoUrl,
  compact = false,
  elapsedSec,
  durationSec = 6.0,
}) => {
  const [logoImgError, setLogoImgError] = useState(false);

  useEffect(() => {
    setLogoImgError(false);
  }, [logoUrl]);

  const meta = getYoutubeCtaVariantMeta(placement.variantId);
  const realChannelName = resolveYoutubeCtaChannelName(channelName, '');
  const titleText = resolveYoutubeCtaDisplayTitle(placement, realChannelName || undefined);
  const subtitleText = placement.customSubtitle?.trim() || meta.defaultSubtitle;
  const trimmedLogoUrl = typeof logoUrl === 'string' ? logoUrl.trim() : '';
  const showRealLogo = Boolean(trimmedLogoUrl) && !logoImgError;
  const channelInitials = getYoutubeCtaChannelInitials(realChannelName);

  // Deterministic live animation phase when playing (0..1 across durationSec)
  const isLivePlayback = typeof elapsedSec === 'number' && Number.isFinite(elapsedSec);
  const dur = Math.max(2.0, Number(durationSec) || 6.0);
  const relT = isLivePlayback ? Math.max(0, Math.min(dur, elapsedSec)) : -1;
  const click1Done = isLivePlayback && relT >= Math.min(1.5, dur * 0.28);
  const click2Done = isLivePlayback && relT >= Math.min(2.8, dur * 0.50);
  const click3Done = isLivePlayback && relT >= Math.min(3.9, dur * 0.68);
  const pulseCls = isLivePlayback ? '' : 'animate-pulse';

  const renderBrandVisual = (fallbackIcon?: React.ReactNode, isActiveAccent = false) => {
    const sizeCls = compact ? 'h-7 w-7' : 'h-9 w-9';
    if (showRealLogo) {
      return (
        <span className="relative inline-flex shrink-0 items-center justify-center">
          <span
            className={`inline-flex overflow-hidden rounded-full border border-white/35 bg-[#0B0E15] shadow-md shadow-black/50 ${sizeCls}`}
          >
            <img
              src={trimmedLogoUrl}
              alt={realChannelName || 'Kanal Logosu'}
              onError={() => setLogoImgError(true)}
              className="h-full w-full object-cover"
            />
          </span>
          <span
            aria-hidden="true"
            className={`absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-sm bg-[#FF0033] text-white ring-1 ring-[#0B0E15] ${
              compact ? 'h-3 w-3.5' : 'h-3.5 w-4'
            }`}
          >
            <Play className={compact ? 'h-1.5 w-1.5 fill-white' : 'h-2 w-2 fill-white'} />
          </span>
        </span>
      );
    }

    if (fallbackIcon) {
      return (
        <div
          className={`flex shrink-0 items-center justify-center rounded-lg border transition-colors duration-300 ${sizeCls} ${
            isActiveAccent
              ? 'border-[#FF0033] bg-[#FF0033] text-white'
              : 'border-[#FF0033]/55 bg-[#FF0033]/18 text-white'
          }`}
        >
          {fallbackIcon}
        </div>
      );
    }

    return (
      <span
        className={`flex shrink-0 items-center justify-center rounded-full border border-[#FF0033]/75 bg-[#FF0033] font-black text-white shadow-sm shadow-[#FF0033]/40 ${sizeCls} ${
          compact ? 'text-[10px]' : 'text-xs'
        }`}
      >
        {channelInitials ? (
          <span>{channelInitials}</span>
        ) : (
          <Play className={compact ? 'h-3 w-3 fill-white' : 'h-3.5 w-3.5 fill-white'} />
        )}
      </span>
    );
  };

  const formatEyebrow = (baseEyebrow: string) =>
    realChannelName ? `${realChannelName} · ${baseEyebrow}` : baseEyebrow;

  const renderRedWhiteBtn = (
    idleLabel: string,
    clickedLabel: string,
    clicked: boolean,
    variantStyle: 'red' | 'white' | 'ghost',
    icon?: React.ReactNode
  ) => {
    const cls =
      variantStyle === 'red'
        ? clicked
          ? 'bg-white text-[#0B0E15] border-white scale-105'
          : 'bg-[#FF0033] text-white border-[#FF0033]'
        : clicked
          ? 'bg-[#FF0033] text-white border-[#FF0033] scale-105'
          : variantStyle === 'white'
            ? 'bg-white text-[#0B0E15] border-white'
            : 'bg-white/12 text-white border-white/35';
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border font-extrabold uppercase tracking-wide transition-all duration-300 ${
          compact ? 'px-2 py-0.5 text-[9.5px]' : 'px-2.5 py-1 text-[10.5px]'
        } ${cls}`}
      >
        {icon}
        <span>{clicked ? clickedLabel : idleLabel}</span>
        {clicked && variantStyle === 'red' && (
          <span className="font-black text-[#FF0033]">✓</span>
        )}
      </span>
    );
  };

  if (meta.id === 'minimal_badge') {
    return (
      <div
        className={`inline-flex items-center gap-2 rounded-full border border-white/25 bg-[#0B0E15]/92 text-white shadow-lg shadow-black/60 ${
          compact ? 'px-2.5 py-1 text-[10px]' : 'px-3.5 py-1.5 text-xs'
        }`}
      >
        {renderBrandVisual()}
        <span className="max-w-[170px] truncate font-bold tracking-tight">{titleText}</span>
        {renderRedWhiteBtn(subtitleText || 'ABONE OL', 'ABONE OLUNDU', click1Done, 'red')}
      </div>
    );
  }

  if (meta.id === 'like_support') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-white/20 border-l-4 border-l-[#FF0033] bg-[#0B0E15]/93 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        {renderBrandVisual(<ThumbsUp className="h-4 w-4" />, click1Done)}
        <div className="min-w-0 flex-1">
          {realChannelName && (
            <p className="truncate text-[9px] font-extrabold uppercase tracking-wider text-[#FF0033]">
              {realChannelName}
            </p>
          )}
          <p className={`truncate font-bold text-white ${compact ? 'text-[10.5px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`truncate text-slate-200 ${compact ? 'text-[9px]' : 'text-[10.5px]'}`}>
            {subtitleText}
          </p>
        </div>
        {renderRedWhiteBtn(
          'BEĞEN',
          'BEĞENİLDİ',
          click1Done,
          'white',
          <ThumbsUp className={`h-2.5 w-2.5 ${pulseCls}`} />
        )}
      </div>
    );
  }

  if (meta.id === 'comment_question') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-white/20 border-l-4 border-l-[#FF0033] bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'max-w-[295px] px-2.5 py-1.5' : 'max-w-[390px] px-3.5 py-2.5'
        }`}
      >
        {renderBrandVisual(<MessageSquare className="h-3.5 w-3.5" />)}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[9px] font-extrabold uppercase tracking-wider text-[#FF0033]">
            {formatEyebrow('YORUMLARDA BULUŞALIM')}
          </p>
          <p className={`mt-0.5 font-bold leading-snug text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`mt-0.5 text-slate-300 ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
            {subtitleText}
          </p>
        </div>
        {renderRedWhiteBtn('YORUM YAP', 'YORUM YAZ', click1Done, 'red')}
      </div>
    );
  }

  if (meta.id === 'triple_engage') {
    return (
      <div
        className={`flex items-center gap-2 rounded-full border border-white/22 bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
      >
        {renderBrandVisual()}
        <span className={`max-w-[130px] truncate font-bold ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {titleText}
        </span>
        {renderRedWhiteBtn(
          'BEĞEN',
          'BEĞENİLDİ',
          click1Done,
          'white',
          <ThumbsUp className="h-2.5 w-2.5" />
        )}
        {renderRedWhiteBtn('ABONE OL', 'ABONE OLUNDU', click2Done, 'red')}
        <span
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-all duration-300 ${
            click3Done
              ? 'scale-110 border-[#FF0033] bg-[#FF0033] text-white'
              : 'border-white/35 bg-white/12 text-white'
          }`}
        >
          <Bell className={`h-3 w-3 ${click3Done ? 'animate-bounce' : pulseCls}`} />
        </span>
      </div>
    );
  }

  if (meta.id === 'archive_series') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-white/20 border-l-4 border-l-[#FF0033] bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        {renderBrandVisual(<Tv className="h-4 w-4" />)}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[9px] font-extrabold uppercase tracking-wider text-[#FF0033]">
            {formatEyebrow('BELGESEL ARŞİVİ')}
          </p>
          <p className={`truncate font-bold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
          <p className={`truncate text-slate-300 ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
            {subtitleText}
          </p>
        </div>
        {renderRedWhiteBtn('TAKİP ET', 'TAKİPTE', click1Done, 'red')}
      </div>
    );
  }

  if (meta.id === 'subscribe_like_pair') {
    return (
      <div
        className={`flex items-center gap-2 rounded-full border border-white/22 bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
      >
        {renderBrandVisual()}
        <div className="min-w-0">
          <p className={`max-w-[140px] truncate font-bold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
          {!compact && (
            <p className="max-w-[160px] truncate text-[10px] text-slate-300">{subtitleText}</p>
          )}
        </div>
        {renderRedWhiteBtn('ABONE OL', 'ABONE OLUNDU', click1Done, 'red')}
        {renderRedWhiteBtn(
          'BEĞEN',
          'BEĞENİLDİ',
          click2Done,
          'white',
          <ThumbsUp className="h-2.5 w-2.5" />
        )}
      </div>
    );
  }

  if (meta.id === 'like_comment_pair') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-white/20 border-l-4 border-l-[#FF0033] bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        {renderBrandVisual(<ThumbsUp className="h-3.5 w-3.5" />, click1Done)}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[9px] font-extrabold uppercase tracking-wider text-[#FF0033]">
            {formatEyebrow('İZLEYİCİ ETKİLEŞİMİ')}
          </p>
          <p className={`truncate font-bold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
        </div>
        {renderRedWhiteBtn(
          'BEĞEN',
          'BEĞENİLDİ',
          click1Done,
          'white',
          <ThumbsUp className="h-2.5 w-2.5" />
        )}
        {renderRedWhiteBtn(
          'YORUM YAP',
          'YORUM YAZ',
          click2Done,
          'red',
          <MessageSquare className="h-2.5 w-2.5" />
        )}
      </div>
    );
  }

  if (meta.id === 'hype_subscribe_bar') {
    return (
      <div
        className={`flex items-center gap-2 rounded-full border border-white/22 bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
      >
        {renderBrandVisual()}
        <span className={`max-w-[120px] truncate font-bold ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {titleText}
        </span>
        {renderRedWhiteBtn(
          'HYPE',
          'HYPE +1',
          click1Done,
          'white',
          <Flame className={`h-2.5 w-2.5 ${click1Done ? 'text-white' : 'text-[#FF0033]'} ${pulseCls}`} />
        )}
        {renderRedWhiteBtn('ABONE OL', 'ABONE OLUNDU', click2Done, 'red')}
        {renderRedWhiteBtn(
          'BEĞEN',
          'BEĞENİLDİ',
          click3Done,
          'ghost',
          <ThumbsUp className="h-2.5 w-2.5" />
        )}
      </div>
    );
  }

  if (meta.id === 'share_save_card') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl border border-white/20 border-l-4 border-l-[#FF0033] bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        }`}
      >
        {renderBrandVisual(<Bookmark className="h-3.5 w-3.5" />, click2Done)}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[9px] font-extrabold uppercase tracking-wider text-[#FF0033]">
            {formatEyebrow('ARŞİVLE & PAYLAŞ')}
          </p>
          <p className={`truncate font-bold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
            {titleText}
          </p>
        </div>
        {renderRedWhiteBtn(
          'PAYLAŞ',
          'PAYLAŞILDI',
          click1Done,
          'white',
          <Share2 className="h-2.5 w-2.5" />
        )}
        {renderRedWhiteBtn(
          'KAYDET',
          'KAYDEDİLDİ',
          click2Done,
          'red',
          <Bookmark className="h-2.5 w-2.5" />
        )}
      </div>
    );
  }

  // Default: subscribe_bell
  return (
    <div
      className={`flex items-center gap-2.5 rounded-full border border-white/22 bg-[#0B0E15]/94 text-white shadow-xl shadow-black/65 ${
        compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
      }`}
    >
      {renderBrandVisual()}
      <div className="min-w-0">
        <p className={`truncate font-bold text-white ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {titleText}
        </p>
        <p className={`truncate text-slate-300 ${compact ? 'text-[9px]' : 'text-[10px]'}`}>
          {subtitleText}
        </p>
      </div>
      {renderRedWhiteBtn('ABONE OL', 'ABONE OLUNDU', click1Done, 'red')}
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-all duration-300 ${
          click2Done
            ? 'scale-110 border-[#FF0033] bg-[#FF0033] text-white'
            : 'border-white/35 bg-white/12 text-white'
        }`}
      >
        <Bell className={`h-3 w-3 ${click2Done ? 'animate-bounce' : pulseCls}`} />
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
  logoUrl?: string | null;
  onSaveProjectChannelName?: (nextChannelName: string) => void | Promise<void>;
  onChangePlacements: (next: YoutubeCtaPlacement[]) => void;
  onChangeYoutubeCtaEnabled?: (enabled: boolean) => void;
  onPreviewAtTime?: (sec: number) => void;
  onClose: () => void;
}

const CHANNEL_NAME_DEBOUNCE_MS = 600;

export const YoutubeCtaManagerModal: React.FC<YoutubeCtaManagerModalProps> = ({
  isOpen,
  placements,
  youtubeCtaEnabled,
  currentPlaybackSec = 0,
  totalDurationSec = 0,
  channelName,
  logoUrl,
  onSaveProjectChannelName,
  onChangePlacements,
  onChangeYoutubeCtaEnabled,
  onPreviewAtTime,
  onClose,
}) => {
  const [timeDrafts, setTimeDrafts] = useState<Record<string, string>>({});
  const activeChannelBrand = resolveYoutubeCtaChannelName(channelName, '');
  const [channelDraft, setChannelDraft] = useState<string>(activeChannelBrand);
  const [channelSaveStatus, setChannelSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const channelDebounceTimerRef = useRef<number | null>(null);
  const channelDirtyRef = useRef<boolean>(false);
  const latestChannelDraftRef = useRef<string>(activeChannelBrand);
  const lastCommittedChannelRef = useRef<string>(activeChannelBrand);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (channelDebounceTimerRef.current !== null) {
        window.clearTimeout(channelDebounceTimerRef.current);
        channelDebounceTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      if (channelDebounceTimerRef.current !== null) {
        window.clearTimeout(channelDebounceTimerRef.current);
        channelDebounceTimerRef.current = null;
      }
      channelDirtyRef.current = false;
      setChannelSaveStatus('idle');
      return;
    }
    if (!channelDirtyRef.current) {
      setChannelDraft(activeChannelBrand);
      latestChannelDraftRef.current = activeChannelBrand;
      lastCommittedChannelRef.current = activeChannelBrand;
    }
  }, [isOpen, activeChannelBrand]);

  const flushChannelNameSave = useCallback(
    async (rawVal?: string): Promise<void> => {
      if (channelDebounceTimerRef.current !== null) {
        window.clearTimeout(channelDebounceTimerRef.current);
        channelDebounceTimerRef.current = null;
      }
      if (!onSaveProjectChannelName) return;
      const targetRaw = rawVal !== undefined ? rawVal : latestChannelDraftRef.current;
      const trimmed = targetRaw.trim().slice(0, 80);

      // v5.2.20: Never auto-save a 1-character partial fragment (e.g. "S")
      if (trimmed.length > 0 && trimmed.length < 2) {
        if (isMountedRef.current) {
          setChannelSaveStatus('idle');
        }
        return;
      }
      if (!channelDirtyRef.current && trimmed === lastCommittedChannelRef.current) {
        return;
      }

      channelDirtyRef.current = false;
      lastCommittedChannelRef.current = trimmed;
      if (isMountedRef.current) {
        setChannelSaveStatus('saving');
      }
      try {
        await Promise.resolve(onSaveProjectChannelName(trimmed));
        if (
          isMountedRef.current &&
          latestChannelDraftRef.current.trim().slice(0, 80) === trimmed
        ) {
          setChannelSaveStatus(trimmed.length >= 2 ? 'saved' : 'idle');
        }
      } catch {
        if (isMountedRef.current) {
          setChannelSaveStatus('idle');
        }
      }
    },
    [onSaveProjectChannelName]
  );

  const handleCloseWithFlush = useCallback(async () => {
    await flushChannelNameSave(latestChannelDraftRef.current);
    onClose();
  }, [flushChannelNameSave, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleCloseWithFlush();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleCloseWithFlush]);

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

  const nextAppendStartSec = computeNextYoutubeCtaStartSec(
    placements,
    totalDurationSec,
    currentPlaybackSec
  );

  const handleAddPlacement = () => {
    const nextStart = computeNextYoutubeCtaStartSec(
      placements,
      totalDurationSec,
      currentPlaybackSec
    );
    const variantCycle: YoutubeCtaVariantId[] = YOUTUBE_CTA_VARIANTS.map((v) => v.id);
    const nextVariant = variantCycle[placements.length % variantCycle.length] || 'subscribe_bell';
    const created = createDefaultYoutubeCtaPlacement(nextStart, nextVariant);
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

  const livePreviewChannelName = isValidRealCtaChannelName(channelDraft)
    ? channelDraft.trim()
    : activeChannelBrand || channelName;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="youtube-cta-manager-title"
      onClick={() => void handleCloseWithFlush()}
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
              10 farklı kırmızı-beyaz hareketli 2D şablon · İmleçli tıklama + 9 bölge / özel koordinat.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAddPlacement}
              data-testid="add-youtube-cta-btn"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#FF0033] px-3.5 py-2 text-xs font-semibold text-white transition-all hover:bg-[#E0002D] active:scale-[0.98]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>
                Yeni Etkileşim Ekle ({formatCtaTimecode(nextAppendStartSec)})
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleCloseWithFlush()}
              aria-label="Kapat"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.05] text-[#94A3B8] transition-colors hover:border-white/25 hover:bg-white/[0.1] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Fallback Mode Info Banner + Active Project Channel Brand */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#131A27] px-5 py-2.5 text-xs">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {placements.length > 0 ? (
              <span className="text-emerald-300">
                ✓ Özel zamanlı yerleşimler aktif ({placements.length} kart).
              </span>
            ) : (
              <span className="text-[#94A3B8]">
                Henüz özel yerleşim eklenmedi. Otomatik CTA: {youtubeCtaEnabled ? 'Açık' : 'Kapalı'}.
              </span>
            )}
            {onChangeYoutubeCtaEnabled && placements.length === 0 && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={youtubeCtaEnabled}
                  onChange={(e) => onChangeYoutubeCtaEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#D99B26]"
                />
                <span>Otomatik CTA</span>
              </label>
            )}
          </div>
          {onSaveProjectChannelName && (
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2">
                <span className="whitespace-nowrap text-[11px] font-medium text-[#94A3B8]">
                  Proje Kanal Adı:
                </span>
                <input
                  type="text"
                  data-testid="cta-project-channel-name-input"
                  value={channelDraft}
                  onChange={(e) => {
                    const val = e.target.value.slice(0, 80);
                    setChannelDraft(val);
                    latestChannelDraftRef.current = val;
                    channelDirtyRef.current = true;
                    if (channelDebounceTimerRef.current !== null) {
                      window.clearTimeout(channelDebounceTimerRef.current);
                      channelDebounceTimerRef.current = null;
                    }
                    const trimmed = val.trim();
                    if (trimmed.length > 0 && trimmed.length < 2) {
                      setChannelSaveStatus('idle');
                      return;
                    }
                    setChannelSaveStatus('saving');
                    channelDebounceTimerRef.current = window.setTimeout(() => {
                      channelDebounceTimerRef.current = null;
                      void flushChannelNameSave(latestChannelDraftRef.current);
                    }, CHANNEL_NAME_DEBOUNCE_MS);
                  }}
                  onBlur={() => {
                    void flushChannelNameSave(latestChannelDraftRef.current);
                  }}
                  placeholder="Kanal adınızı yazın"
                  className="w-44 rounded-md border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D99B26]/65 focus:outline-none sm:w-52"
                />
              </label>
              <span
                data-testid="cta-channel-save-status"
                className="min-w-[78px] whitespace-nowrap text-[10.5px] font-medium"
              >
                {channelDraft.trim().length === 1 ? (
                  <span className="text-amber-300/85">En az 2 harf</span>
                ) : channelSaveStatus === 'saving' ? (
                  <span className="text-amber-300">Kaydediliyor...</span>
                ) : channelSaveStatus === 'saved' ? (
                  <span className="text-emerald-300">✓ Kaydedildi</span>
                ) : null}
              </span>
            </div>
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
                            void handleCloseWithFlush();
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
                          channelName={livePreviewChannelName}
                          logoUrl={logoUrl}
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
                              : isChannelBrandedCtaVariant(item.variantId)
                                ? 'Özel Kanal Adı / Başlık (Boş: Proje Markası)'
                                : 'Özel Başlık (İsteğe Bağlı)'}
                          </label>
                          <input
                            type="text"
                            value={
                              isGenericCtaChannelPlaceholder(item.customTitle)
                                ? ''
                                : item.customTitle || ''
                            }
                            onChange={(e) =>
                              updateItem(item.id, {
                                customTitle: e.target.value.trim() ? e.target.value : undefined,
                              })
                            }
                            placeholder={
                              isChannelBrandedCtaVariant(item.variantId)
                                ? activeChannelBrand || variantMeta.defaultTitle
                                : variantMeta.defaultTitle
                            }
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
                          const selected = item.anchor === zone.anchor;
                          return (
                            <button
                              key={zone.anchor}
                              type="button"
                              onClick={() =>
                                updateItem(item.id, { anchor: zone.anchor as YoutubeCtaAnchor })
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
            data-testid="youtube-cta-modal-confirm-btn"
            onClick={() => void handleCloseWithFlush()}
            className="cursor-pointer rounded-lg border border-white/[0.14] bg-white/[0.07] px-4 py-1.5 text-xs font-medium text-[#F1F5F9] transition-colors hover:bg-white/[0.14]"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
};
