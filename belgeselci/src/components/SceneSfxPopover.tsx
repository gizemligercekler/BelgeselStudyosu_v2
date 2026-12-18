import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Play, Search, Square, Volume2, X } from 'lucide-react';
import {
  AutoSfxPlanPreviewItem,
  RealSfxEvent,
  SceneCustomSfxConfig,
  SfxLibraryEntryItem,
  TimelineScene,
} from '../types/editor';
import { getSfxPreviewUrl } from '../services/editorApi';
import { lookupUserSfxDefaultDbForRealSfx } from '../utils/sfxMatcher';
import {
  computeViewportPopoverPosition,
  type ViewportPopoverPosition,
} from '../utils/popoverPosition';
import {
  MAX_ACTIVE_FLAT_SFX,
  appendLibraryItemToFlatSfxList,
  buildActiveFlatSfxList,
  buildResetAutoSfxPatch,
  clampFlatSfxDb,
  normalizeFlatSfxPathKey,
  serializeFlatSfxListToScenePatch,
  type ActiveFlatSfxItem,
} from '../utils/sfxFlatList';

export const SCENE_SFX_MIN_DB = -30;
export const SCENE_SFX_MAX_DB = -4;
export const SCENE_SFX_DEFAULT_CUSTOM_DB = -18;
export const SCENE_SFX_DEFAULT_AUTO_DB = -14;
export const SCENE_EXTRA_SFX_MIN_DB = -40;
export const SCENE_EXTRA_SFX_MAX_DB = 0;

export function clampSceneSfxDb(db: number): number {
  if (!Number.isFinite(db)) return SCENE_SFX_DEFAULT_CUSTOM_DB;
  return Math.max(SCENE_SFX_MIN_DB, Math.min(SCENE_SFX_MAX_DB, Math.round(db)));
}

export function clampExtraSfxDb(db: number): number {
  if (!Number.isFinite(db)) return SCENE_SFX_DEFAULT_CUSTOM_DB;
  return Math.max(SCENE_EXTRA_SFX_MIN_DB, Math.min(SCENE_EXTRA_SFX_MAX_DB, Math.round(db)));
}

function dbToFlatPreviewGain(db: number): number {
  const clamped = clampFlatSfxDb(db, SCENE_SFX_DEFAULT_CUSTOM_DB);
  const gain = Math.pow(10, clamped / 20);
  return Math.max(0.04, Math.min(1.0, Number(gain.toFixed(4))));
}

/**
 * Converts a scene SFX level (-30..-4 dB) to a perceptual HTMLAudioElement volume (0.05..1.0).
 */
export function dbToPreviewGain(db: number): number {
  const clamped = clampSceneSfxDb(db);
  const gain = Math.pow(10, (clamped - SCENE_SFX_MAX_DB) / 20);
  return Math.max(0.05, Math.min(1.0, Number(gain.toFixed(4))));
}

export function dbToLevelPercent(db: number): number {
  const clamped = clampSceneSfxDb(db);
  return Math.round(((clamped - SCENE_SFX_MIN_DB) / (SCENE_SFX_MAX_DB - SCENE_SFX_MIN_DB)) * 100);
}

interface SceneSfxPopoverProps {
  scene: TimelineScene;
  autoMatch?: AutoSfxPlanPreviewItem | null;
  matchedRealSfx?: RealSfxEvent | null;
  libraryItems: SfxLibraryEntryItem[];
  isLoadingLibrary?: boolean;
  onEnsureLibraryLoaded?: () => void;
  matchingSceneCount?: number;
  getMatchingSceneCount?: (sfxPath: string) => number;
  savedUserDefaultDb?: number | null;
  userSfxDefaults?: Record<string, number> | null;
  onBatchApplySameSfx?: (params: {
    targetSfxPath: string;
    volumeDb?: number | null;
    muteAutoSfx?: boolean;
  }) => void;
  onSaveUserSfxDefault?: (targetSfxPath: string, volumeDb: number | null) => void;
  /** v5.2.0: Canlı oynatıcı altı paneli vb. için özel tetikleyici görünümü */
  triggerLabel?: string;
  triggerClassName?: string;
  triggerTestId?: string;
  popoverAlign?: 'left' | 'right';
  onChangeSceneSfx: (patch: {
    muteAutoSfx?: boolean;
    sfxLocked?: boolean;
    customSfx?: SceneCustomSfxConfig | null;
    extraSfx?: SceneCustomSfxConfig[];
    sfxVolumeDb?: number | null;
  }) => void;
}

