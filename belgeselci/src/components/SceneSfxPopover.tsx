import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Lock, LockOpen, Play, RotateCcw, Search, Square, Volume2, VolumeX, X } from 'lucide-react';
import {
  AutoSfxPlanPreviewItem,
  MAX_SCENE_EXTRA_SFX,
  RealSfxEvent,
  SceneCustomSfxConfig,
  SfxLibraryEntryItem,
  TimelineScene,
} from '../types/editor';
import { getSfxPreviewUrl } from '../services/editorApi';
import { lookupUserSfxDefaultDbForRealSfx } from '../utils/sfxMatcher';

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

function dbToExtraPreviewGain(db: number): number {
  const clamped = clampExtraSfxDb(db);
  const gain = Math.pow(10, clamped / 20);
  return Math.max(0.04, Math.min(1.0, Number(gain.toFixed(4))));
}

function normalizeSfxPathKey(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/**
 * Converts a scene SFX level (-30..-4 dB) to a perceptual HTMLAudioElement volume (0.05..1.0)
 * so directors immediately hear the difference while dragging the slider during preview playback.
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
  /** v5.0.7: Final render'da çalacak gerçek matchRealSfxForScenes olayı (Tek Gerçek Kaynak WYSIWYG) */
  matchedRealSfx?: RealSfxEvent | null;
  libraryItems: SfxLibraryEntryItem[];
  isLoadingLibrary?: boolean;
  onEnsureLibraryLoaded?: () => void;
  /** v5.0.1: Aktif projede aynı SFX dosyasına sahip toplam sahne sayısı */
  matchingSceneCount?: number;
  /** v5.0.1: sfx-library/user_sfx_defaults.json içinde bu SFX için kayıtlı varsayılan dB */
  savedUserDefaultDb?: number | null;
  /** v5.1.2: Tüm kütüphane için user_sfx_defaults.json haritası (➕ Üstüne Ekle varsayılan dB için) */
  userSfxDefaults?: Record<string, number> | null;
  /** v5.0.1: Aktif projedeki aynı SFX'e sahip tüm sahnelere atomik dB / susturma uygula */
  onBatchApplySameSfx?: (params: {
    targetSfxPath: string;
    volumeDb?: number | null;
    muteAutoSfx?: boolean;
  }) => void;
  /** v5.0.1: Gelecek projeler için bu SFX'in varsayılan dB tercihini user_sfx_defaults.json'a kaydet */
  onSaveUserSfxDefault?: (targetSfxPath: string, volumeDb: number | null) => void;
  onChangeSceneSfx: (patch: {
    muteAutoSfx?: boolean;
    sfxLocked?: boolean;
    customSfx?: SceneCustomSfxConfig | null;
    extraSfx?: SceneCustomSfxConfig[];
    sfxVolumeDb?: number | null;
  }) => void;
}

