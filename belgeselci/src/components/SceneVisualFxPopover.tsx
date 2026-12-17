import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Eye, Sparkles, X } from 'lucide-react';
import {
  AtmosphereFxMode,
  AtmosphereFxOverride,
  AtmosphereFxProfile,
  TimelineScene,
} from '../types/editor';
import { resolveSceneMediaType } from '../utils/timelineMath';
import {
  computeViewportPopoverPosition,
  type ViewportPopoverPosition,
} from '../utils/popoverPosition';
import {
  MAX_ACTIVE_FLAT_VFX,
  appendProfileToFlatVfxList,
  buildActiveFlatVfxList,
  buildResetAutoVfxPatch,
  removeProfileFromFlatVfxList,
  serializeFlatVfxListToScenePatch,
  type ActiveFlatVfxItem,
  type SceneVfxPatch,
} from '../utils/vfxFlatList';
import type { CinemaVfxPreviewProfile } from './CinemaVfxPreviewOverlay';

export interface AtmosphereVfxProfileOption {
  id: CinemaVfxPreviewProfile;
  emoji: string;
  labelTr: string;
  shortLabelTr: string;
  descTr: string;
}

export const ATMOSPHERE_VFX_PROFILE_OPTIONS: readonly AtmosphereVfxProfileOption[] = [
  {
    id: 'lightning',
    emoji: '🌩️',
    labelTr: 'Şimşek',
    shortLabelTr: 'Şimşek',
    descTr: 'Üst bulut parıltılı fraktal şimşek + fırtına yağmuru',
  },
  {
    id: 'rain',
    emoji: '🌧️',
    labelTr: 'Yağmur',
    shortLabelTr: 'Yağmur',
    descTr: '3 katmanlı rüzgâr açılı ince sinema yağmuru',
  },
  {
    id: 'smoke',
    emoji: '🌫️',
    labelTr: 'Duman',
    shortLabelTr: 'Duman',
    descTr: 'Kıvrılarak yükselen organik buhur / duman katmanı',
  },
  {
    id: 'embers',
    emoji: '🔥',
    labelTr: 'Köz / Kıvılcım',
    shortLabelTr: 'Köz',
    descTr: 'Sıcak ocak parıltısı ve yükselen bokeh kıvılcımlar',
  },
  {
    id: 'mist_wind',
    emoji: '💨',
    labelTr: 'Sis & Rüzgar',
    shortLabelTr: 'Sis & Rüzgar',
    descTr: 'Yatay sürüklenen antik sis ve ince toz zerreleri',
  },
  {
    id: 'god_rays',
    emoji: '☀️',
    labelTr: 'Güneş Hüzmesi',
    shortLabelTr: 'Güneş Hüzmesi',
    descTr: 'Hacimsel altın ışık demetleri ve süzülen tozlar',
  },
] as const;

export const ATMOSPHERE_VFX_LABEL_MAP: Record<CinemaVfxPreviewProfile, AtmosphereVfxProfileOption> = {
  lightning: ATMOSPHERE_VFX_PROFILE_OPTIONS[0],
  rain: ATMOSPHERE_VFX_PROFILE_OPTIONS[1],
  smoke: ATMOSPHERE_VFX_PROFILE_OPTIONS[2],
  embers: ATMOSPHERE_VFX_PROFILE_OPTIONS[3],
  mist_wind: ATMOSPHERE_VFX_PROFILE_OPTIONS[4],
  god_rays: ATMOSPHERE_VFX_PROFILE_OPTIONS[5],
};

export type MotionAtmosphereChoice =
  | 'auto'
  | 'none'
  | 'lightning'
  | 'storm'
  | 'ember'
  | 'golden'
  | 'archival'
  | 'cosmos';

export interface MotionAtmosphereOption {
  id: MotionAtmosphereChoice;
  emoji: string;
  labelTr: string;
  previewVfxProfile: CinemaVfxPreviewProfile | 'none';
}

