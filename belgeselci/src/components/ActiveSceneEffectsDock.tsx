import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Layers, Play, Square, Trash2, Undo2, X } from 'lucide-react';
import {
  AtmosphereFxMode,
  AtmosphereFxOverride,
  AtmosphereFxProfile,
  AutoSfxPlanPreviewItem,
  RealSfxEvent,
  SceneCustomSfxConfig,
  SfxLibraryEntryItem,
  TimelineScene,
} from '../types/editor';
import {
  clearAllEffectsFromScene,
  clearAllSfxAcrossProject,
  clearAllVfxAcrossProject,
  removeSfxFromAllScenes,
  removeSfxFromScene,
  removeVfxFromAllScenes,
  removeVfxFromScene,
  summarizeProjectEffects,
  VFX_PROFILE_META_TR,
} from '../utils/bulkEffectsManager';
import {
  buildActiveFlatSfxList,
  normalizeFlatSfxPathKey,
} from '../utils/sfxFlatList';
import { countScenesSharingSfx, resolveUserDefaultDbForSfxFile } from '../utils/sfxPlanner';
import { buildActiveFlatVfxList, type SceneVfxPatch } from '../utils/vfxFlatList';
import { getSfxPreviewUrl } from '../services/editorApi';
import type { CinemaVfxPreviewProfile } from './CinemaVfxPreviewOverlay';
import { SceneSfxPopover } from './SceneSfxPopover';
import {
  type MotionAtmosphereChoice,
  SceneVisualFxPopover,
} from './SceneVisualFxPopover';

export interface ActiveSceneEffectsDockProps {
  scenes: TimelineScene[];
  activeScene: TimelineScene | null;
  activeIdx: number;
  atmosphereFxMode: AtmosphereFxMode;
  autoSfxPreviewMap: Record<string, AutoSfxPlanPreviewItem>;
  matchedRealSfxBySceneIndex: ReadonlyMap<number, RealSfxEvent>;
  sfxLibraryItems: SfxLibraryEntryItem[];
  isLoadingSfxLibrary: boolean;
  userSfxDefaults: Record<string, number>;
  onEnsureSfxLibraryLoaded: () => void;
  onChangeSceneSfx: (
    sceneIdx: number,
    scene: TimelineScene,
    patch: {
      muteAutoSfx?: boolean;
      sfxLocked?: boolean;
      customSfx?: SceneCustomSfxConfig | null;
      extraSfx?: SceneCustomSfxConfig[];
      sfxVolumeDb?: number | null;
    }
  ) => void;
  onBatchApplySameSfx?: (params: {
    targetSfxPath: string;
    volumeDb?: number | null;
    muteAutoSfx?: boolean;
  }) => void;
  onSaveUserSfxDefault?: (targetSfxPath: string, volumeDb: number | null) => void;
  onChangeSceneAtmosphereFx: (
    sceneIdx: number,
    scene: TimelineScene,
    patch: SceneVfxPatch
  ) => void;
  onChangeSceneAtmosphereFxOverride: (
    sceneIdx: number,
    scene: TimelineScene,
    next: AtmosphereFxOverride
  ) => void;
  onChangeSceneMotionAtmosphere: (
    sceneIdx: number,
    scene: TimelineScene,
    next: MotionAtmosphereChoice
  ) => void;
  onPreviewVfx: (
    sceneId: string,
    profile: CinemaVfxPreviewProfile | 'none',
    previewProfiles?: CinemaVfxPreviewProfile[]
  ) => void;
  onPreviewAnimation?: (sceneId: string, focusActorLabel?: string | null) => void;
  onCommitBatchScenes: (nextScenes: TimelineScene[], toastMessageTr: string) => void;
  onScrollToSceneCard: (sceneId: string) => void;
  onStepScene?: (direction: 'prev' | 'next') => void;
  canUndoEffects?: boolean;
  lastUndoMessageTr?: string | null;
  onUndoLastEffectsAction?: () => void;
}

