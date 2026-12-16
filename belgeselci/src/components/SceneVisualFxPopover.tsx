import React, { useEffect, useRef, useState } from 'react';
import { Check, Eye, Sparkles, X } from 'lucide-react';
import {
  AtmosphereFxMode,
  AtmosphereFxOverride,
  TimelineScene,
} from '../types/editor';
import { resolveSceneMediaType } from '../utils/timelineMath';
import {
  CinemaVfxPreviewProfile,
  normalizeAtmosphereFxOverrideProfile,
  resolveAutoPreviewAtmosphereProfile,
} from './CinemaVfxPreviewOverlay';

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
  onChangeAtmosphereFxOverride: (next: AtmosphereFxOverride) => void;
  onChangeMotionAtmosphere?: (next: MotionAtmosphereChoice) => void;
  onPreviewVfx: (profile: CinemaVfxPreviewProfile | 'none') => void;
  onPreviewAnimation?: () => void;
}

export const SceneVisualFxPopover: React.FC<SceneVisualFxPopoverProps> = ({
  scene,
  atmosphereFxMode,
  onChangeAtmosphereFxOverride,
  onChangeMotionAtmosphere,
  onPreviewVfx,
  onPreviewAnimation,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const isMotion = resolveSceneMediaType(scene) === 'motion_graphic';
  const currentOverride = normalizeAtmosphereFxOverrideProfile(scene.atmosphereFxOverride);
  const autoProfile = !isMotion ? resolveAutoPreviewAtmosphereProfile(scene) : null;
  const currentMotionAtmo = normalizeMotionAtmosphereChoice(
    (scene.motionSpec?.data as Record<string, unknown> | undefined)?.atmosphere
  );

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  // Compute badge text & styling (v5.1.1: explicit "Görsel" prefix + violet/amber palette distinct from sky/cyan audio SFX)
  let badgeText = '🚫 Görsel: Yok';
  let badgeTitle = 'Sahne görsel efektini (Atmosfer VFX) görüntüle, önizle, ekle veya kaldır';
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
    if (currentOverride === 'none') {
      badgeText = '🚫 Görsel: Yok';
      badgeTitle = 'Bu sahnede görsel Atmosfer VFX manuel olarak kapatıldı — değiştirmek için tıklayın';
      badgeClass =
        'border-white/[0.12] bg-white/[0.04] text-[#94A3B8] hover:border-violet-400/35 hover:text-violet-200';
    } else if (currentOverride !== 'auto') {
      const meta = ATMOSPHERE_VFX_LABEL_MAP[currentOverride];
      badgeText = `${meta.emoji} Görsel: ${meta.shortLabelTr}`;
      badgeTitle = `Manuel Görsel Efekt (VFX): ${meta.labelTr}${atmosphereFxMode === 'off' ? ' (Not: Genel Atmosfer VFX kapalı)' : ''} — önizlemek, değiştirmek veya kaldırmak için tıklayın`;
      badgeClass =
        'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:border-amber-400/75 hover:bg-amber-500/25';
    } else if (autoProfile) {
      const meta = ATMOSPHERE_VFX_LABEL_MAP[autoProfile];
      badgeText = `${meta.emoji} Görsel (Oto): ${meta.shortLabelTr}`;
      badgeTitle = `Otomatik Görsel Efekt (VFX): ${meta.labelTr}${atmosphereFxMode === 'off' ? ' (Genel ayar kapalı olduğu için pasif)' : ''} — önizlemek, değiştirmek veya kaldırmak için tıklayın`;
      badgeClass =
        atmosphereFxMode === 'off'
          ? 'border-white/[0.1] bg-white/[0.03] text-[#94A3B8] hover:border-violet-400/35 hover:text-violet-200'
          : 'border-violet-400/45 bg-violet-500/14 text-violet-200 hover:border-violet-400/70 hover:bg-violet-500/24';
    }
  }

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid={`scene-vfx-badge-${scene.id}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={badgeTitle}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex max-w-[215px] cursor-pointer items-center gap-1 truncate rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-all active:scale-[0.98] ${badgeClass}`}
      >
        <span className="truncate">{badgeText}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Sahne #${scene.orderNumber} Görsel Efekt (VFX) Kontrolü`}
          className="absolute left-0 top-full z-40 mt-1.5 w-76 rounded-xl border border-white/[0.12] bg-[#111722] p-2.5 font-sans text-xs text-[#E2E8F0] shadow-2xl shadow-black/75 ring-1 ring-black/40 sm:w-80"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 pb-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F1F5F9]">
              <Sparkles className="h-3.5 w-3.5 text-[#D99B26]" />
              Sahne #{scene.orderNumber} · {isMotion ? 'Animasyon Atmosferi' : 'Görsel Efekt (VFX)'}
            </span>
            <button
              type="button"
              aria-label="Kapat"
              onClick={() => setOpen(false)}
              className="cursor-pointer rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:bg-white/[0.1] hover:text-[#F1F5F9]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          {/* Current Effective Summary */}
          {!isMotion ? (
            <div className="mb-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/80 px-2.5 py-2 text-[11px]">
              {currentOverride === 'none' ? (
                <div className="text-[#94A3B8]">
                  <span className="font-semibold text-[#E2E8F0]">🚫 Efekt Kapatıldı</span>
                  {autoProfile && (
                    <p className="mt-0.5 text-[10px] text-[#64748B]">
                      Otomatik algılanan ({ATMOSPHERE_VFX_LABEL_MAP[autoProfile].labelTr}) bu sahnede engellendi.
                    </p>
                  )}
                </div>
              ) : currentOverride !== 'auto' ? (
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-[#FDE68A]">
                      {ATMOSPHERE_VFX_LABEL_MAP[currentOverride].emoji}{' '}
                      Manuel: {ATMOSPHERE_VFX_LABEL_MAP[currentOverride].labelTr}
                    </span>
                    <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                      {ATMOSPHERE_VFX_LABEL_MAP[currentOverride].descTr}
                    </p>
                  </div>
                </div>
              ) : autoProfile ? (
                <div>
                  <span className="font-semibold text-violet-200">
                    {ATMOSPHERE_VFX_LABEL_MAP[autoProfile].emoji}{' '}
                    Otomatik Görsel: {ATMOSPHERE_VFX_LABEL_MAP[autoProfile].labelTr}
                  </span>
                  <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                    Sahne bağlamına göre final renderda otomatik uygulanır.
                  </p>
                </div>
              ) : (
                <div className="text-[#94A3B8]">
                  Bu sahnede otomatik görsel efekt yok. Aşağıdan tek tıkla ekleyebilir veya canlı önizleyebilirsiniz.
                </div>
              )}
              {atmosphereFxMode === 'off' && (
                <p className="mt-1.5 rounded border border-amber-400/25 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
                  Not: Adım 3 genel Atmosfer VFX ayarı &ldquo;Kapalı&rdquo; konumda. Final render için Sade/Belirgin seçin.
                </p>
              )}
            </div>
          ) : (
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
          )}

          {/* Quick Auto / None Controls */}
          <div className="mb-2 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (isMotion) {
                  onChangeMotionAtmosphere?.('auto');
                } else {
                  onChangeAtmosphereFxOverride('auto');
                }
                setOpen(false);
              }}
              className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-all active:scale-[0.98] ${
                (isMotion ? currentMotionAtmo === 'auto' : currentOverride === 'auto')
                  ? 'border-violet-400/55 bg-violet-500/20 text-violet-100'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-white/[0.24] hover:bg-white/[0.06]'
              }`}
            >
              <span>⚡ Otomatik</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (isMotion) {
                  onChangeMotionAtmosphere?.('none');
                } else {
                  onChangeAtmosphereFxOverride('none');
                }
                setOpen(false);
              }}
              className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-all active:scale-[0.98] ${
                (isMotion ? currentMotionAtmo === 'none' : currentOverride === 'none')
                  ? 'border-rose-400/55 bg-rose-500/20 text-rose-100'
                  : 'border-white/[0.1] bg-[#0B0F17] text-[#CBD5E1] hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200'
              }`}
            >
              <span>🚫 Efekt Yok (Kaldır)</span>
            </button>
          </div>

          {/* Profile List with Live 16:9 Preview Button */}
          {!isMotion ? (
            <div className="space-y-1">
              {ATMOSPHERE_VFX_PROFILE_OPTIONS.map((opt) => {
                const isSelected = currentOverride === opt.id;
                const isAutoHit = currentOverride === 'auto' && autoProfile === opt.id;
                return (
                  <div
                    key={opt.id}
                    className={`flex items-center justify-between gap-1.5 rounded-lg border px-1.5 py-1 transition-colors ${
                      isSelected
                        ? 'border-amber-400/50 bg-amber-500/14'
                        : isAutoHit
                          ? 'border-violet-400/40 bg-violet-500/12'
                          : 'border-white/[0.07] bg-[#0B0F17]/75 hover:border-white/[0.18]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onChangeAtmosphereFxOverride(opt.id);
                        setOpen(false);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-left"
                    >
                      <span className="text-sm leading-none">{opt.emoji}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11.5px] font-medium text-[#F1F5F9]">
                          {opt.labelTr}
                          {isAutoHit && (
                            <span className="ml-1 text-[9.5px] font-normal text-violet-300">(Oto)</span>
                          )}
                        </span>
                      </span>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#FDE68A]" />}
                    </button>
                    <button
                      type="button"
                      data-testid={`scene-vfx-preview-${scene.id}-${opt.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        onPreviewVfx(opt.id);
                      }}
                      title={`${opt.labelTr} efektini sahne görseli üzerinde 16:9 canlı önizle`}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-1 text-[10px] font-semibold text-[#E2E8F0] transition-all hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20 hover:text-[#FDE68A] active:scale-[0.97]"
                    >
                      <Eye className="h-3 w-3" />
                      <span>Önizle</span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1">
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
          )}
        </div>
      )}
    </div>
  );
};