export const MOTION_ATMOSPHERE_OPTIONS: readonly MotionAtmosphereOption[] = [
  { id: 'auto', emoji: '⚡', labelTr: 'Otomatik', previewVfxProfile: 'god_rays' },
  { id: 'none', emoji: '🚫', labelTr: 'Kapalı / Yok', previewVfxProfile: 'none' },
  { id: 'lightning', emoji: '🌩️', labelTr: 'Şimşek', previewVfxProfile: 'lightning' },
  { id: 'storm', emoji: '🌧️', labelTr: 'Fırtına', previewVfxProfile: 'rain' },
  { id: 'ember', emoji: '🔥', labelTr: 'Köz', previewVfxProfile: 'embers' },
  { id: 'golden', emoji: '☀️', labelTr: 'Altın Işık', previewVfxProfile: 'god_rays' },
  { id: 'archival', emoji: '📜', labelTr: 'Arşiv', previewVfxProfile: 'smoke' },
  { id: 'cosmos', emoji: '✨', labelTr: 'Kozmos', previewVfxProfile: 'mist_wind' },
] as const;

export function normalizeMotionAtmosphereChoice(raw: unknown): MotionAtmosphereChoice {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'auto') return 'auto';
  if (s === 'none' || s === 'off' || s === 'yok' || s === 'kapali' || s === 'kapalı') return 'none';
  if (s === 'lightning' || s === 'thunder') return 'lightning';
  if (s === 'storm' || s === 'rain' || s === 'mist') return 'storm';
  if (s === 'ember' || s === 'embers' || s === 'fire') return 'ember';
  if (s === 'golden' || s === 'dust_rays' || s === 'god_rays') return 'golden';
  if (s === 'archival' || s === 'smoke') return 'archival';
  if (s === 'cosmos' || s === 'stars') return 'cosmos';
  return 'auto';
}

export function mapVfxProfileToMotionAtmosphere(
  profile: CinemaVfxPreviewProfile | 'none'
): MotionAtmosphereChoice {
  if (profile === 'none') return 'none';
  if (profile === 'lightning') return 'lightning';
  if (profile === 'rain') return 'storm';
  if (profile === 'embers') return 'ember';
  if (profile === 'god_rays') return 'golden';
  if (profile === 'smoke') return 'archival';
  return 'storm';
}

interface SceneVisualFxPopoverProps {
  scene: TimelineScene;
  atmosphereFxMode: AtmosphereFxMode;
  onChangeAtmosphereFx?: (patch: SceneVfxPatch) => void;
  onChangeAtmosphereFxOverride?: (next: AtmosphereFxOverride) => void;
  onChangeMotionAtmosphere?: (next: MotionAtmosphereChoice) => void;
  onPreviewVfx: (
    profile: CinemaVfxPreviewProfile | 'none',
    previewProfiles?: CinemaVfxPreviewProfile[]
  ) => void;
  onPreviewAnimation?: () => void;
  /** v5.2.0: Canlı oynatıcı altı paneli vb. için özel tetikleyici görünümü */
  triggerLabel?: string;
  triggerClassName?: string;
  triggerTestId?: string;
  popoverAlign?: 'left' | 'right';
}

