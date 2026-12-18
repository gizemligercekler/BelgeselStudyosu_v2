import React, { useEffect, useMemo, useState } from 'react';
import { Check, Eye, Palette, Sparkles, X } from 'lucide-react';
import {
  CULTURAL_MOTIFS,
  CULTURAL_MOTIF_IDS,
  type CulturalMotifId,
  MOTION_THEME_IDS,
  MOTION_THEMES,
  type MotionThemeId,
  resolveCulturalMotif,
  resolveMotionTheme,
  type TimelineScene,
} from '../types/editor';
import {
  resolveVisualMoodPreset,
  VISUAL_MOOD_PRESET_IDS,
  VISUAL_MOOD_PRESETS,
  type VisualMoodPreset,
} from '../utils/visualMood';
import {
  buildFallbackGradingSceneSvgDataUri,
  buildLiveThemeMotifPreviewHtml,
  pickThemeLookSampleScenes,
  resolveLiveColorGradingCss,
} from '../utils/themeLivePreview';

export interface ThemeAndLookSelection {
  motionThemeId: MotionThemeId;
  visualMoodPreset: VisualMoodPreset;
  culturalMotif: CulturalMotifId;
}

export interface ThemeAndLookPreviewModalProps {
  open: boolean;
  onClose: () => void;
  projectSlug: string;
  scenes: TimelineScene[];
  mediaCacheBust?: number;
  initialMotionThemeId: MotionThemeId;
  initialVisualMoodPreset: VisualMoodPreset;
  initialCulturalMotif: CulturalMotifId;
  suggestedMotionThemeId?: MotionThemeId;
  isRenderingMotionBatch?: boolean;
  hasMotionScenes?: boolean;
  onApplySettings: (next: ThemeAndLookSelection) => void | Promise<void>;
  onApplyAndRefreshAnimations: (next: ThemeAndLookSelection) => void | Promise<void>;
}