function dbToPreviewGain(db: number): number {
  const linear = Math.pow(10, Math.max(-40, Math.min(0, db)) / 20);
  return Math.max(0.03, Math.min(1, linear * 2.1));
}

function formatLivingActorLabelTr(rawActor: unknown): string {
  if (!rawActor || typeof rawActor !== 'object') return 'Aktör';
  const a = rawActor as { type?: string; mode?: string };
  const type = String(a.type || '').trim().toLowerCase();
  if (type === 'vultures') return '🦅 Akbaba';
  if (type === 'bird_flock') return '🐦 Kuş Sürüsü';
  if (type === 'deer') return '🦌 Ceylan / Geyik';
  if (type === 'wheat') return '🌾 Buğday Başakları';
  if (type === 'walking_caravan') return '🐪 Yürüyen Kervan';
  if (type === 'sailing_ship') return '⛵ Yelkenli Gemi';
  if (type === 'aircraft_route') return '✈️ Uçak Rotası';
  if (type === 'running_animals') return '🐎 Koşan Sürü';
  if (type === 'torch_fire') return '🔥 Meşale / Ateş';
  if (type === 'monument_rise') return '🗿 Dikilitaş Yükselişi';
  if (type === 'atmosphere') {
    const mode = String(a.mode || '').toLowerCase();
    if (mode === 'god_rays') return '☀️ Işık Hüzmesi';
    if (mode === 'mist') return '🌫️ Sürüklenen Sis';
    if (mode === 'clouds') return '☁️ Bulut Akışı';
    if (mode === 'water_shimmer') return '🌊 Su Parıltısı';
    if (mode === 'starfall') return '✨ Yıldızlar';
    return '✨ Atmosfer';
  }
  return type || 'Aktör';
}