export const SceneVisualFxPopover: React.FC<SceneVisualFxPopoverProps> = ({
  scene,
  atmosphereFxMode,
  onChangeAtmosphereFx,
  onChangeAtmosphereFxOverride,
  onChangeMotionAtmosphere,
  onPreviewVfx,
  onPreviewAnimation,
  triggerLabel,
  triggerClassName,
  triggerTestId,
  popoverAlign = 'left',
}) => {
  const [open, setOpen] = useState(false);
  const [popoverLayout, setPopoverLayout] = useState<{
    pos: ViewportPopoverPosition;
    bottomAnchorPx: number | null;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const isMotion = resolveSceneMediaType(scene) === 'motion_graphic';
  const currentMotionAtmo = normalizeMotionAtmosphereChoice(
    (scene.motionSpec?.data as Record<string, unknown> | undefined)?.atmosphere
  );

  const activeFlatList = useMemo<ActiveFlatVfxItem[]>(
    () => (isMotion ? [] : buildActiveFlatVfxList(scene)),
    [scene, isMotion]
  );

  const activeProfileSet = useMemo(() => {
    const set = new Set<AtmosphereFxProfile>();
    for (const item of activeFlatList) {
      set.add(item.profile);
    }
    return set;
  }, [activeFlatList]);

  const activeProfiles = useMemo(
    () => activeFlatList.map((item) => item.profile),
    [activeFlatList]
  );

  const activeCount = activeFlatList.length;
  const isAtMaxLimit = activeCount >= MAX_ACTIVE_FLAT_VFX;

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
      popoverMaxHeight: 520,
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
    if (!open) return;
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
  }, [open, updatePopoverPosition]);

  const commitVfxPatch = (patch: SceneVfxPatch) => {
    if (onChangeAtmosphereFx) {
      onChangeAtmosphereFx(patch);
    } else if (onChangeAtmosphereFxOverride) {
      onChangeAtmosphereFxOverride(patch.atmosphereFxOverride);
    }
  };

  const handleAddProfile = (profile: AtmosphereFxProfile) => {
    if (isAtMaxLimit || activeProfileSet.has(profile)) return;
    const nextList = appendProfileToFlatVfxList(activeFlatList, profile);
    if (nextList.length === activeFlatList.length) return;
    commitVfxPatch(serializeFlatVfxListToScenePatch(nextList));
  };

  const handleRemoveProfile = (profile: AtmosphereFxProfile) => {
    const nextList = removeProfileFromFlatVfxList(activeFlatList, profile);
    commitVfxPatch(serializeFlatVfxListToScenePatch(nextList));
  };

  const handleRemoveAll = () => {
    commitVfxPatch(serializeFlatVfxListToScenePatch([]));
  };

  const handleResetToAuto = () => {
    commitVfxPatch(buildResetAutoVfxPatch());
  };

  const handlePreviewLibraryProfile = (profile: AtmosphereFxProfile) => {
    setOpen(false);
    if (activeProfileSet.has(profile)) {
      onPreviewVfx(profile, activeProfiles);
    } else if (activeProfiles.length > 0 && activeProfiles.length < MAX_ACTIVE_FLAT_VFX) {
      onPreviewVfx(profile, [...activeProfiles, profile]);
    } else {
      onPreviewVfx(profile, [profile]);
    }
  };

  // Sahne kartındaki Mor/Menekşe VFX rozeti (v5.1.4 çoklu efekt uyumlu)
  let badgeText = '🚫 Görsel: Yok';
  let badgeTitle = 'Sahne görsel efektlerini (Multi-VFX) görüntüle, önizle, ekle veya kaldır';
  let badgeClass =
    'border-white/[0.08] bg-transparent text-[#64748B] hover:border-violet-400/35 hover:text-violet-200';

  if (isMotion) {
    const opt =
      MOTION_ATMOSPHERE_OPTIONS.find((o) => o.id === currentMotionAtmo) ||
      MOTION_ATMOSPHERE_OPTIONS[0];
    if (currentMotionAtmo === 'none') {
      badgeText = '🚫 Görsel: Yok';
      badgeTitle = 'Animasyon sahnesinde görsel atmosfer katmanı kapalı — düzenlemek için tıklayın';
      badgeClass =
        'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-violet-400/35 hover:text-violet-200';
    } else if (currentMotionAtmo !== 'auto') {
      badgeText = `${opt.emoji} Görsel: ${opt.labelTr}`;
      badgeTitle = `Manuel Animasyon Görsel Efekti: ${opt.labelTr} — değiştirmek veya önizlemek için tıklayın`;
      badgeClass =
        'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:border-amber-400/75 hover:bg-amber-500/25';
    } else {
      badgeText = '✨ Görsel (Oto): Atmosfer';
      badgeTitle = 'Animasyon şablonu otomatik görsel atmosfer kullanır — değiştirmek veya kapatmak için tıklayın';
      badgeClass =
        'border-violet-400/45 bg-violet-500/14 text-violet-200 hover:border-violet-400/70 hover:bg-violet-500/24';
    }
  } else {
    if (activeCount === 0) {
      badgeText = '🚫 Görsel: Yok';
      badgeTitle =
        scene.atmosphereFxOverride === 'none'
          ? 'Bu sahnede görsel Atmosfer VFX kapalı — efekt eklemek için tıklayın'
          : 'Bu sahnede aktif görsel efekt yok — efekt eklemek için tıklayın';
      badgeClass =
        scene.atmosphereFxOverride === 'none'
          ? 'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-violet-400/35 hover:text-violet-200'
          : 'border-white/[0.08] bg-transparent text-[#64748B] hover:border-violet-400/35 hover:text-violet-200';
    } else if (activeCount === 1) {
      const first = activeFlatList[0];
      const meta = ATMOSPHERE_VFX_LABEL_MAP[first.profile];
      if (first.isAuto) {
        badgeText = `${meta.emoji} Görsel (Oto): ${meta.shortLabelTr}`;
        badgeTitle = `Otomatik Görsel Efekt (VFX): ${meta.labelTr}${atmosphereFxMode === 'off' ? ' (Genel ayar kapalı olduğu için pasif)' : ''} — üstüne efekt eklemek, önizlemek veya kaldırmak için tıklayın`;
        badgeClass =
          atmosphereFxMode === 'off'
            ? 'border-white/[0.1] bg-white/[0.03] text-[#94A3B8] hover:border-violet-400/35 hover:text-violet-200'
            : 'border-violet-400/45 bg-violet-500/14 text-violet-200 hover:border-violet-400/70 hover:bg-violet-500/24';
      } else {
        badgeText = `${meta.emoji} Görsel: ${meta.shortLabelTr}`;
        badgeTitle = `Manuel Görsel Efekt (VFX): ${meta.labelTr}${atmosphereFxMode === 'off' ? ' (Not: Genel Atmosfer VFX kapalı)' : ''} — üstüne efekt eklemek, önizlemek veya kaldırmak için tıklayın`;
        badgeClass =
          'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:border-amber-400/75 hover:bg-amber-500/25';
      }
    } else {
      const joinedNames = activeFlatList
        .map((entry) => ATMOSPHERE_VFX_LABEL_MAP[entry.profile].shortLabelTr)
        .join(' + ');
      badgeText = `✨ Görsel (${activeCount}): ${joinedNames}`;
      badgeTitle = `Çoklu Görsel Efekt (${activeCount} katman): ${joinedNames}${atmosphereFxMode === 'off' ? ' (Not: Genel Atmosfer VFX kapalı)' : ''} — düzenlemek veya canlı önizlemek için tıklayın`;
      badgeClass =
        'border-violet-400/60 bg-violet-500/20 text-violet-100 hover:border-violet-300/80 hover:bg-violet-500/30';
    }
  }

  return (
    <div
      className="relative inline-flex items-center"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid={triggerTestId || `scene-vfx-badge-${scene.id}`}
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
            aria-label={`Sahne #${scene.orderNumber} Görsel Efektler`}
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
              <Sparkles className="h-3.5 w-3.5 text-violet-300" />
              <span>
                Sahne #{scene.orderNumber} · {isMotion ? 'Animasyon Atmosferi' : 'Görsel Efektler'}
              </span>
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

          {!isMotion ? (
            <>
              {/* Bölüm 1 — Aktif Görsel Efektler (Tek Düz Liste) */}
              <div
                data-testid={`scene-active-vfx-list-${scene.id}`}
                className="mb-3 rounded-lg border border-white/[0.08] bg-[#0B0F17]/85 p-2"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-semibold tracking-wide text-[#CBD5E1]">
                    Aktif Görsel Efektler ({activeCount})
                  </span>
                  {isAtMaxLimit && (
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9.5px] font-medium text-[#94A3B8]">
                      Maks. {MAX_ACTIVE_FLAT_VFX}
                    </span>
                  )}
                </div>

                {activeCount === 0 ? (
                  <p className="py-1.5 text-[11px] text-[#64748B]">
                    🚫 Bu sahnede aktif görsel efekt yok
                  </p>
                ) : (
                  <div className="space-y-1">
                    {activeFlatList.map((item, itemIdx) => {
                      const meta = ATMOSPHERE_VFX_LABEL_MAP[item.profile];
                      return (
                        <div
                          key={`${item.profile}-${itemIdx}`}
                          data-testid={`scene-active-vfx-row-${scene.id}-${itemIdx}`}
                          className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.08] bg-[#111722] px-2 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="text-sm leading-none">{meta.emoji}</span>
                            <span
                              className="truncate text-[11px] font-medium text-[#F1F5F9]"
                              title={meta.descTr}
                            >
                              {meta.labelTr}
                            </span>
                            {item.isAuto && (
                              <span className="shrink-0 rounded border border-violet-400/35 bg-violet-500/15 px-1 py-0.2 text-[9px] font-semibold text-violet-200">
                                Oto
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              data-testid={`scene-active-vfx-preview-${scene.id}-${item.profile}`}
                              onClick={() => {
                                setOpen(false);
                                onPreviewVfx(item.profile, activeProfiles);
                              }}
                              title={`${meta.labelTr} efektini sahne üzerinde 16:9 canlı önizle`}
                              className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-md border border-white/[0.12] bg-white/[0.05] px-1.5 text-[10px] font-medium text-[#E2E8F0] transition-all hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20 hover:text-[#FDE68A] active:scale-[0.97]"
                            >
                              <span>👁️ Önizle</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`scene-active-vfx-remove-${scene.id}-${itemIdx}`}
                              onClick={() => handleRemoveProfile(item.profile)}
                              title={`${meta.labelTr} efektini bu sahneden çıkar`}
                              className="inline-flex h-5 cursor-pointer items-center rounded-md border border-rose-400/35 bg-rose-500/10 px-1.5 text-[10px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.97]"
                            >
                              × Çıkar
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {atmosphereFxMode === 'off' && activeCount > 0 && (
                  <p className="mt-1.5 rounded border border-amber-400/25 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
                    Not: Adım 3 genel Atmosfer VFX ayarı &ldquo;Kapalı&rdquo; konumda. Final render için Sade/Belirgin seçin.
                  </p>
                )}
              </div>

              {/* Bölüm 2 — Görsel Efekt Kütüphanesi (6 Efekt · Tek Toggle Buton) */}
              <div className="mb-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[10.5px] font-semibold tracking-wide text-[#CBD5E1]">
                    Görsel Efekt Kütüphanesi
                  </span>
                  <span className="font-mono text-[9.5px] text-[#64748B]">
                    {ATMOSPHERE_VFX_PROFILE_OPTIONS.length} efekt
                  </span>
                </div>

                <div className="space-y-0.5">
                  {ATMOSPHERE_VFX_PROFILE_OPTIONS.map((opt) => {
                    const isActive = activeProfileSet.has(opt.id);
                    return (
                      <div
                        key={opt.id}
                        className={`flex items-center justify-between gap-1.5 rounded-lg px-1.5 py-1 transition-colors ${
                          isActive ? 'bg-violet-500/12' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="text-sm leading-none">{opt.emoji}</span>
                          <span
                            className="truncate text-[11px] font-medium text-[#E2E8F0]"
                            title={opt.descTr}
                          >
                            {opt.labelTr}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            data-testid={`scene-vfx-preview-${scene.id}-${opt.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePreviewLibraryProfile(opt.id);
                            }}
                            title={`${opt.labelTr} efektini sahne görseli üzerinde 16:9 canlı önizle`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#CBD5E1] transition-all hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20 hover:text-[#FDE68A] active:scale-[0.97]"
                          >
                            <span>👁️ Önizle</span>
                          </button>

                          {isActive ? (
                            <button
                              type="button"
                              data-testid={`scene-vfx-toggle-${scene.id}-${opt.id}`}
                              onClick={() => handleRemoveProfile(opt.id)}
                              title={`${opt.labelTr} efektini aktif listeden çıkar`}
                              className="shrink-0 cursor-pointer rounded-md border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-200 transition-all hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 active:scale-[0.97]"
                            >
                              × Çıkar
                            </button>
                          ) : isAtMaxLimit ? (
                            <span className="shrink-0 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-[#64748B]">
                              Maks. {MAX_ACTIVE_FLAT_VFX}
                            </span>
                          ) : (
                            <button
                              type="button"
                              data-testid={`scene-vfx-toggle-${scene.id}-${opt.id}`}
                              onClick={() => handleAddProfile(opt.id)}
                              title={`${opt.labelTr} efektini bu sahneye ekle`}
                              className="shrink-0 cursor-pointer rounded-md border border-violet-400/45 bg-violet-500/14 px-2 py-0.5 text-[10px] font-medium text-violet-100 transition-all hover:border-violet-300/75 hover:bg-violet-500/25 active:scale-[0.97]"
                            >
                              + Ekle
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bölüm 3 — Tek Sade Alt Satır */}
              <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2">
                {activeCount > 0 ? (
                  <button
                    type="button"
                    data-testid={`scene-vfx-remove-all-${scene.id}`}
                    onClick={handleRemoveAll}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-100 active:scale-[0.98]"
                  >
                    <span>🚫 Tümünü Kaldır</span>
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  data-testid={`scene-vfx-reset-auto-${scene.id}`}
                  onClick={handleResetToAuto}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-violet-400/45 hover:bg-violet-500/15 hover:text-violet-100 active:scale-[0.98]"
                >
                  <span>↺ Otomatiğe Sıfırla</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-2 text-[11px]">
                <div className="text-[#94A3B8]">
                  <span className="font-semibold text-violet-200">
                    {MOTION_ATMOSPHERE_OPTIONS.find((o) => o.id === currentMotionAtmo)?.emoji}{' '}
                    {MOTION_ATMOSPHERE_OPTIONS.find((o) => o.id === currentMotionAtmo)?.labelTr}
                  </span>
                  <p className="mt-0.5 text-[10px]">
                    Değişiklik animasyon parmak izini günceller.
                  </p>
                </div>
                {onPreviewAnimation && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onPreviewAnimation();
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-violet-400/45 bg-violet-500/15 px-2 py-1 text-[10.5px] font-semibold text-violet-100 transition-all hover:border-violet-400/75 hover:bg-violet-500/25 active:scale-[0.98]"
                  >
                    <Eye className="h-3 w-3" />
                    Önizle
                  </button>
                )}
              </div>

              <div className="mb-2.5 space-y-1">
                {MOTION_ATMOSPHERE_OPTIONS.filter((o) => o.id !== 'auto' && o.id !== 'none').map((opt) => {
                  const isSelected = currentMotionAtmo === opt.id;
                  return (
                    <div
                      key={opt.id}
                      className={`flex items-center justify-between gap-1.5 rounded-lg border px-1.5 py-1 transition-colors ${
                        isSelected
                          ? 'border-violet-400/50 bg-violet-500/16'
                          : 'border-white/[0.07] bg-[#0B0F17]/75 hover:border-white/[0.18]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onChangeMotionAtmosphere?.(opt.id);
                          setOpen(false);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-left"
                      >
                        <span className="text-sm leading-none">{opt.emoji}</span>
                        <span className="truncate text-[11.5px] font-medium text-[#F1F5F9]">
                          {opt.labelTr}
                        </span>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-violet-200" />}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(false);
                          onPreviewVfx(opt.previewVfxProfile);
                        }}
                        title={`${opt.labelTr} atmosferini 16:9 canlı önizle`}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-1 text-[10px] font-semibold text-[#E2E8F0] transition-all hover:border-violet-400/60 hover:bg-violet-500/20 hover:text-violet-100 active:scale-[0.97]"
                      >
                        <Eye className="h-3 w-3" />
                        <span>Önizle</span>
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onChangeMotionAtmosphere?.('none');
                    setOpen(false);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-100 active:scale-[0.98]"
                >
                  <span>🚫 Kapat</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeMotionAtmosphere?.('auto');
                    setOpen(false);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] transition-all hover:border-violet-400/45 hover:bg-violet-500/15 hover:text-violet-100 active:scale-[0.98]"
                >
                  <span>↺ Otomatik</span>
                </button>
              </div>
            </>
          )}
        </div>,
          (document.fullscreenElement as HTMLElement | null) || document.body
        )}
    </div>
  );
};