export const ThemeAndLookPreviewModal: React.FC<ThemeAndLookPreviewModalProps> = ({
  open,
  onClose,
  projectSlug,
  scenes,
  mediaCacheBust,
  initialMotionThemeId,
  initialVisualMoodPreset,
  initialCulturalMotif,
  suggestedMotionThemeId,
  isRenderingMotionBatch = false,
  hasMotionScenes = true,
  onApplySettings,
  onApplyAndRefreshAnimations,
}) => {
  const [draftThemeId, setDraftThemeId] = useState<MotionThemeId>(initialMotionThemeId);
  const [draftMoodPreset, setDraftMoodPreset] = useState<VisualMoodPreset>(initialVisualMoodPreset);
  const [draftMotifId, setDraftMotifId] = useState<CulturalMotifId>(initialCulturalMotif);
  const [gradingCompareMode, setGradingCompareMode] = useState<'preview' | 'original'>('preview');
  const [imgLoadFailed, setImgLoadFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraftThemeId(resolveMotionTheme(initialMotionThemeId).id);
    setDraftMoodPreset(resolveVisualMoodPreset(initialVisualMoodPreset));
    setDraftMotifId(resolveCulturalMotif(initialCulturalMotif).id);
    setGradingCompareMode('preview');
    setImgLoadFailed(false);
  }, [open, initialMotionThemeId, initialVisualMoodPreset, initialCulturalMotif]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const samples = useMemo(
    () => pickThemeLookSampleScenes(scenes, projectSlug, mediaCacheBust),
    [scenes, projectSlug, mediaCacheBust]
  );

  const fallbackSvgUri = useMemo(() => buildFallbackGradingSceneSvgDataUri(), []);

  useEffect(() => {
    setImgLoadFailed(false);
  }, [samples.gradingSample?.imageUrl]);

  const activeThemeMeta = resolveMotionTheme(draftThemeId);
  const activeMoodMeta = VISUAL_MOOD_PRESETS[draftMoodPreset];
  const activeMotifMeta = resolveCulturalMotif(draftMotifId);

  const themeMotifSrcDoc = useMemo(
    () =>
      buildLiveThemeMotifPreviewHtml({
        themeId: draftThemeId,
        motifId: draftMotifId,
        sceneTitle: samples.motionSample?.title,
        sceneEra: samples.motionSample?.era,
        sceneExcerpt: samples.motionSample?.excerpt,
        sceneTemplateLabel: samples.motionSample?.templateLabel,
        sceneOrderNumber: samples.motionSample?.orderNumber,
      }),
    [draftThemeId, draftMotifId, samples.motionSample]
  );

  const liveGrading = useMemo(
    () =>
      resolveLiveColorGradingCss(draftMoodPreset, samples.gradingSample?.scene ?? null, {
        includeSceneLightingMood: false,
      }),
    [draftMoodPreset, samples.gradingSample]
  );

  if (!open) return null;

  const showGraded = gradingCompareMode === 'preview' && !liveGrading.exempt;
  const gradingMediaSrc =
    !imgLoadFailed && samples.gradingSample?.imageUrl
      ? samples.gradingSample.imageUrl
      : fallbackSvgUri;
  const isUsingRealGradingScene = Boolean(!imgLoadFailed && samples.gradingSample?.imageUrl);

  const currentSelection: ThemeAndLookSelection = {
    motionThemeId: draftThemeId,
    visualMoodPreset: draftMoodPreset,
    culturalMotif: draftMotifId,
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Canlı Tema, Sinematik Renk ve Kültürel Motif Önizleme"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-3 sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#0B0F17] text-[#F1F5F9] shadow-2xl">
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0F1522] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#FDE68A]">
              <Eye className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-[#F8FAFC] sm:text-base">
                0.1 Saniyelik Canlı Tema, Color Grading &amp; Motif Stüdyosu
              </h2>
              <p className="truncate text-[11px] text-[#94A3B8]">
                Animasyonları beklemeden farklı tema, renk ve mimari motif kombinasyonlarını anında deneyin
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Önizleme penceresini kapat"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#151D2C] text-[#94A3B8] transition-colors hover:border-white/[0.22] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {/* Top 3 Live Draft Selectors */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* 1. Animasyon Teması */}
            <label className="flex flex-col gap-1.5 rounded-lg border border-white/[0.09] bg-[#111826] p-3">
              <span className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                <span>1 · Animasyon Teması</span>
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full border border-white/25"
                  style={{ backgroundColor: activeThemeMeta.accent }}
                />
              </span>
              <select
                aria-label="Önizleme Animasyon Teması"
                value={draftThemeId}
                onChange={(e) => setDraftThemeId(resolveMotionTheme(e.target.value).id)}
                className="w-full rounded-md border border-white/[0.14] bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-[#F8FAFC] outline-none transition-colors focus:border-[#D99B26]/70"
              >
                {MOTION_THEME_IDS.map((tid) => {
                  const t = MOTION_THEMES[tid];
                  const isSuggested = tid === suggestedMotionThemeId;
                  return (
                    <option key={tid} value={tid}>
                      {t.nameTr}
                      {isSuggested ? ' (Önerilen)' : ''}
                    </option>
                  );
                })}
              </select>
              <span className="truncate text-[10px] text-[#64748B]">
                {activeThemeMeta.domainHintTr}
              </span>
            </label>

            {/* 2. Sinematik Renk (Color Grading) */}
            <label className="flex flex-col gap-1.5 rounded-lg border border-white/[0.09] bg-[#111826] p-3">
              <span className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                <span>2 · Sinematik Renk (Color Grading)</span>
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full border border-white/25"
                  style={{ backgroundColor: activeMoodMeta.swatchHex }}
                />
              </span>
              <select
                aria-label="Önizleme Sinematik Renk"
                value={draftMoodPreset}
                onChange={(e) => setDraftMoodPreset(resolveVisualMoodPreset(e.target.value))}
                className="w-full rounded-md border border-white/[0.14] bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-[#F8FAFC] outline-none transition-colors focus:border-[#D99B26]/70"
              >
                {VISUAL_MOOD_PRESET_IDS.map((mid) => {
                  const m = VISUAL_MOOD_PRESETS[mid];
                  return (
                    <option key={mid} value={mid}>
                      {m.labelTr}
                    </option>
                  );
                })}
              </select>
              <span className="truncate text-[10px] text-[#64748B]">{activeMoodMeta.hintTr}</span>
            </label>

            {/* 3. Kültürel Mimari Motif */}
            <label className="flex flex-col gap-1.5 rounded-lg border border-white/[0.09] bg-[#111826] p-3">
              <span className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                <span>3 · Kültürel Mimari Motif</span>
                <span className="text-[11px]" aria-hidden="true">
                  🏛️
                </span>
              </span>
              <select
                aria-label="Önizleme Kültürel Mimari Motif"
                value={draftMotifId}
                onChange={(e) => setDraftMotifId(resolveCulturalMotif(e.target.value).id)}
                className="w-full rounded-md border border-white/[0.14] bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-[#F8FAFC] outline-none transition-colors focus:border-[#D99B26]/70"
              >
                {CULTURAL_MOTIF_IDS.map((mfId) => {
                  const mf = CULTURAL_MOTIFS[mfId];
                  return (
                    <option key={mfId} value={mfId}>
                      {mf.nameTr}
                    </option>
                  );
                })}
              </select>
              <span className="truncate text-[10px] text-[#64748B]">{activeMotifMeta.hintTr}</span>
            </label>
          </div>

          {/* 2 Side-by-Side 16:9 Live Preview Cards */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Card 1: Animasyon Teması + Kültürel Motif (Sandboxed 0-CDN <iframe srcDoc>) */}
            <div className="flex flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#101725]">
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
                    <span className="truncate">Animasyon Teması + Kültürel Motif</span>
                  </div>
                  <p className="truncate text-[10px] text-[#94A3B8]">
                    {activeThemeMeta.nameTr} · {activeMotifMeta.shortLabelTr}
                  </p>
                </div>
                <span className="shrink-0 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
                  {samples.motionSample
                    ? `Sahne #${samples.motionSample.orderNumber}`
                    : 'Örnek Sahne'}
                </span>
              </div>

              <div className="relative aspect-video w-full overflow-hidden bg-[#060910]">
                <iframe
                  title="Animasyon Teması ve Kültürel Motif Canlı Önizleme"
                  sandbox=""
                  srcDoc={themeMotifSrcDoc}
                  className="h-full w-full border-0"
                />
              </div>
            </div>

            {/* Card 2: Sinematik Renk (Color Grading) with Orijinal / Önizleme Toggle */}
            <div className="flex flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#101725]">
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                    <Palette className="h-3.5 w-3.5 shrink-0 text-[#D99B26]" />
                    <span className="truncate">Sinematik Renk (Color Grading)</span>
                  </div>
                  <p className="truncate text-[10px] text-[#94A3B8]">
                    {activeMoodMeta.labelTr}
                    {isUsingRealGradingScene && samples.gradingSample
                      ? ` · Sahne #${samples.gradingSample.orderNumber}`
                      : ' · 16:9 Referans Kare'}
                  </p>
                </div>

                {/* Orijinal / Önizleme Compare Switch */}
                <div
                  role="group"
                  aria-label="Color Grading Karşılaştırma Anahtarı"
                  className="inline-flex shrink-0 items-center rounded-lg border border-white/[0.12] bg-[#0B0F17] p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => setGradingCompareMode('original')}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      gradingCompareMode === 'original'
                        ? 'bg-white/[0.14] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Orijinal
                  </button>
                  <button
                    type="button"
                    onClick={() => setGradingCompareMode('preview')}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      gradingCompareMode === 'preview'
                        ? 'bg-[#D99B26] text-[#0B0F17] font-semibold'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Önizleme
                  </button>
                </div>
              </div>

              <div className="relative isolate aspect-video w-full overflow-hidden bg-[#060910]">
                <img
                  src={gradingMediaSrc}
                  alt={
                    samples.gradingSample
                      ? `Sahne #${samples.gradingSample.orderNumber} Color Grading önizlemesi`
                      : 'Sinematik Color Grading referans önizlemesi'
                  }
                  onError={() => setImgLoadFailed(true)}
                  className="h-full w-full select-none object-cover"
                  style={
                    showGraded && liveGrading.mediaFilterCss !== 'none'
                      ? { filter: liveGrading.mediaFilterCss }
                      : undefined
                  }
                />

                {showGraded && liveGrading.tintOverlayCss && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-[2]"
                    style={{
                      background: liveGrading.tintOverlayCss,
                      mixBlendMode: liveGrading.tintBlendMode || 'soft-light',
                    }}
                  />
                )}
                {showGraded && liveGrading.vignetteOverlayCss && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-[3]"
                    style={{ background: liveGrading.vignetteOverlayCss }}
                  />
                )}
                {showGraded && liveGrading.glowOverlayCss && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-[4]"
                    style={{ background: liveGrading.glowOverlayCss, mixBlendMode: 'screen' }}
                  />
                )}

                <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-[5] rounded border border-white/[0.15] bg-black/70 px-2 py-0.5 font-mono text-[10px] text-[#E2E8F0]">
                  {gradingCompareMode === 'original'
                    ? 'ORİJİNAL · 0 FİLTRE'
                    : `ÖNİZLEME · ${activeMoodMeta.shortLabelTr.toUpperCase()}`}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Action Bar: Strictly 3 Clean Buttons */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-white/[0.08] bg-[#0F1522] px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.14] bg-[#151D2C] px-4 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.26] hover:text-white"
          >
            Vazgeç
          </button>

          <button
            type="button"
            onClick={() => {
              void onApplySettings(currentSelection);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition-colors hover:border-emerald-400/70 hover:bg-emerald-500/25"
          >
            <span>✓ Ayarları Uygula</span>
          </button>

          <button
            type="button"
            disabled={isRenderingMotionBatch || !hasMotionScenes}
            onClick={() => {
              void onApplyAndRefreshAnimations(currentSelection);
              onClose();
            }}
            title={
              hasMotionScenes
                ? 'Seçimleri kaydet ve tüm animasyonları 3x paralel tazele'
                : 'Projede animasyon sahnesi bulunmuyor'
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D99B26]/65 bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA36] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span>🎨 Uygula ve Animasyonları Tazele</span>
          </button>
        </div>
      </div>
    </div>
  );
};