export const ActiveSceneEffectsDock: React.FC<ActiveSceneEffectsDockProps> = ({
  scenes,
  activeScene,
  activeIdx,
  atmosphereFxMode,
  autoSfxPreviewMap,
  matchedRealSfxBySceneIndex,
  sfxLibraryItems,
  isLoadingSfxLibrary,
  userSfxDefaults,
  onEnsureSfxLibraryLoaded,
  onChangeSceneSfx,
  onBatchApplySameSfx,
  onSaveUserSfxDefault,
  onChangeSceneAtmosphereFx,
  onChangeSceneAtmosphereFxOverride,
  onChangeSceneMotionAtmosphere,
  onPreviewVfx,
  onPreviewAnimation,
  onCommitBatchScenes,
  onScrollToSceneCard,
  onStepScene,
  canUndoEffects = false,
  lastUndoMessageTr = null,
  onUndoLastEffectsAction,
}) => {
  const [allEffectsModalOpen, setAllEffectsModalOpen] = useState(false);
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const projectSummary = useMemo(
    () =>
      summarizeProjectEffects(scenes, {
        matchedRealSfxBySceneIndex,
        autoMatchByKey: autoSfxPreviewMap,
        userDefaults: userSfxDefaults,
        strictPlannedOnly: true,
      }),
    [scenes, matchedRealSfxBySceneIndex, autoSfxPreviewMap, userSfxDefaults]
  );

  const sfxProjectCountByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of projectSummary.sfx) {
      map.set(item.key, item.count);
    }
    return map;
  }, [projectSummary.sfx]);

  const vfxProjectCountByProfile = useMemo(() => {
    const map = new Map<AtmosphereFxProfile, number>();
    for (const item of projectSummary.vfx) {
      map.set(item.profile, item.count);
    }
    return map;
  }, [projectSummary.vfx]);

  const activeAutoMatch = activeScene
    ? autoSfxPreviewMap[activeScene.id] || autoSfxPreviewMap[`order:${activeScene.orderNumber}`] || null
    : null;
  const activeMatchedRealSfx =
    activeIdx >= 0 ? matchedRealSfxBySceneIndex.get(activeIdx) ?? null : null;

  const activeFlatSfx = useMemo(
    () =>
      activeScene
        ? buildActiveFlatSfxList({
            scene: activeScene,
            matchedRealSfx: activeMatchedRealSfx,
            autoMatch: activeAutoMatch,
            userDefaults: userSfxDefaults,
            savedUserDefaultDb: activeScene.customSfx?.path
              ? resolveUserDefaultDbForSfxFile(userSfxDefaults, activeScene.customSfx.path) ?? null
              : null,
          })
        : [],
    [activeScene, activeMatchedRealSfx, activeAutoMatch, userSfxDefaults]
  );

  const activeFlatVfx = useMemo(
    () =>
      activeScene
        ? buildActiveFlatVfxList(activeScene, { strictPlannedOnly: true })
        : [],
    [activeScene]
  );

  const activeVfxProfiles = useMemo(
    () => activeFlatVfx.map((item) => item.profile),
    [activeFlatVfx]
  );

  const isLivingPhoto =
    activeScene?.mediaType === 'motion_graphic' &&
    activeScene?.motionSpec?.template === 'living_photo';

  const activeLivingActors = useMemo(() => {
    if (!isLivingPhoto || !activeScene?.motionSpec?.data) return [];
    const actors = (activeScene.motionSpec.data as Record<string, unknown>).actors;
    return Array.isArray(actors) ? actors : [];
  }, [isLivingPhoto, activeScene]);

  const stopPreviewAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.src = '';
    }
    setPlayingPath(null);
  };

  useEffect(() => {
    stopPreviewAudio();
  }, [activeScene?.id]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!allEffectsModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setAllEffectsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allEffectsModalOpen]);

  const handleTogglePlaySfx = (relPath: string, volumeDb: number) => {
    const key = normalizeFlatSfxPathKey(relPath);
    if (playingPath && normalizeFlatSfxPathKey(playingPath) === key) {
      stopPreviewAudio();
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
    el.volume = dbToPreviewGain(volumeDb);
    setPlayingPath(relPath);
    el.play().catch(() => setPlayingPath(null));
  };

  const handleRemoveSingleSfx = (relPath: string, label: string) => {
    if (!activeScene || activeIdx < 0) return;
    stopPreviewAudio();
    const res = removeSfxFromScene(activeScene, relPath, {
      matchedRealSfx: activeMatchedRealSfx,
      autoMatch: activeAutoMatch,
      userDefaults: userSfxDefaults,
    });
    if (!res.removed) return;
    const nextScenes = scenes.map((sc, idx) => (idx === activeIdx ? res.scene : sc));
    onCommitBatchScenes(
      nextScenes,
      `Sahne #${activeScene.orderNumber}: "${label}" sesi kaldırıldı.`
    );
  };

  const handleRemoveSfxEverywhere = (relPath: string, label?: string) => {
    stopPreviewAudio();
    const res = removeSfxFromAllScenes(scenes, relPath, {
      matchedRealSfxBySceneIndex,
      autoMatchByKey: autoSfxPreviewMap,
      userDefaults: userSfxDefaults,
    });
    if (res.removedFromCount === 0) return;
    onCommitBatchScenes(
      res.scenes,
      `"${label || relPath}" sesi ${res.removedFromCount} sahneden topluca silindi.`
    );
  };

  const handleRemoveSingleVfx = (profile: AtmosphereFxProfile) => {
    if (!activeScene || activeIdx < 0) return;
    const res = removeVfxFromScene(activeScene, profile, { strictPlannedOnly: true });
    if (!res.removed) return;
    const nextScenes = scenes.map((sc, idx) => (idx === activeIdx ? res.scene : sc));
    const meta = VFX_PROFILE_META_TR[profile];
    onCommitBatchScenes(
      nextScenes,
      `Sahne #${activeScene.orderNumber}: "${meta?.labelTr || profile}" görsel efekti kaldırıldı.`
    );
  };

  const handleRemoveVfxEverywhere = (profile: AtmosphereFxProfile) => {
    const res = removeVfxFromAllScenes(scenes, profile, { strictPlannedOnly: true });
    if (res.removedFromCount === 0) return;
    const meta = VFX_PROFILE_META_TR[profile];
    onCommitBatchScenes(
      res.scenes,
      `"${meta?.labelTr || profile}" görsel efekti ${res.removedFromCount} sahneden topluca silindi.`
    );
  };

  const handleRemoveLivingActor = (actorIdx: number, actorLabel: string) => {
    if (!activeScene || activeIdx < 0 || !activeScene.motionSpec?.data) return;
    const prevData = activeScene.motionSpec.data as Record<string, unknown>;
    const prevActors = Array.isArray(prevData.actors) ? prevData.actors : [];
    const nextActors = prevActors.filter((_, idx) => idx !== actorIdx);
    const updatedScene: TimelineScene = {
      ...activeScene,
      motionSpec: {
        ...activeScene.motionSpec,
        data: {
          ...prevData,
          actors: nextActors,
        },
      },
    };
    const nextScenes = scenes.map((sc, idx) => (idx === activeIdx ? updatedScene : sc));
    onCommitBatchScenes(
      nextScenes,
      `Sahne #${activeScene.orderNumber}: "${actorLabel}" katmanı kaldırıldı.`
    );
  };

  const handleClearActiveScene = () => {
    if (!activeScene || activeIdx < 0) return;
    stopPreviewAudio();
    const cleaned = clearAllEffectsFromScene(activeScene);
    const nextScenes = scenes.map((sc, idx) => (idx === activeIdx ? cleaned : sc));
    onCommitBatchScenes(
      nextScenes,
      `Sahne #${activeScene.orderNumber} üzerindeki tüm ses ve görsel efektler temizlendi.`
    );
  };

  const handleClearAllProjectSfx = () => {
    stopPreviewAudio();
    const res = clearAllSfxAcrossProject(scenes);
    onCommitBatchScenes(
      res.scenes,
      `Projedeki tüm ses efektleri (${res.clearedSceneCount} sahne) temizlendi.`
    );
  };

  const handleClearAllProjectVfx = () => {
    const res = clearAllVfxAcrossProject(scenes);
    onCommitBatchScenes(
      res.scenes,
      `Projedeki tüm görsel efektler (${res.clearedSceneCount} sahne) temizlendi.`
    );
  };

  if (!activeScene) return null;

  const hasAnyEffectInActiveScene =
    activeFlatSfx.length > 0 || activeFlatVfx.length > 0 || activeLivingActors.length > 0;

  const effSfxPathForPopover =
    activeScene.customSfx?.path ||
    activeAutoMatch?.relPath ||
    activeMatchedRealSfx?.relPath ||
    null;
  const matchingPopoverCount = effSfxPathForPopover
    ? countScenesSharingSfx(
        scenes,
        autoSfxPreviewMap,
        effSfxPathForPopover,
        matchedRealSfxBySceneIndex
      )
    : 0;
  const savedPopoverDefaultDb = effSfxPathForPopover
    ? resolveUserDefaultDbForSfxFile(userSfxDefaults, effSfxPathForPopover) ?? null
    : null;

  return (
    <div
      data-testid="active-scene-effects-dock"
      className="rounded-lg border border-white/[0.08] bg-[#0F1520]/95 px-3 py-2.5 shadow-sm"
    >
      {/* Başlık Şeridi */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {onStepScene && (
            <div className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-white/[0.1] bg-white/[0.04] p-0.5">
              <button
                type="button"
                data-testid="dock-prev-scene-btn"
                disabled={activeIdx <= 0}
                title="Önceki sahne"
                aria-label="Önceki sahne"
                onClick={(e) => {
                  e.stopPropagation();
                  onStepScene('prev');
                }}
                className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[10px] text-[#CBD5E1] transition-colors hover:bg-white/[0.12] hover:text-[#F8FAFC] active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <span aria-hidden="true">◀</span>
              </button>
              <button
                type="button"
                data-testid="dock-next-scene-btn"
                disabled={activeIdx < 0 || activeIdx >= scenes.length - 1}
                title="Sonraki sahne"
                aria-label="Sonraki sahne"
                onClick={(e) => {
                  e.stopPropagation();
                  onStepScene('next');
                }}
                className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[10px] text-[#CBD5E1] transition-colors hover:bg-white/[0.12] hover:text-[#F8FAFC] active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <span aria-hidden="true">▶</span>
              </button>
            </div>
          )}
          <span className="truncate text-[11.5px] font-semibold text-[#F1F5F9]">
            🎛️ Sahne #{activeScene.orderNumber} · {activeScene.cleanTitle || `Sahne ${activeScene.orderNumber}`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canUndoEffects && onUndoLastEffectsAction && (
            <button
              type="button"
              data-testid="dock-undo-effects-btn"
              onClick={onUndoLastEffectsAction}
              title={lastUndoMessageTr || 'Son efekt değişikliğini geri al (Ctrl+Z)'}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-[10.5px] font-medium text-amber-100 transition-colors hover:border-amber-300/75 hover:bg-amber-500/25 active:scale-[0.97]"
            >
              <Undo2 className="h-3 w-3" />
              <span>Geri Al</span>
            </button>
          )}

          {hasAnyEffectInActiveScene && (
            <button
              type="button"
              data-testid="dock-clear-scene-btn"
              onClick={handleClearActiveScene}
              title="Bu sahnedeki tüm ses ve görsel efektleri tek tıkla temizle"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[10.5px] font-medium text-rose-100 transition-colors hover:border-rose-400/65 hover:bg-rose-500/22 active:scale-[0.97]"
            >
              <span>🧹 Sahneyi Temizle</span>
            </button>
          )}

          <button
            type="button"
            data-testid="dock-open-all-effects-btn"
            onClick={() => setAllEffectsModalOpen(true)}
            title="Projedeki tüm ses ve görsel efektleri toplu görüntüle ve tek tıkla sil"
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/[0.14] bg-white/[0.05] px-2.5 py-1 text-[10.5px] font-medium text-[#E2E8F0] transition-colors hover:border-[#D99B26]/55 hover:bg-[#D99B26]/12 hover:text-[#F8FAFC] active:scale-[0.97]"
          >
            <Layers className="h-3 w-3 text-[#D99B26]" />
            <span>
              🗂️ Tüm Proje Efektleri (Ses: {projectSummary.totalSfxCount} · Görsel: {projectSummary.totalVfxCount})
            </span>
          </button>

          <button
            type="button"
            data-testid="dock-scroll-to-card-btn"
            onClick={() => onScrollToSceneCard(activeScene.id)}
            title="Timeline listesinde bu sahnenin kartına kaydır"
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/[0.1] bg-white/[0.03] px-2 py-1 text-[10.5px] font-medium text-[#94A3B8] transition-colors hover:border-white/[0.24] hover:text-[#E2E8F0] active:scale-[0.97]"
          >
            <span>↓ Kartta Göster</span>
          </button>
        </div>
      </div>

      {/* İki Kompakt Satır: Satır 1 Sesler · Satır 2 Görseller */}
      <div className="space-y-1.5">
        {/* Satır 1 — Ses Efektleri */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="shrink-0 text-[10.5px] font-semibold uppercase tracking-wide text-sky-300/90">
              🔊 Sesler
            </span>
            {activeFlatSfx.length === 0 ? (
              <span className="text-[11px] text-[#64748B]">Bu sahnede aktif ses efekti yok.</span>
            ) : (
              activeFlatSfx.map((item) => {
                const key = normalizeFlatSfxPathKey(item.path);
                const projectCount = sfxProjectCountByKey.get(key) ?? 1;
                const isPlaying = playingPath && normalizeFlatSfxPathKey(playingPath) === key;
                return (
                  <span
                    key={key}
                    data-testid={`dock-sfx-pill-${item.label}`}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 text-[11px] text-sky-100"
                  >
                    <button
                      type="button"
                      onClick={() => handleTogglePlaySfx(item.path, item.volumeDb)}
                      title={isPlaying ? 'Önizlemeyi durdur' : `${item.label} sesini dinle`}
                      className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-sky-400/20 text-sky-100 transition-colors hover:bg-sky-400/40"
                    >
                      {isPlaying ? <Square className="h-2.5 w-2.5" /> : <Play className="h-2.5 w-2.5" />}
                    </button>
                    <span className="max-w-[175px] truncate font-medium" title={item.path}>
                      {item.label}
                    </span>
                    <span className="font-mono text-[10px] text-sky-200/80 tabular-nums">
                      · {Math.round(item.volumeDb)} dB
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveSingleSfx(item.path, item.label)}
                      title={`Yalnızca Sahne #${activeScene.orderNumber} içinden kaldır`}
                      className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-sky-200/80 transition-colors hover:bg-rose-500/30 hover:text-rose-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                    {projectCount >= 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveSfxEverywhere(item.path, item.label)}
                        title={`"${item.label}" sesini projedeki TÜM ${projectCount} sahneden tek tıkla sil`}
                        className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-rose-400/40 bg-rose-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 active:scale-[0.97]"
                      >
                        <span>🗑️ Tüm ({projectCount})</span>
                      </button>
                    )}
                  </span>
                );
              })
            )}
          </div>

          <div className="shrink-0">
            <SceneSfxPopover
              scene={activeScene}
              autoMatch={activeAutoMatch}
              matchedRealSfx={activeMatchedRealSfx}
              libraryItems={sfxLibraryItems}
              isLoadingLibrary={isLoadingSfxLibrary}
              onEnsureLibraryLoaded={onEnsureSfxLibraryLoaded}
              matchingSceneCount={matchingPopoverCount}
              getMatchingSceneCount={(sfxPath) =>
                countScenesSharingSfx(
                  scenes,
                  autoSfxPreviewMap,
                  sfxPath,
                  matchedRealSfxBySceneIndex
                )
              }
              savedUserDefaultDb={savedPopoverDefaultDb}
              userSfxDefaults={userSfxDefaults}
              onBatchApplySameSfx={onBatchApplySameSfx}
              onSaveUserSfxDefault={onSaveUserSfxDefault}
              onChangeSceneSfx={(patch) => onChangeSceneSfx(activeIdx, activeScene, patch)}
              triggerLabel="+ Ses Ekle"
              triggerTestId="dock-add-sfx-btn"
              popoverAlign="right"
              triggerClassName="inline-flex cursor-pointer items-center gap-1 rounded-full border border-sky-400/45 bg-sky-500/14 px-2.5 py-0.5 text-[11px] font-semibold text-sky-100 transition-all hover:border-sky-300/75 hover:bg-sky-500/25 active:scale-[0.97]"
            />
          </div>
        </div>

        {/* Satır 2 — Görsel Efektler */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="shrink-0 text-[10.5px] font-semibold uppercase tracking-wide text-violet-300/90">
              ✨ Görseller
            </span>
            {activeFlatVfx.length === 0 && activeLivingActors.length === 0 ? (
              <span className="text-[11px] text-[#64748B]">
                Bu sahnede aktif görsel efekt yok.
              </span>
            ) : (
              <>
                {activeFlatVfx.map((item) => {
                  const meta = VFX_PROFILE_META_TR[item.profile] || {
                    labelTr: item.profile,
                    emoji: '✨',
                  };
                  const projectCount = vfxProjectCountByProfile.get(item.profile) ?? 1;
                  return (
                    <span
                      key={item.profile}
                      data-testid={`dock-vfx-pill-${item.profile}`}
                      className="inline-flex items-center gap-1 rounded-full border border-violet-400/40 bg-violet-500/14 px-2 py-0.5 text-[11px] text-violet-100"
                    >
                      <span className="font-medium">
                        {meta.emoji} {meta.labelTr}
                      </span>
                      <button
                        type="button"
                        onClick={() => onPreviewVfx(activeScene.id, item.profile, activeVfxProfiles)}
                        title={`${meta.labelTr} efektini 16:9 canlı önizle`}
                        className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-violet-400/20 text-violet-100 transition-colors hover:bg-violet-400/40"
                      >
                        <Eye className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveSingleVfx(item.profile)}
                        title={`Yalnızca Sahne #${activeScene.orderNumber} içinden kaldır`}
                        className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-violet-200/80 transition-colors hover:bg-rose-500/30 hover:text-rose-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      {projectCount >= 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveVfxEverywhere(item.profile)}
                          title={`"${meta.labelTr}" efektini projedeki TÜM ${projectCount} sahneden tek tıkla sil`}
                          className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-rose-400/40 bg-rose-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 active:scale-[0.97]"
                        >
                          <span>🗑️ Tüm ({projectCount})</span>
                        </button>
                      )}
                    </span>
                  );
                })}

                {activeLivingActors.map((actor, aIdx) => {
                  const actorLabel = formatLivingActorLabelTr(actor);
                  return (
                    <span
                      key={`actor-${aIdx}`}
                      className="inline-flex items-center gap-1 rounded-full border border-indigo-400/35 bg-indigo-500/12 px-2 py-0.5 text-[11px] text-indigo-100"
                    >
                      <span>{actorLabel}</span>
                      {onPreviewAnimation && (
                        <button
                          type="button"
                          onClick={() => onPreviewAnimation(activeScene.id, actorLabel)}
                          title={`${actorLabel} animasyonunu 16:9 canlı önizle`}
                          className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-indigo-400/20 text-indigo-100 transition-colors hover:bg-indigo-400/40"
                        >
                          <Eye className="h-2.5 w-2.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveLivingActor(aIdx, actorLabel)}
                        title={`${actorLabel} aktörünü bu sahneden kaldır`}
                        className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-indigo-200/80 transition-colors hover:bg-rose-500/30 hover:text-rose-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}
              </>
            )}
          </div>

          <div className="shrink-0">
            <SceneVisualFxPopover
              scene={activeScene}
              atmosphereFxMode={atmosphereFxMode}
              onChangeAtmosphereFx={(patch) =>
                onChangeSceneAtmosphereFx(activeIdx, activeScene, patch)
              }
              onChangeAtmosphereFxOverride={(nextOverride) =>
                onChangeSceneAtmosphereFxOverride(activeIdx, activeScene, nextOverride)
              }
              onChangeMotionAtmosphere={(nextAtmo) =>
                onChangeSceneMotionAtmosphere(activeIdx, activeScene, nextAtmo)
              }
              onPreviewVfx={(profile, previewProfiles) =>
                onPreviewVfx(activeScene.id, profile, previewProfiles)
              }
              onPreviewAnimation={
                activeScene.mediaType === 'motion_graphic' && onPreviewAnimation
                  ? () => onPreviewAnimation(activeScene.id, null)
                  : undefined
              }
              triggerLabel="+ Görsel Ekle"
              triggerTestId="dock-add-vfx-btn"
              popoverAlign="right"
              triggerClassName="inline-flex cursor-pointer items-center gap-1 rounded-full border border-violet-400/45 bg-violet-500/14 px-2.5 py-0.5 text-[11px] font-semibold text-violet-100 transition-all hover:border-violet-300/75 hover:bg-violet-500/25 active:scale-[0.97]"
            />
          </div>
        </div>
      </div>

      {/* 🗂️ Tüm Proje Efektleri Toplu Yönetim Modalı (v5.2.2: Portalized -> zero clipping) */}
      {allEffectsModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="Tüm Proje Efektleri"
            data-testid="all-project-effects-modal"
            onClick={() => setAllEffectsModalOpen(false)}
          >
          <div
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#0F1520] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">
                  🗂️ Tüm Proje Efektleri — Tek Tıkla Toplu Yönetim
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[#94A3B8]">
                  Projedeki tüm aktif ses ve görsel efektler · Tüm işlemler `timeline.json` dosyasına kaydedilir ve `Ctrl+Z` ile geri alınabilir.
                </p>
              </div>
              <button
                type="button"
                aria-label="Kapat"
                onClick={() => setAllEffectsModalOpen(false)}
                className="rounded-lg p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#F1F5F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 md:grid-cols-2">
              {/* Sütun 1: Projedeki Ses Efektleri */}
              <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#131924]/70 p-3.5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-sky-200">
                    🔊 Projedeki Ses Efektleri ({projectSummary.sfx.length} çeşit · {projectSummary.totalSfxCount} kullanım)
                  </span>
                </div>

                <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                  {projectSummary.sfx.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#64748B]">
                      Projede aktif ses efekti bulunmuyor.
                    </p>
                  ) : (
                    projectSummary.sfx.map((entry) => (
                      <div
                        key={entry.key}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-[#F1F5F9]" title={entry.path}>
                              🔊 {entry.path}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10.5px] text-[#94A3B8]">
                            {entry.count} sahne ({entry.sceneNumbers.slice(0, 6).map((n) => `#${n}`).join(', ')}
                            {entry.sceneNumbers.length > 6 ? `, +${entry.sceneNumbers.length - 6}` : ''})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveSfxEverywhere(entry.path, entry.label)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/12 px-2 py-1 text-[10.5px] font-medium text-rose-100 transition-colors hover:bg-rose-500/25 active:scale-[0.97]"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Tümünden Sil</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {projectSummary.sfx.length > 0 && (
                  <button
                    type="button"
                    data-testid="modal-clear-all-sfx-btn"
                    onClick={handleClearAllProjectSfx}
                    className="mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-400/45 bg-rose-500/14 px-3 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 active:scale-[0.98]"
                  >
                    <span>🔇 Tüm Ses Efektlerini Temizle</span>
                  </button>
                )}
              </div>

              {/* Sütun 2: Projedeki Görsel Efektler */}
              <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#131924]/70 p-3.5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-violet-200">
                    ✨ Projedeki Görsel Efektler ({projectSummary.vfx.length} çeşit · {projectSummary.totalVfxCount} kullanım)
                  </span>
                </div>

                <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                  {projectSummary.vfx.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#64748B]">
                      Projede aktif görsel efekt bulunmuyor.
                    </p>
                  ) : (
                    projectSummary.vfx.map((entry) => (
                      <div
                        key={entry.profile}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-[#F1F5F9]">
                              {entry.emoji} {entry.labelTr}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10.5px] text-[#94A3B8]">
                            {entry.count} sahne ({entry.sceneNumbers.slice(0, 6).map((n) => `#${n}`).join(', ')}
                            {entry.sceneNumbers.length > 6 ? `, +${entry.sceneNumbers.length - 6}` : ''})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveVfxEverywhere(entry.profile)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/12 px-2 py-1 text-[10.5px] font-medium text-rose-100 transition-colors hover:bg-rose-500/25 active:scale-[0.97]"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Tümünden Sil</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {projectSummary.vfx.length > 0 && (
                  <button
                    type="button"
                    data-testid="modal-clear-all-vfx-btn"
                    onClick={handleClearAllProjectVfx}
                    className="mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-400/45 bg-rose-500/14 px-3 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 active:scale-[0.98]"
                  >
                    <span>🚫 Tüm Görsel Efektleri Temizle</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>,
          (document.fullscreenElement as HTMLElement | null) || document.body
        )}
    </div>
  );
};