export const SceneSfxPopover: React.FC<SceneSfxPopoverProps> = ({
  scene,
  autoMatch = null,
  matchedRealSfx = null,
  libraryItems,
  isLoadingLibrary = false,
  onEnsureLibraryLoaded,
  matchingSceneCount = 0,
  getMatchingSceneCount,
  savedUserDefaultDb = null,
  userSfxDefaults = null,
  onBatchApplySameSfx,
  onSaveUserSfxDefault,
  triggerLabel,
  triggerClassName,
  triggerTestId,
  popoverAlign = 'left',
  onChangeSceneSfx,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [expandedOptionsKey, setExpandedOptionsKey] = useState<string | null>(null);
  const [applyAllByPath, setApplyAllByPath] = useState<Record<string, boolean>>({});
  const [popoverLayout, setPopoverLayout] = useState<{
    pos: ViewportPopoverPosition;
    bottomAnchorPx: number | null;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const activeFlatList = useMemo<ActiveFlatSfxItem[]>(
    () =>
      buildActiveFlatSfxList({
        scene,
        matchedRealSfx,
        autoMatch,
        userDefaults: userSfxDefaults,
        savedUserDefaultDb,
      }),
    [scene, matchedRealSfx, autoMatch, userSfxDefaults, savedUserDefaultDb]
  );

  const activePathKeyMap = useMemo(() => {
    const map = new Map<string, ActiveFlatSfxItem>();
    for (const item of activeFlatList) {
      map.set(normalizeFlatSfxPathKey(item.path), item);
    }
    return map;
  }, [activeFlatList]);

  const isMuted = scene.muteAutoSfx === true;
  const activeCount = activeFlatList.length;
  const isAtMaxLimit = activeCount >= MAX_ACTIVE_FLAT_SFX;

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
    }
    setPlayingPath(null);
  };

  const updatePopoverPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const desiredWidth = vw < 640 ? 320 : 384;
    const pos = computeViewportPopoverPosition({
      anchorRect: rect,
      popoverWidth: desiredWidth,
      popoverMaxHeight: 540,
      viewportWidth: vw,
      viewportHeight: vh,
      gap: 8,
      margin: 12,
      align: popoverAlign,
    });
    const spaceAbove = rect.top - 8;
    const bottomAnchorPx =
      pos.placement === 'top' && spaceAbove - 12 >= 180
        ? Math.round(Math.max(12, vh - spaceAbove))
        : null;
    setPopoverLayout({ pos, bottomAnchorPx });
  }, [popoverAlign]);

  useLayoutEffect(() => {
    if (!open) {
      setPopoverLayout(null);
      return;
    }
    updatePopoverPosition();
  }, [open, updatePopoverPosition]);

  useEffect(() => {
    if (!open) {
      stopPreview();
      setExpandedOptionsKey(null);
      return;
    }
    onEnsureLibraryLoaded?.();
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (triggerRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => updatePopoverPosition();
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && panelRef.current?.contains(t)) return;
      updatePopoverPosition();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, onEnsureLibraryLoaded, updatePopoverPosition]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleTogglePlay = (relPath: string, dbLevel?: number) => {
    const targetKey = normalizeFlatSfxPathKey(relPath);
    if (playingPath && normalizeFlatSfxPathKey(playingPath) === targetKey) {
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
    const effectiveDb =
      typeof dbLevel === 'number' && Number.isFinite(dbLevel)
        ? dbLevel
        : activePathKeyMap.get(targetKey)?.volumeDb ??
          lookupUserSfxDefaultDbForRealSfx(userSfxDefaults, relPath) ??
          SCENE_SFX_DEFAULT_CUSTOM_DB;
    el.volume = dbToFlatPreviewGain(effectiveDb);
    setPlayingPath(relPath);
    el.play().catch(() => {
      setPlayingPath(null);
    });
  };

  const commitFlatList = (nextList: ActiveFlatSfxItem[]) => {
    onChangeSceneSfx(serializeFlatSfxListToScenePatch(nextList));
  };

  const handleAddLibraryItem = (item: SfxLibraryEntryItem) => {
    if (isAtMaxLimit) return;
    const nextList = appendLibraryItemToFlatSfxList(activeFlatList, item, userSfxDefaults);
    if (nextList.length === activeFlatList.length) return;
    commitFlatList(nextList);
  };

  const handleRemoveByPath = (relPath: string) => {
    const targetKey = normalizeFlatSfxPathKey(relPath);
    if (playingPath && normalizeFlatSfxPathKey(playingPath) === targetKey) {
      stopPreview();
    }
    if (expandedOptionsKey === targetKey) {
      setExpandedOptionsKey(null);
    }
    const nextList = activeFlatList.filter(
      (entry) => normalizeFlatSfxPathKey(entry.path) !== targetKey
    );
    commitFlatList(nextList);
  };

  const handleUpdateItemVolume = (item: ActiveFlatSfxItem, nextRawDb: number) => {
    const nextDb = clampFlatSfxDb(nextRawDb, SCENE_SFX_DEFAULT_CUSTOM_DB);
    const itemKey = normalizeFlatSfxPathKey(item.path);
    if (audioRef.current && playingPath && normalizeFlatSfxPathKey(playingPath) === itemKey) {
      audioRef.current.volume = dbToFlatPreviewGain(nextDb);
    }

    const nextList = activeFlatList.map((entry) =>
      normalizeFlatSfxPathKey(entry.path) === itemKey ? { ...entry, volumeDb: nextDb } : entry
    );
    commitFlatList(nextList);

    if (applyAllByPath[itemKey] && onBatchApplySameSfx) {
      onBatchApplySameSfx({
        targetSfxPath: item.path,
        volumeDb: nextDb,
      });
    }

    const hasSavedDefault =
      lookupUserSfxDefaultDbForRealSfx(userSfxDefaults, item.path, item.label) !== undefined;
    if (hasSavedDefault && onSaveUserSfxDefault) {
      onSaveUserSfxDefault(item.path, nextDb);
    }
  };

  const handleRemoveAll = () => {
    stopPreview();
    setExpandedOptionsKey(null);
    commitFlatList([]);
  };

  const handleResetToAuto = () => {
    stopPreview();
    setExpandedOptionsKey(null);
    onChangeSceneSfx(buildResetAutoSfxPatch());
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

  // Sahne kartı rozeti (sade Apple görünümü: Ses / Ses (Oto) / Ses (N) / Ses: Yok)
  const firstActive = activeFlatList[0] ?? null;
  const customDisplayName = firstActive && !firstActive.isAuto ? firstActive.label : '';
  const isSingleAuto = activeCount === 1 && Boolean(firstActive?.isAuto);
  const hasManualActive = activeFlatList.some((entry) => !entry.isAuto);

  const badgeText =
    activeCount === 0
      ? isMuted
        ? '🔇 Ses: Susturuldu'
        : '🔊 Ses: Yok'
      : activeCount === 1 && firstActive
        ? firstActive.isAuto
          ? `🔊 Ses (Oto): ${firstActive.label}`
          : `🔊 Ses: ${customDisplayName}`
        : `🔊 Ses (${activeCount}): ${activeFlatList.map((entry) => entry.label).join(' + ')}`;

  const badgeTitle =
    activeCount === 0
      ? 'Bu sahnede aktif ses yok — ses eklemek için tıklayın'
      : `${activeFlatList
          .map((entry) => `${entry.label}${entry.isAuto ? ' (Oto)' : ''} (${entry.volumeDb} dB)`)
          .join(' + ')} — Düzenlemek için tıklayın`;

  const badgeClass =
    hasManualActive || activeCount >= 2
      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100 hover:border-cyan-300/75 hover:bg-cyan-500/25'
      : isSingleAuto
        ? 'border-sky-400/40 bg-sky-500/12 text-sky-200 hover:border-sky-400/65 hover:bg-sky-500/22'
        : isMuted
          ? 'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-white/[0.22] hover:text-[#E2E8F0]'
          : 'border-white/[0.08] bg-transparent text-[#64748B] hover:border-sky-400/35 hover:text-sky-200';

  return (
    <div
      className="relative inline-flex items-center"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid={triggerTestId || `scene-sfx-badge-${scene.id}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={badgeTitle}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={
          triggerClassName ||
          `inline-flex ${
            activeCount >= 2 ? 'max-w-[310px]' : 'max-w-[240px]'
          } cursor-pointer items-center gap-1 truncate rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-all active:scale-[0.98] ${badgeClass}`
        }
      >
        <span className="truncate">{triggerLabel || badgeText}</span>
      </button>

      {open &&
        popoverLayout &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={`Sahne #${scene.orderNumber} Ses Efektleri`}
            data-placement={popoverLayout.pos.placement}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: popoverLayout.pos.left,
              width: popoverLayout.pos.width,
              maxHeight: popoverLayout.pos.maxHeight,
              ...(popoverLayout.pos.placement === 'top' && popoverLayout.bottomAnchorPx !== null
                ? { bottom: popoverLayout.bottomAnchorPx }
                : { top: popoverLayout.pos.top }),
            }}
            className="fixed z-[120] overflow-y-auto rounded-xl border border-white/[0.12] bg-[#111722] p-3 font-sans text-xs text-[#E2E8F0] shadow-2xl shadow-black/75 ring-1 ring-black/40"
          >
          {/* Kompakt Başlık */}
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#F1F5F9]">
              <Volume2 className="h-3.5 w-3.5 text-sky-300" />
              <span>Sahne #{scene.orderNumber} · Ses Efektleri</span>
            </span>
            <button
              type="button"
              aria-label="Kapat"
              onClick={() => setOpen(false)}
              className="rounded-md p-0.5 text-[#64748B] transition-colors hover:bg-white/[0.06] hover:text-[#E2E8F0]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Bölüm 1 — Aktif Sesler (Tek Düz Liste) */}
          <div
            data-testid={`scene-active-sfx-list-${scene.id}`}
            className="mb-3 rounded-lg border border-white/[0.08] bg-[#0B0F17]/85 p-2"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-semibold tracking-wide text-[#CBD5E1]">
                Aktif Sesler ({activeCount})
              </span>
              {isAtMaxLimit && (
                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9.5px] font-medium text-[#94A3B8]">
                  Maks. {MAX_ACTIVE_FLAT_SFX}
                </span>
              )}
            </div>

            {activeCount === 0 ? (
              <p className="py-1.5 text-[11px] text-[#64748B]">
                🔇 Bu sahnede aktif ses yok
              </p>
            ) : (
              <div className="space-y-1.5">
                {activeFlatList.map((item, itemIdx) => {
                  const itemKey = normalizeFlatSfxPathKey(item.path);
                  const isPlaying =
                    Boolean(playingPath) && normalizeFlatSfxPathKey(playingPath) === itemKey;
                  const itemSavedDefaultDb =
                    lookupUserSfxDefaultDbForRealSfx(userSfxDefaults, item.path, item.label) ??
                    (itemIdx === 0 && typeof savedUserDefaultDb === 'number' && Number.isFinite(savedUserDefaultDb)
                      ? clampFlatSfxDb(savedUserDefaultDb)
                      : undefined);
                  const isOptionsExpanded = expandedOptionsKey === itemKey;
                  const isApplyAllChecked = Boolean(applyAllByPath[itemKey]);
                  const hasOptionsControls = Boolean(onBatchApplySameSfx || onSaveUserSfxDefault);

                  return (
                    <div
                      key={`${itemKey}-${itemIdx}`}
                      data-testid={`scene-active-sfx-row-${scene.id}-${itemIdx}`}
                      className="rounded-lg border border-white/[0.08] bg-[#111722] px-2 py-1.5"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleTogglePlay(item.path, item.volumeDb)}
                            title={isPlaying ? 'Durdur' : `${item.label} sesini dinle (${item.volumeDb} dB)`}
                            className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-all active:scale-[0.96] ${
                              isPlaying
                                ? 'border-sky-300/70 bg-sky-500/25 text-sky-100'
                                : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-sky-400/50 hover:text-sky-100'
                            }`}
                          >
                            {isPlaying ? (
                              <Square className="h-2.5 w-2.5 fill-current" />
                            ) : (
                              <Play className="h-2.5 w-2.5 fill-current" />
                            )}
                          </button>

                          <span
                            className="truncate text-[11px] font-medium text-[#F1F5F9]"
                            title={item.reasonTr ? `${item.path} · ${item.reasonTr}` : item.path}
                          >
                            {item.label}
                          </span>

                          {item.isAuto && (
                            <span className="shrink-0 rounded border border-sky-400/35 bg-sky-500/15 px-1 py-0.2 text-[9px] font-semibold text-sky-200">
                              Oto
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          data-testid={`scene-active-sfx-remove-${scene.id}-${itemIdx}`}
                          onClick={() => handleRemoveByPath(item.path)}
                          title={`${item.label} sesini bu sahneden çıkar`}
                          className="inline-flex h-5 shrink-0 cursor-pointer items-center rounded-md border border-rose-400/35 bg-rose-500/10 px-1.5 text-[10px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.97]"
                        >
                          × Çıkar
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          aria-label={`${item.label} ses seviyesi (dB)`}
                          min={SCENE_EXTRA_SFX_MIN_DB}
                          max={SCENE_EXTRA_SFX_MAX_DB}
                          step={1}
                          value={item.volumeDb}
                          onChange={(e) => handleUpdateItemVolume(item, Number(e.target.value))}
                          className="h-1 flex-1 cursor-pointer accent-sky-400"
                        />
                        <span
                          data-testid={
                            itemIdx === 0
                              ? `scene-sfx-volume-readout-${scene.id}`
                              : `scene-sfx-volume-readout-${scene.id}-${itemIdx}`
                          }
                          className="w-11 shrink-0 text-right font-mono text-[10px] font-semibold tabular-nums text-sky-200"
                        >
                          {item.volumeDb} dB
                        </span>
                        {hasOptionsControls && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedOptionsKey((prev) => (prev === itemKey ? null : itemKey))
                            }
                            aria-expanded={isOptionsExpanded}
                            title="Varsayılan dB veya bu projenin tamamındaki eşleşen sahnelere toplu uygula"
                            className={`shrink-0 cursor-pointer rounded border px-1.5 py-0.5 text-[9.5px] font-medium transition-all active:scale-[0.97] ${
                              isOptionsExpanded || itemSavedDefaultDb !== undefined
                                ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                                : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-white/25 hover:text-[#E2E8F0]'
                            }`}
                          >
                            💾 Varsayılan / Toplu
                          </button>
                        )}
                      </div>

                      {isOptionsExpanded && hasOptionsControls && (() => {
                        const itemMatchingCount = getMatchingSceneCount
                          ? getMatchingSceneCount(item.path)
                          : itemIdx === 0
                            ? matchingSceneCount
                            : 0;
                        return (
                        <div className="mt-2 space-y-1.5 rounded-md border border-white/[0.08] bg-[#0B0F17]/90 px-2 py-1.5 text-[10.5px]">
                          {onBatchApplySameSfx && (
                            <label className="flex cursor-pointer select-none items-center gap-2 text-[#CBD5E1] transition-colors hover:text-white">
                              <input
                                type="checkbox"
                                data-testid={`scene-sfx-apply-all-${scene.id}`}
                                checked={isApplyAllChecked}
                                onChange={(e) => {
                                  const nextChecked = e.target.checked;
                                  setApplyAllByPath((prev) => ({
                                    ...prev,
                                    [itemKey]: nextChecked,
                                  }));
                                  if (nextChecked) {
                                    onBatchApplySameSfx({
                                      targetSfxPath: item.path,
                                      volumeDb: item.volumeDb,
                                    });
                                  }
                                }}
                                className="h-3.5 w-3.5 cursor-pointer rounded border-white/25 bg-[#111722] accent-[#D99B26]"
                              />
                              <span className="leading-snug">
                                Bu projenin tamamındaki eşleşen
                                {itemMatchingCount >= 1 ? (
                                  <span className="mx-1 font-mono font-semibold text-[#FDE68A]">
                                    ({itemMatchingCount})
                                  </span>
                                ) : (
                                  ' '
                                )}
                                sahneye uygula
                              </span>
                            </label>
                          )}

                          {onSaveUserSfxDefault && (
                            <label className="flex cursor-pointer select-none items-center gap-2 text-[#CBD5E1] transition-colors hover:text-white">
                              <input
                                type="checkbox"
                                data-testid={`scene-sfx-save-default-${scene.id}`}
                                checked={itemSavedDefaultDb !== undefined}
                                onChange={(e) => {
                                  const nextChecked = e.target.checked;
                                  if (nextChecked) {
                                    onSaveUserSfxDefault(item.path, item.volumeDb);
                                  } else {
                                    onSaveUserSfxDefault(item.path, null);
                                  }
                                }}
                                className="h-3.5 w-3.5 cursor-pointer rounded border-white/25 bg-[#111722] accent-[#D99B26]"
                              />
                              <span className="leading-snug">
                                Gelecek projeler için varsayılan ses yap
                                {itemSavedDefaultDb !== undefined && (
                                  <span className="ml-1 font-mono text-[10px] text-emerald-300/90">
                                    ({itemSavedDefaultDb} dB)
                                  </span>
                                )}
                              </span>
                            </label>
                          )}
                        </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bölüm 2 — Ses Kütüphanesi (Arama + Tek Toggle Buton) */}
          <div className="mb-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10.5px] font-semibold tracking-wide text-[#CBD5E1]">
                Ses Kütüphanesi
              </span>
              {libraryItems.length > 0 && (
                <span className="font-mono text-[9.5px] text-[#64748B]">
                  {filteredItems.length} ses
                </span>
              )}
            </div>

            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="sfx-library içinde ara..."
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0F17] py-1.5 pl-6 pr-2 text-[11px] text-[#E2E8F0] placeholder-[#64748B] focus:border-sky-400/50 focus:outline-none"
              />
            </div>

            <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
              {isLoadingLibrary && libraryItems.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-[#64748B]">
                  Ses kütüphanesi taranıyor...
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-[#64748B]">
                  {libraryItems.length === 0
                    ? 'sfx-library içinde ses dosyası bulunamadı.'
                    : 'Aramanızla eşleşen ses yok.'}
                </div>
              ) : (
                filteredItems.map((item) => {
                  const itemKey = normalizeFlatSfxPathKey(item.relPath);
                  const activeItem = activePathKeyMap.get(itemKey);
                  const isActive = Boolean(activeItem);
                  const isPlaying =
                    Boolean(playingPath) && normalizeFlatSfxPathKey(playingPath) === itemKey;

                  return (
                    <div
                      key={item.relPath}
                      className={`flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition-colors ${
                        isActive ? 'bg-cyan-500/10' : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleTogglePlay(item.relPath, activeItem?.volumeDb)}
                        title={isPlaying ? 'Durdur' : `Dinle: ${item.relPath}`}
                        className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors ${
                          isPlaying
                            ? 'border-sky-300/70 bg-sky-500/25 text-sky-100'
                            : 'border-white/[0.1] bg-[#0B0F17] text-[#94A3B8] hover:border-sky-400/45 hover:text-sky-100'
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

                      {isActive ? (
                        <button
                          type="button"
                          onClick={() => handleRemoveByPath(item.relPath)}
                          title={`${item.name} sesini aktif listeden çıkar`}
                          className="shrink-0 cursor-pointer rounded-md border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.97]"
                        >
                          × Çıkar
                        </button>
                      ) : isAtMaxLimit ? (
                        <span className="shrink-0 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-[#64748B]">
                          Maks. {MAX_ACTIVE_FLAT_SFX}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleAddLibraryItem(item)}
                          title={`${item.name} sesini bu sahneye ekle`}
                          className="shrink-0 cursor-pointer rounded-md border border-cyan-400/40 bg-cyan-500/12 px-2 py-0.5 text-[10px] font-medium text-cyan-100 transition-all hover:border-cyan-300/70 hover:bg-cyan-500/22 active:scale-[0.97]"
                        >
                          + Ekle
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Bölüm 3 — Tek Sade Alt Satır */}
          <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2">
            {activeCount > 0 ? (
              <button
                type="button"
                data-testid={`scene-sfx-remove-all-${scene.id}`}
                onClick={handleRemoveAll}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-100 active:scale-[0.98]"
              >
                <span>🔇 Tümünü Kaldır</span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="button"
              data-testid={`scene-sfx-reset-auto-${scene.id}`}
              onClick={handleResetToAuto}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-sky-400/45 hover:bg-sky-500/15 hover:text-sky-100 active:scale-[0.98]"
            >
              <span>↺ Otomatiğe Sıfırla</span>
            </button>
          </div>
        </div>,
          (document.fullscreenElement as HTMLElement | null) || document.body
        )}
    </div>
  );
};