function getBaseFilename(relPath: string): string {
  const parts = String(relPath || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

function resolveRealSfxRelPath(ev?: RealSfxEvent | null): string | null {
  if (!ev) return null;
  if (ev.relPath && ev.relPath.trim()) return ev.relPath.trim();
  const norm = String(ev.filePath || '').replace(/\\/g, '/');
  const idx = norm.toLowerCase().lastIndexOf('/sfx-library/');
  if (idx >= 0) return norm.slice(idx + '/sfx-library/'.length).replace(/^\/+/, '');
  const base = ev.fileName || getBaseFilename(norm);
  return ev.categoryId && base ? `${ev.categoryId}/${base}` : base || null;
}

export const SceneSfxPopover: React.FC<SceneSfxPopoverProps> = ({
  scene,
  autoMatch = null,
  matchedRealSfx = null,
  libraryItems,
  isLoadingLibrary = false,
  onEnsureLibraryLoaded,
  matchingSceneCount = 0,
  savedUserDefaultDb = null,
  userSfxDefaults = null,
  onBatchApplySameSfx,
  onSaveUserSfxDefault,
  onChangeSceneSfx,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [extraNotice, setExtraNotice] = useState<string | null>(null);
  const [applyToAllMatching, setApplyToAllMatching] = useState(false);
  const [saveAsFutureDefault, setSaveAsFutureDefault] = useState(
    () => typeof savedUserDefaultDb === 'number' && Number.isFinite(savedUserDefaultDb)
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const extraSfxList = useMemo<SceneCustomSfxConfig[]>(() => {
    if (!Array.isArray(scene.extraSfx)) return [];
    return scene.extraSfx
      .filter((x) => x && typeof x.path === 'string' && x.path.trim().length > 0)
      .slice(0, MAX_SCENE_EXTRA_SFX);
  }, [scene.extraSfx]);

  const extraPathKeySet = useMemo(
    () => new Set(extraSfxList.map((item) => normalizeSfxPathKey(item.path))),
    [extraSfxList]
  );

  const hasCustom = Boolean(scene.customSfx && scene.customSfx.path);
  const isMuted = scene.muteAutoSfx === true;
  const isSfxLocked = scene.sfxLocked === true;
  const hasRealAuto = Boolean(matchedRealSfx && !hasCustom && !isMuted && !isSfxLocked);
  const hasAuto = Boolean(autoMatch && autoMatch.kind !== 'none');
  const realSfxRelPath = resolveRealSfxRelPath(matchedRealSfx);

  const activeSfxPath = hasCustom
    ? scene.customSfx?.path?.trim() || null
    : hasRealAuto && realSfxRelPath
      ? realSfxRelPath
      : hasAuto
        ? autoMatch?.relPath?.trim() || null
        : null;

  const effectiveSavedDefaultDb =
    typeof savedUserDefaultDb === 'number' && Number.isFinite(savedUserDefaultDb)
      ? clampSceneSfxDb(savedUserDefaultDb)
      : typeof autoMatch?.defaultVolumeDb === 'number' && Number.isFinite(autoMatch.defaultVolumeDb)
        ? clampSceneSfxDb(autoMatch.defaultVolumeDb)
        : null;

  const defaultVolDb =
    effectiveSavedDefaultDb !== null
      ? effectiveSavedDefaultDb
      : hasCustom
        ? SCENE_SFX_DEFAULT_CUSTOM_DB
        : hasRealAuto && typeof matchedRealSfx?.volumeDb === 'number' && Number.isFinite(matchedRealSfx.volumeDb)
          ? clampSceneSfxDb(matchedRealSfx.volumeDb)
          : SCENE_SFX_DEFAULT_AUTO_DB;

  useEffect(() => {
    setSaveAsFutureDefault(effectiveSavedDefaultDb !== null);
  }, [effectiveSavedDefaultDb, activeSfxPath]);
  const hasExplicitVolume =
    (typeof scene.customSfx?.volumeDb === 'number' && Number.isFinite(scene.customSfx.volumeDb)) ||
    (typeof scene.sfxVolumeDb === 'number' && Number.isFinite(scene.sfxVolumeDb));

  const currentVolDb = useMemo(() => {
    if (hasCustom && typeof scene.customSfx?.volumeDb === 'number' && Number.isFinite(scene.customSfx.volumeDb)) {
      return clampSceneSfxDb(scene.customSfx.volumeDb);
    }
    if (typeof scene.sfxVolumeDb === 'number' && Number.isFinite(scene.sfxVolumeDb)) {
      return clampSceneSfxDb(scene.sfxVolumeDb);
    }
    return defaultVolDb;
  }, [hasCustom, scene.customSfx?.volumeDb, scene.sfxVolumeDb, defaultVolDb]);

  const currentVolPct = dbToLevelPercent(currentVolDb);
  const currentPreviewGain = dbToPreviewGain(currentVolDb);

  const hasOverride = hasCustom || isMuted || hasExplicitVolume || isSfxLocked;

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
    }
    setPlayingPath(null);
  };

  useEffect(() => {
    if (audioRef.current && playingPath) {
      audioRef.current.volume = currentPreviewGain;
    }
  }, [currentPreviewGain, playingPath]);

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

  useEffect(() => {
    if (!extraNotice) return;
    const timer = window.setTimeout(() => setExtraNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [extraNotice]);

  const handleTogglePlay = (relPath: string, overrideDb?: number) => {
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
    el.volume =
      typeof overrideDb === 'number' && Number.isFinite(overrideDb)
        ? dbToExtraPreviewGain(overrideDb)
        : currentPreviewGain;
    setPlayingPath(relPath);
    el.play().catch(() => {
      setPlayingPath(null);
    });
  };

  const handleAddExtraSfx = (item: SfxLibraryEntryItem) => {
    if (extraSfxList.length >= MAX_SCENE_EXTRA_SFX) {
      setExtraNotice(`En fazla ${MAX_SCENE_EXTRA_SFX} ek ses katmanı eklenebilir.`);
      return;
    }
    const normNew = normalizeSfxPathKey(item.relPath);
    if (!normNew) return;
    if (extraPathKeySet.has(normNew)) {
      setExtraNotice('Bu ses zaten ek katmanlarda mevcut.');
      return;
    }
    if (!isMuted && activeSfxPath && normalizeSfxPathKey(activeSfxPath) === normNew) {
      setExtraNotice('Bu ses zaten Ana Ses (Katman 1) olarak çalıyor.');
      return;
    }
    const userDefDb = lookupUserSfxDefaultDbForRealSfx(userSfxDefaults, item.relPath, item.name);
    const initialDb = clampExtraSfxDb(
      typeof userDefDb === 'number' && Number.isFinite(userDefDb)
        ? userDefDb
        : SCENE_SFX_DEFAULT_CUSTOM_DB
    );
    const nextExtra: SceneCustomSfxConfig[] = [
      ...extraSfxList,
      {
        path: item.relPath,
        label: item.name,
        volumeDb: initialDb,
      },
    ];
    setExtraNotice(null);
    onChangeSceneSfx({ extraSfx: nextExtra });
  };

  const handleUpdateExtraSfxVolume = (extraIdx: number, nextRawDb: number) => {
    const nextDb = clampExtraSfxDb(nextRawDb);
    const targetItem = extraSfxList[extraIdx];
    if (!targetItem) return;
    if (audioRef.current && playingPath === targetItem.path) {
      audioRef.current.volume = dbToExtraPreviewGain(nextDb);
    }
    const nextExtra = extraSfxList.map((entry, idx) =>
      idx === extraIdx ? { ...entry, volumeDb: nextDb } : entry
    );
    onChangeSceneSfx({ extraSfx: nextExtra });
  };

  const handleRemoveExtraSfx = (extraIdx: number) => {
    const targetItem = extraSfxList[extraIdx];
    if (targetItem && playingPath === targetItem.path) {
      stopPreview();
    }
    const nextExtra = extraSfxList.filter((_, idx) => idx !== extraIdx);
    setExtraNotice(null);
    onChangeSceneSfx({ extraSfx: nextExtra });
  };

  const handleVolumeChange = (nextRawDb: number) => {
    const nextDb = clampSceneSfxDb(nextRawDb);
    if (audioRef.current && playingPath) {
      audioRef.current.volume = dbToPreviewGain(nextDb);
    }
    if (applyToAllMatching && activeSfxPath && matchingSceneCount >= 2 && onBatchApplySameSfx) {
      onBatchApplySameSfx({
        targetSfxPath: activeSfxPath,
        volumeDb: nextDb,
      });
    } else if (hasCustom && scene.customSfx) {
      onChangeSceneSfx({
        muteAutoSfx: undefined,
        sfxVolumeDb: nextDb,
        customSfx: {
          ...scene.customSfx,
          volumeDb: nextDb,
        },
      });
    } else {
      onChangeSceneSfx({
        sfxVolumeDb: nextDb,
      });
    }
    if (saveAsFutureDefault && activeSfxPath && onSaveUserSfxDefault) {
      onSaveUserSfxDefault(activeSfxPath, nextDb);
    }
  };

  const handleResetVolume = () => {
    if (audioRef.current && playingPath) {
      audioRef.current.volume = dbToPreviewGain(defaultVolDb);
    }
    if (applyToAllMatching && activeSfxPath && matchingSceneCount >= 2 && onBatchApplySameSfx) {
      onBatchApplySameSfx({
        targetSfxPath: activeSfxPath,
        volumeDb: null,
      });
    } else if (hasCustom && scene.customSfx) {
      const { volumeDb: _omit, ...restCustom } = scene.customSfx;
      onChangeSceneSfx({
        sfxVolumeDb: null,
        customSfx: { ...restCustom },
      });
    } else {
      onChangeSceneSfx({
        sfxVolumeDb: null,
      });
    }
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

  const customDisplayName = hasCustom
    ? scene.customSfx?.label || getBaseFilename(scene.customSfx?.path || '')
    : '';
  const realAutoFileName = matchedRealSfx
    ? matchedRealSfx.fileName || getBaseFilename(matchedRealSfx.filePath)
    : '';
  const realAutoCategoryLabel = matchedRealSfx
    ? matchedRealSfx.categoryLabelTr || matchedRealSfx.categoryId
    : '';
  const autoDisplayLabel =
    autoMatch?.labelTr || autoMatch?.concept || autoMatch?.fileName || '';

  const volumeSuffix = !isMuted && hasExplicitVolume ? ` (${currentVolDb} dB)` : '';

  const singleLayerBadgeText = hasCustom
    ? `${isSfxLocked ? '🔒 ' : ''}🔊 Ses: ${customDisplayName}${volumeSuffix}`
    : isMuted
      ? `${isSfxLocked ? '🔒 ' : ''}🔇 Ses: Susturuldu`
      : hasRealAuto
        ? `🔊 Ses (Oto): ${realAutoFileName}${volumeSuffix}`
        : hasAuto
          ? `🔊 Ses (Oto): ${autoDisplayLabel}${volumeSuffix}`
          : '🔊 Ses: Yok';

  const layer1ShortName = hasCustom
    ? customDisplayName
    : !isMuted && hasRealAuto
      ? realAutoFileName
      : !isMuted && hasAuto
        ? autoDisplayLabel
        : '';

  const extraLayerNames = extraSfxList.map((item) => item.label || getBaseFilename(item.path));
  const totalActiveSfxLayers = (layer1ShortName ? 1 : 0) + extraSfxList.length;

  const badgeText =
    extraSfxList.length === 0
      ? singleLayerBadgeText
      : totalActiveSfxLayers >= 2
        ? `${isSfxLocked ? '🔒 ' : ''}🔊 Ses (${totalActiveSfxLayers}): ${[layer1ShortName, ...extraLayerNames]
            .filter(Boolean)
            .join(' + ')}`
        : `${isSfxLocked ? '🔒 ' : ''}🔊 Ses: ${extraLayerNames[0]}`;

  const extraSummaryTitle =
    extraSfxList.length > 0
      ? ` + Ek Katmanlar (${extraSfxList.length}): ${extraSfxList
          .map((item) => {
            const name = item.label || getBaseFilename(item.path);
            const dbVal = clampExtraSfxDb(item.volumeDb ?? SCENE_SFX_DEFAULT_CUSTOM_DB);
            return `${name} (${dbVal} dB)`;
          })
          .join(', ')}`
      : '';

  const badgeTitle = `${
    hasCustom
      ? `Özel Ses Efekti (SFX): ${scene.customSfx?.path} (${currentVolDb} dB)`
      : isMuted
        ? 'Bu sahnede Ana Ses (Katman 1) susturuldu'
        : hasRealAuto
          ? `Otomatik Gerçek Ses Efekti (SFX): ${realAutoFileName} (${realAutoCategoryLabel}${matchedRealSfx?.reasonTr ? ` · ${matchedRealSfx.reasonTr}` : ''})`
          : hasAuto
            ? `Otomatik Ses Efekti (SFX): ${autoDisplayLabel} (${autoMatch?.relPath || ''}${hasExplicitVolume ? ` · ${currentVolDb} dB` : ''})`
            : 'Sahne için ses efekti (SFX) görüntüle, ses seviyesini ayarla, sustur veya seç'
  }${extraSummaryTitle} — Düzenlemek veya üstüne ses katmanı eklemek için tıklayın`;

  const badgeClass =
    hasCustom || extraSfxList.length > 0
      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100 hover:border-cyan-300/75 hover:bg-cyan-500/25'
      : isMuted
        ? 'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-white/[0.22] hover:text-[#E2E8F0]'
        : hasRealAuto || hasAuto
          ? 'border-sky-400/40 bg-sky-500/12 text-sky-200 hover:border-sky-400/65 hover:bg-sky-500/22'
          : 'border-white/[0.08] bg-transparent text-[#64748B] hover:border-sky-400/35 hover:text-sky-200';

  const activePreviewPath = hasCustom
    ? scene.customSfx?.path || null
    : hasRealAuto && realSfxRelPath
      ? realSfxRelPath
      : hasAuto && !isMuted
        ? autoMatch?.relPath || null
        : null;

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
        className={`inline-flex ${
          extraSfxList.length > 0 ? 'max-w-[310px]' : 'max-w-[240px]'
        } cursor-pointer items-center gap-1 truncate rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-all active:scale-[0.98] ${badgeClass}`}
      >
        <span className="truncate">{badgeText}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Sahne #${scene.orderNumber} SFX Kontrolü`}
          className="absolute left-0 top-full z-40 mt-1.5 w-80 rounded-xl border border-white/[0.12] bg-[#111722] p-2.5 font-sans text-xs text-[#E2E8F0] shadow-2xl shadow-black/75 ring-1 ring-black/40 sm:w-96"
        >
          {/* Compact Header */}
          <div className="flex items-center justify-between gap-2 pb-2">
            <span className="text-[11px] font-semibold text-[#F1F5F9]">
              Sahne #{scene.orderNumber} · SFX Katmanları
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

          {/* 1. Ana Ses (Katman 1): Custom SFX veya Otomatik SFX */}
          <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
            <span>Ana Ses (Katman 1)</span>
            {hasCustom && (
              <span className="font-mono normal-case text-cyan-200">{customDisplayName}</span>
            )}
          </div>
          <div className="mb-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-2 text-[11px]">
            {hasRealAuto && matchedRealSfx ? (
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-sky-200">
                        Otomatik Gerçek SFX
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[#F1F5F9]">
                        {realAutoFileName}
                      </span>
                    </div>
                    <p className="mt-1 text-[10.5px] text-[#CBD5E1]">
                      {realAutoCategoryLabel}
                    </p>
                    {matchedRealSfx.reasonTr && (
                      <p className="mt-0.5 text-[10px] leading-snug text-[#94A3B8]">
                        {matchedRealSfx.reasonTr}
                      </p>
                    )}
                  </div>
                  {realSfxRelPath && (
                    <button
                      type="button"
                      onClick={() => handleTogglePlay(realSfxRelPath)}
                      title="Otomatik gerçek SFX'i seçili seviyede dinle"
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-sky-400/40 bg-sky-500/15 px-2 text-[10.5px] font-medium text-sky-100 transition-all hover:border-sky-300/60 hover:bg-sky-500/25 active:scale-[0.98]"
                    >
                      {playingPath === realSfxRelPath ? (
                        <>
                          <Square className="h-2.5 w-2.5 fill-current" />
                          <span>Dur</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-2.5 w-2.5 fill-current" />
                          <span>Dinle</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            ) : hasAuto ? (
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
                    title="Otomatik eşleşen sesi seçili seviyede dinle"
                    className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded border border-sky-400/30 bg-sky-500/10 px-1.5 text-[10px] font-medium text-sky-200 transition-all hover:bg-sky-500/20 active:scale-[0.98]"
                  >
                    {playingPath === autoMatch.relPath ? (
                      <>
                        <Square className="h-2.5 w-2.5 fill-current" />
                        <span>Dur</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-2.5 w-2.5 fill-current" />
                        <span>Dinle</span>
                      </>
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
              <span className="text-[#64748B]">Bu sahnede otomatik gerçek SFX tetiklenmiyor.</span>
            )}
          </div>

          {/* 2. Scene SFX Volume Slider (Custom SFX + Auto Event-SFX, Live Preview Gain) */}
          <div
            className={`mb-2 rounded-lg border px-2.5 py-2 text-[11px] transition-opacity ${
              isMuted
                ? 'border-white/[0.06] bg-[#0B0F17]/50 opacity-50'
                : hasCustom
                  ? 'border-[#D99B26]/25 bg-[#D99B26]/8'
                  : hasRealAuto || hasAuto
                    ? 'border-sky-400/25 bg-sky-500/8'
                    : 'border-white/[0.08] bg-[#0B0F17]/70'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Volume2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isMuted
                      ? 'text-[#64748B]'
                      : hasCustom
                        ? 'text-[#FDE68A]'
                        : hasAuto
                          ? 'text-sky-300'
                          : 'text-[#94A3B8]'
                  }`}
                />
                <span className="font-medium text-[#F1F5F9]">Ses Seviyesi</span>
              </div>

              <div className="flex items-center gap-1.5">
                <span
                  data-testid={`scene-sfx-volume-readout-${scene.id}`}
                  className={`font-mono text-[10px] font-semibold tabular-nums ${
                    isMuted
                      ? 'text-[#64748B]'
                      : hasCustom
                        ? 'text-[#FDE68A]'
                        : 'text-sky-200'
                  }`}
                >
                  {currentVolDb} dB · %{currentVolPct}
                </span>
                {hasExplicitVolume && !isMuted && (
                  <button
                    type="button"
                    onClick={handleResetVolume}
                    title={`Varsayılan seviyeye dön (${defaultVolDb} dB)`}
                    className="rounded border border-white/[0.1] bg-[#0B0F17] px-1.5 py-0.5 text-[9px] font-medium text-[#94A3B8] transition-colors hover:border-[#D99B26]/45 hover:text-[#FDE68A]"
                  >
                    ↺ Varsayılan
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="range"
                aria-label={`Sahne #${scene.orderNumber} Ses Seviyesi`}
                min={SCENE_SFX_MIN_DB}
                max={SCENE_SFX_MAX_DB}
                step={1}
                disabled={isMuted}
                value={currentVolDb}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                className="h-1.5 flex-1 cursor-pointer accent-[#D99B26] disabled:cursor-not-allowed"
              />
              {activePreviewPath && !isMuted && (
                <button
                  type="button"
                  onClick={() => handleTogglePlay(activePreviewPath)}
                  title={
                    playingPath === activePreviewPath
                      ? 'Önizlemeyi durdur'
                      : `Aktif SFX'i ${currentVolDb} dB seviyesinde dinle`
                  }
                  className={`inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[10px] font-medium transition-colors ${
                    playingPath === activePreviewPath
                      ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                      : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-[#D99B26]/45 hover:text-[#FDE68A]'
                  }`}
                >
                  {playingPath === activePreviewPath ? (
                    <>
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>Dur</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-2.5 w-2.5 fill-current" />
                      <span>Dinle</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="mt-1 flex items-center justify-between text-[9px] text-[#64748B]">
              <span>-30 dB (Çok Kısık)</span>
              <span>
                {isMuted
                  ? 'Susturuldu (pasif)'
                  : hasExplicitVolume
                    ? 'Özel seviye aktif'
                    : `Varsayılan (${defaultVolDb} dB)`}
              </span>
              <span>-4 dB (Güçlü)</span>
            </div>
          </div>

          {/* 3. One-click Mute Auto SFX + Manual Lock Status + Reset */}
          {isSfxLocked && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-400/25 bg-amber-500/8 px-2.5 py-1.5 text-[10px]">
              <span className="inline-flex items-center gap-1 font-medium text-amber-200">
                <Lock className="h-3 w-3 shrink-0" />
                <span>Manuel kilitli (oto-SFX ezmez)</span>
              </span>
              <button
                type="button"
                onClick={() => onChangeSceneSfx({ sfxLocked: false })}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
              >
                <LockOpen className="h-2.5 w-2.5" />
                <span>Kilidi Aç</span>
              </button>
            </div>
          )}

          <div className="mb-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (isMuted) {
                  onChangeSceneSfx({ muteAutoSfx: undefined, sfxLocked: false });
                } else {
                  stopPreview();
                  if (applyToAllMatching && activeSfxPath && matchingSceneCount >= 2 && onBatchApplySameSfx) {
                    onBatchApplySameSfx({
                      targetSfxPath: activeSfxPath,
                      muteAutoSfx: true,
                    });
                  } else {
                    onChangeSceneSfx({ muteAutoSfx: true, customSfx: null, sfxLocked: true });
                  }
                }
              }}
              className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                isMuted
                  ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-white/[0.14] bg-white/[0.06] text-[#CBD5E1] hover:border-white/25 hover:bg-white/[0.12] hover:text-white'
              }`}
            >
              <VolumeX className="h-3 w-3 shrink-0" />
              <span>
                {isMuted ? '🔇 Sahne Susturuldu (Aç)' : '🔇 Bu Sahneyi Sustur'}
              </span>
            </button>

            {hasOverride && (
              <button
                type="button"
                title="Otomatiğe dön (özel SFX, kilit, ses seviyesi ve susturmayı temizle)"
                onClick={() => {
                  onChangeSceneSfx({
                    muteAutoSfx: undefined,
                    sfxLocked: false,
                    customSfx: null,
                    sfxVolumeDb: null,
                  });
                }}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-white/[0.14] bg-white/[0.06] px-2 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-[#D99B26]/45 hover:bg-white/[0.12] hover:text-[#FDE68A] active:scale-[0.98]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Otomatiğe Dön</span>
              </button>
            )}
          </div>

          {/* v5.0.1: Ergonomic 2-Checkbox Batch & Persistent Default SFX Volume Controls */}
          {activeSfxPath && (
            <div className="mb-2 space-y-1.5 rounded-lg border border-white/[0.08] bg-[#0B0F17]/75 px-2.5 py-2 text-[11px]">
              {matchingSceneCount >= 2 && onBatchApplySameSfx && (
                <label className="flex cursor-pointer select-none items-center gap-2 text-[#CBD5E1] transition-colors hover:text-white">
                  <input
                    type="checkbox"
                    data-testid={`scene-sfx-apply-all-${scene.id}`}
                    checked={applyToAllMatching}
                    onChange={(e) => {
                      const nextChecked = e.target.checked;
                      setApplyToAllMatching(nextChecked);
                      if (nextChecked) {
                        if (isMuted) {
                          onBatchApplySameSfx({
                            targetSfxPath: activeSfxPath,
                            muteAutoSfx: true,
                          });
                        } else {
                          onBatchApplySameSfx({
                            targetSfxPath: activeSfxPath,
                            volumeDb: currentVolDb,
                          });
                        }
                      }
                    }}
                    className="h-3.5 w-3.5 cursor-pointer rounded border-white/25 bg-[#111722] accent-[#D99B26]"
                  />
                  <span className="leading-snug">
                    Bu projedeki tüm eşleşen{' '}
                    <span className="font-mono font-semibold text-[#FDE68A]">
                      ({matchingSceneCount})
                    </span>{' '}
                    sahneye uygula
                  </span>
                </label>
              )}

              {onSaveUserSfxDefault && (
                <label className="flex cursor-pointer select-none items-center gap-2 text-[#CBD5E1] transition-colors hover:text-white">
                  <input
                    type="checkbox"
                    data-testid={`scene-sfx-save-default-${scene.id}`}
                    checked={saveAsFutureDefault}
                    disabled={isMuted}
                    onChange={(e) => {
                      const nextChecked = e.target.checked;
                      setSaveAsFutureDefault(nextChecked);
                      if (nextChecked) {
                        onSaveUserSfxDefault(activeSfxPath, currentVolDb);
                      } else {
                        onSaveUserSfxDefault(activeSfxPath, null);
                      }
                    }}
                    className="h-3.5 w-3.5 cursor-pointer rounded border-white/25 bg-[#111722] accent-[#D99B26] disabled:cursor-not-allowed disabled:opacity-45"
                  />
                  <span className="leading-snug">
                    Gelecek projeler için varsayılan ses yap
                    {effectiveSavedDefaultDb !== null && (
                      <span className="ml-1 font-mono text-[10px] text-emerald-300/90">
                        ({effectiveSavedDefaultDb} dB)
                      </span>
                    )}
                  </span>
                </label>
              )}
            </div>
          )}

          {/* v5.1.2: Ek Ses Katmanları (extraSfx · maks. 3) — Katman 1'i silmeden üstüne mikslenir */}
          <div
            data-testid={`scene-extra-sfx-section-${scene.id}`}
            className="mb-2 rounded-lg border border-cyan-400/20 bg-[#0B0F17]/85 px-2.5 py-2 text-[11px]"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-cyan-200">
                Ek Ses Katmanları ({extraSfxList.length}/{MAX_SCENE_EXTRA_SFX})
              </span>
              {extraSfxList.length >= MAX_SCENE_EXTRA_SFX && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-200">
                  Maks. {MAX_SCENE_EXTRA_SFX} katman
                </span>
              )}
            </div>

            {extraSfxList.length === 0 ? (
              <p className="text-[10px] leading-snug text-[#64748B]">
                Mevcut sesi silmeden alttaki kütüphaneden{' '}
                <span className="font-medium text-cyan-200">➕ Üstüne Ekle</span> ile aynı anda
                çalacak ek ses ekleyebilirsiniz.
              </p>
            ) : (
              <div className="space-y-1.5">
                {extraSfxList.map((extraItem, extraIdx) => {
                  const extraLabel = extraItem.label || getBaseFilename(extraItem.path);
                  const extraDb = clampExtraSfxDb(
                    typeof extraItem.volumeDb === 'number' && Number.isFinite(extraItem.volumeDb)
                      ? extraItem.volumeDb
                      : SCENE_SFX_DEFAULT_CUSTOM_DB
                  );
                  const isExtraPlaying = playingPath === extraItem.path;
                  return (
                    <div
                      key={`${extraItem.path}-${extraIdx}`}
                      data-testid={`scene-extra-sfx-row-${scene.id}-${extraIdx}`}
                      className="rounded-md border border-cyan-400/20 bg-[#111722] px-2 py-1.5"
                    >
                      <div className="mb-1 flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 rounded bg-cyan-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-cyan-200">
                            +{extraIdx + 1}
                          </span>
                          <span
                            className="truncate text-[10.5px] font-medium text-[#F1F5F9]"
                            title={extraItem.path}
                          >
                            {extraLabel}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleTogglePlay(extraItem.path, extraDb)}
                            title={
                              isExtraPlaying
                                ? 'Durdur'
                                : `Ek katmanı ${extraDb} dB seviyesinde dinle`
                            }
                            className={`inline-flex h-5 cursor-pointer items-center gap-1 rounded border px-1.5 text-[9.5px] font-medium transition-all active:scale-[0.98] ${
                              isExtraPlaying
                                ? 'border-cyan-300/70 bg-cyan-500/25 text-cyan-100'
                                : 'border-white/[0.12] bg-[#0B0F17] text-[#CBD5E1] hover:border-cyan-400/50 hover:text-cyan-100'
                            }`}
                          >
                            {isExtraPlaying ? (
                              <>
                                <Square className="h-2.5 w-2.5 fill-current" />
                                <span>Dur</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-2.5 w-2.5 fill-current" />
                                <span>Dinle</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            data-testid={`scene-extra-sfx-remove-${scene.id}-${extraIdx}`}
                            onClick={() => handleRemoveExtraSfx(extraIdx)}
                            title={`${extraLabel} ek katmanını çıkar`}
                            className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded border border-rose-400/35 bg-rose-500/10 px-1.5 text-[9.5px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.98]"
                          >
                            <span>× Çıkar</span>
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          aria-label={`Ek ses katmanı ${extraLabel} seviyesi (dB)`}
                          min={SCENE_EXTRA_SFX_MIN_DB}
                          max={SCENE_EXTRA_SFX_MAX_DB}
                          step={1}
                          value={extraDb}
                          onChange={(e) => handleUpdateExtraSfxVolume(extraIdx, Number(e.target.value))}
                          className="h-1 flex-1 cursor-pointer accent-cyan-400"
                        />
                        <span className="w-12 shrink-0 text-right font-mono text-[10px] font-semibold tabular-nums text-cyan-200">
                          {extraDb} dB
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {extraNotice && (
              <p className="mt-1.5 rounded border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
                {extraNotice}
              </p>
            )}
          </div>

          {/* 4. Real sfx-library/ Filter + Inline Play & Select */}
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
                const normItemKey = normalizeSfxPathKey(item.relPath);
                const isAlreadyExtra = extraPathKeySet.has(normItemKey);
                const isSameAsActiveLayer1 =
                  !isMuted &&
                  Boolean(activeSfxPath) &&
                  normalizeSfxPathKey(activeSfxPath) === normItemKey;
                const isExtraLimitReached = extraSfxList.length >= MAX_SCENE_EXTRA_SFX;
                return (
                  <div
                    key={item.relPath}
                    className={`flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors ${
                      isSelected || isAlreadyExtra ? 'bg-[#D99B26]/14' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleTogglePlay(item.relPath)}
                      title={
                        isPlaying
                          ? 'Durdur'
                          : `Dinle (${currentVolDb} dB): ${item.relPath}`
                      }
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
                      onClick={() => handleAddExtraSfx(item)}
                      disabled={isAlreadyExtra || isSameAsActiveLayer1 || isExtraLimitReached}
                      title={
                        isAlreadyExtra
                          ? 'Bu ses zaten ek katmanlarda ekli'
                          : isSameAsActiveLayer1
                            ? 'Bu ses zaten Ana Ses (Katman 1) olarak çalıyor'
                            : isExtraLimitReached
                              ? `En fazla ${MAX_SCENE_EXTRA_SFX} ek katman eklenebilir`
                              : 'Mevcut ana sesi silmeden bu sesi üstüne ek katman olarak ekle'
                      }
                      className={`shrink-0 cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${
                        isAlreadyExtra
                          ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                          : 'border-cyan-400/35 bg-cyan-500/10 text-cyan-200 hover:border-cyan-300/65 hover:bg-cyan-500/20'
                      }`}
                    >
                      {isAlreadyExtra ? '✓ Ekli' : '➕ Üstüne Ekle'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const targetDb = hasExplicitVolume
                          ? currentVolDb
                          : SCENE_SFX_DEFAULT_CUSTOM_DB;
                        onChangeSceneSfx({
                          muteAutoSfx: undefined,
                          sfxLocked: true,
                          sfxVolumeDb: hasExplicitVolume ? currentVolDb : null,
                          customSfx: {
                            path: item.relPath,
                            label: item.name,
                            volumeDb: targetDb,
                          },
                        });
                      }}
                      title="Ana Ses (Katman 1) olarak seç"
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
                  onChangeSceneSfx({
                    muteAutoSfx: undefined,
                    sfxLocked: false,
                    customSfx: null,
                    sfxVolumeDb: null,
                  });
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#FDE68A] active:scale-[0.98]"
              >
                <span>🔄 Otomatiğe Dön</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
