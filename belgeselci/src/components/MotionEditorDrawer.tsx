import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { CinematicSceneTheme, SceneMotionSpec, TimelineScene } from '../types/editor';
import { saveCustomMotionHtml } from '../services/editorApi';

type MotionTemplateChoice =
  | 'highlighter_doc'
  | 'data_chart'
  | 'timeline_bar'
  | 'route_map'
  | 'cinematic_scene'
  | 'custom_html';

const CINEMATIC_THEME_OPTIONS: ReadonlyArray<{
  value: CinematicSceneTheme;
  label: string;
  desc: string;
}> = [
  { value: 'eden_paradise', label: 'Aden Bahçesi / Cennet', desc: 'Altın şafak, nehir yansıması ve hayat ağacı' },
  { value: 'sacred_temple', label: 'Kutsal Tapınak / Mimari', desc: 'Anıtsal T-sütunlar ve hacimsel ışık huzmeleri' },
  { value: 'cosmos_stars', label: 'Kozmos & Yıldızlar', desc: 'Dönen yıldız alanı ve altın takımyıldız çizgileri' },
  { value: 'ancient_desert', label: 'Antik Çöl & Bozkır', desc: 'Katmanlı gün batımı tepeleri ve kum/pus akışı' },
  { value: 'evolution_tree', label: 'Yaşam & Medeniyet Ağacı', desc: 'Kökten dallara altın ışıkla çizilen ağaç' },
];

const TEMPLATE_OPTIONS: ReadonlyArray<{
  value: MotionTemplateChoice;
  label: string;
  desc: string;
}> = [
  {
    value: 'highlighter_doc',
    label: 'Belge / Fosforlu Kalem',
    desc: 'Kelime kelime kinetik akış ve çok satırlı fosforlu vurgulama',
  },
  {
    value: 'cinematic_scene',
    label: 'Atmosferik Sahne (Cennet / Tapınak / Kozmos / Çöl / Ağaç)',
    desc: 'Soyut ve manevi anlatılar için 5 temalı sinematik sahne animasyonu',
  },
  {
    value: 'data_chart',
    label: 'Veri & İstatistik Grafiği',
    desc: 'Sütun, çizgi veya büyük sayaç animasyonu',
  },
  {
    value: 'timeline_bar',
    label: 'Tarihsel Zaman Çizelgesi',
    desc: 'Parlayan altın eksen üzerinde kronolojik duraklar',
  },
  {
    value: 'route_map',
    label: 'Rota & Harita Animasyonu',
    desc: 'Zengin topografik harita üzerinde kamera takipli rota ve duraklar',
  },
  {
    value: 'custom_html',
    label: 'Özel HTML (Gemini 4 Neon)',
    desc: 'window.setTime(t, duration) uyumlu tek-dosya HTML yapıştır',
  },
];

interface DataChartItem {
  label: string;
  value: number;
}

interface TimelineBarEvent {
  year: string;
  label: string;
  highlight?: boolean;
}

interface RouteMapStop {
  name: string;
  year?: string;
  x: number;
  y: number;
}

interface MotionEditorDrawerProps {
  scene: TimelineScene;
  projectSlug: string;
  isRendering: boolean;
  onEnsureProjectSlug: () => Promise<string>;
  onSaveSpec: (nextSpec: SceneMotionSpec) => void;
  onRenderScene: (nextSpec: SceneMotionSpec) => Promise<void>;
  onClose: () => void;
}

function getInitialTemplate(spec?: SceneMotionSpec): MotionTemplateChoice {
  if (spec?.customHtmlPath || spec?.template === 'custom_html') return 'custom_html';
  const t = spec?.template;
  if (
    t === 'data_chart' ||
    t === 'timeline_bar' ||
    t === 'route_map' ||
    t === 'highlighter_doc' ||
    t === 'cinematic_scene'
  ) {
    return t;
  }
  return 'highlighter_doc';
}

function normalizeCinematicTheme(raw: unknown): CinematicSceneTheme {
  const s = String(raw || '').trim();
  if (
    s === 'eden_paradise' ||
    s === 'sacred_temple' ||
    s === 'cosmos_stars' ||
    s === 'ancient_desert' ||
    s === 'evolution_tree'
  ) {
    return s;
  }
  return 'sacred_temple';
}

export const MotionEditorDrawer: React.FC<MotionEditorDrawerProps> = ({
  scene,
  projectSlug,
  isRendering,
  onEnsureProjectSlug,
  onSaveSpec,
  onRenderScene,
  onClose,
}) => {
  const rawData = (scene.motionSpec?.data || {}) as Record<string, unknown>;
  const [template, setTemplate] = useState<MotionTemplateChoice>(() =>
    getInitialTemplate(scene.motionSpec)
  );

  // 1. highlighter_doc fields
  const [sourceLabel, setSourceLabel] = useState<string>(
    typeof rawData.sourceLabel === 'string' && rawData.sourceLabel
      ? rawData.sourceLabel
      : scene.era || scene.cleanTitle
  );
  const [paperStyle, setPaperStyle] = useState<'parchment_dark' | 'archive_light'>(
    rawData.paperStyle === 'archive_light' ? 'archive_light' : 'parchment_dark'
  );
  const [excerpt, setExcerpt] = useState<string>(
    typeof rawData.excerpt === 'string' && rawData.excerpt
      ? rawData.excerpt
      : scene.matchedExcerpt || scene.cleanTitle
  );
  const [highlightsText, setHighlightsText] = useState<string>(() => {
    const arr = Array.isArray(rawData.highlights)
      ? rawData.highlights.map((h) => String(h || '').trim()).filter(Boolean)
      : [];
    return arr.join('\n');
  });

  // 2. data_chart fields
  const [chartTitle, setChartTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [chartSubtitle, setChartSubtitle] = useState<string>(
    typeof rawData.subtitle === 'string' ? rawData.subtitle : scene.era || ''
  );
  const [chartType, setChartType] = useState<'bar' | 'line' | 'counter'>(
    rawData.chartType === 'line' || rawData.chartType === 'counter' ? rawData.chartType : 'bar'
  );
  const [chartUnit, setChartUnit] = useState<string>(
    typeof rawData.unit === 'string' ? rawData.unit : ''
  );
  const [chartItems, setChartItems] = useState<DataChartItem[]>(() => {
    const arr = Array.isArray(rawData.items)
      ? (rawData.items as Array<{ label?: unknown; value?: unknown }>)
          .map((it) => ({
            label: String(it?.label || '').trim(),
            value: Number(it?.value) || 0,
          }))
          .filter((it) => it.label)
      : [];
    return arr.length > 0
      ? arr
      : [
          { label: 'Dönem I', value: 40 },
          { label: 'Dönem II', value: 75 },
          { label: 'Dönem III', value: 100 },
        ];
  });

  // 3. timeline_bar fields
  const [timelineTitle, setTimelineTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [timelineEvents, setTimelineEvents] = useState<TimelineBarEvent[]>(() => {
    const arr = Array.isArray(rawData.events)
      ? (rawData.events as Array<{ year?: unknown; label?: unknown; highlight?: unknown }>)
          .map((ev) => ({
            year: String(ev?.year || '').trim(),
            label: String(ev?.label || '').trim(),
            highlight: Boolean(ev?.highlight),
          }))
          .filter((ev) => ev.year || ev.label)
      : [];
    return arr.length > 0
      ? arr
      : [
          { year: scene.era || 'M.S. 325', label: scene.cleanTitle, highlight: true },
          { year: 'Sonraki Dönem', label: 'Tarihsel Etki', highlight: false },
        ];
  });

  // 4. route_map fields
  const [mapTitle, setMapTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [mapRegion, setMapRegion] = useState<string>(
    typeof rawData.region === 'string' && rawData.region
      ? rawData.region
      : scene.era || 'Tarihsel Coğrafya'
  );
  const [mapStops, setMapStops] = useState<RouteMapStop[]>(() => {
    const arr = Array.isArray(rawData.stops)
      ? (rawData.stops as Array<{ name?: unknown; year?: unknown; x?: unknown; y?: unknown }>)
          .map((st, idx) => ({
            name: String(st?.name || '').trim(),
            year: String(st?.year || '').trim(),
            x: Number.isFinite(Number(st?.x)) ? Number(st.x) : 25 + idx * 25,
            y: Number.isFinite(Number(st?.y)) ? Number(st.y) : 50,
          }))
          .filter((st) => st.name)
      : [];
    return arr.length >= 2
      ? arr
      : [
          { name: 'Göbeklitepe', year: '', x: 30, y: 48 },
          { name: 'Mezopotamya', year: '', x: 72, y: 58 },
        ];
  });

  // 5. cinematic_scene fields
  const [cinematicTheme, setCinematicTheme] = useState<CinematicSceneTheme>(() =>
    normalizeCinematicTheme(rawData.theme)
  );
  const [cinematicEraLabel, setCinematicEraLabel] = useState<string>(
    typeof rawData.eraLabel === 'string' ? rawData.eraLabel : scene.era || ''
  );
  const [cinematicHeadline, setCinematicHeadline] = useState<string>(
    typeof rawData.headline === 'string' && rawData.headline
      ? rawData.headline
      : scene.cleanTitle
  );
  const [cinematicSubtext, setCinematicSubtext] = useState<string>(
    typeof rawData.subtext === 'string'
      ? rawData.subtext
      : scene.matchedExcerpt || ''
  );
  const [cinematicKeywordsText, setCinematicKeywordsText] = useState<string>(() => {
    const arr = Array.isArray(rawData.keywords)
      ? rawData.keywords.map((k) => String(k || '').trim()).filter(Boolean)
      : [];
    return arr.join(', ');
  });

  // 6. custom_html fields
  const [customHtmlCode, setCustomHtmlCode] = useState<string>('');
  const [savedCustomHtmlPath, setSavedCustomHtmlPath] = useState<string>(
    scene.motionSpec?.customHtmlPath || ''
  );

  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [isSavingHtml, setIsSavingHtml] = useState(false);

  const buildMotionSpec = (customPathOverride?: string): SceneMotionSpec => {
    const existingRendered = scene.motionSpec?.renderedPath;
    if (template === 'custom_html') {
      return {
        template: 'custom_html',
        customHtmlPath: customPathOverride ?? savedCustomHtmlPath,
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: {},
      };
    }

    if (template === 'cinematic_scene') {
      const keywords = cinematicKeywordsText
        .split(/\r?\n|,/)
        .map((k) => k.trim())
        .filter(Boolean)
        .slice(0, 5);
      return {
        template: 'cinematic_scene',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: {
          theme: cinematicTheme,
          eraLabel: cinematicEraLabel.trim(),
          headline: cinematicHeadline.trim() || scene.cleanTitle,
          subtext: cinematicSubtext.trim(),
          keywords,
        },
      };
    }

    if (template === 'data_chart') {
      return {
        template: 'data_chart',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: {
          title: chartTitle.trim() || scene.cleanTitle,
          subtitle: chartSubtitle.trim(),
          chartType,
          unit: chartUnit.trim(),
          items: chartItems
            .map((it) => ({ label: it.label.trim(), value: Number(it.value) || 0 }))
            .filter((it) => it.label.length > 0),
        },
      };
    }

    if (template === 'timeline_bar') {
      return {
        template: 'timeline_bar',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: {
          title: timelineTitle.trim() || scene.cleanTitle,
          events: timelineEvents
            .map((ev) => ({
              year: ev.year.trim(),
              label: ev.label.trim(),
              ...(ev.highlight ? { highlight: true } : {}),
            }))
            .filter((ev) => ev.year.length > 0 || ev.label.length > 0),
        },
      };
    }

    if (template === 'route_map') {
      return {
        template: 'route_map',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: {
          title: mapTitle.trim() || scene.cleanTitle,
          region: mapRegion.trim() || 'Tarihsel Coğrafya',
          stops: mapStops
            .map((st) => ({
              name: st.name.trim(),
              ...(st.year?.trim() ? { year: st.year.trim() } : {}),
              x: Math.max(0, Math.min(100, Number(st.x) || 50)),
              y: Math.max(0, Math.min(100, Number(st.y) || 50)),
            }))
            .filter((st) => st.name.length > 0),
        },
      };
    }

    const highlights = highlightsText
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      template: 'highlighter_doc',
      ...(existingRendered ? { renderedPath: existingRendered } : {}),
      data: {
        sourceLabel: sourceLabel.trim() || scene.era || scene.cleanTitle,
        excerpt: excerpt.trim() || scene.cleanTitle,
        highlights,
        paperStyle,
      },
    };
  };

  const ensureCustomHtmlSavedIfNeeded = async (): Promise<string | undefined> => {
    if (template !== 'custom_html') return undefined;
    if (customHtmlCode.trim().length > 0) {
      setIsSavingHtml(true);
      try {
        const slug = projectSlug || (await onEnsureProjectSlug());
        const saved = await saveCustomMotionHtml(slug, {
          sceneId: scene.id,
          orderNumber: scene.orderNumber,
          html: customHtmlCode,
        });
        setSavedCustomHtmlPath(saved.relativePath);
        return saved.relativePath;
      } finally {
        setIsSavingHtml(false);
      }
    }
    if (!savedCustomHtmlPath) {
      throw new Error('Lütfen önce özel HTML kodunu yapıştırın.');
    }
    return savedCustomHtmlPath;
  };

  const handleSaveOnly = async () => {
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const customPath = await ensureCustomHtmlSavedIfNeeded();
      const nextSpec = buildMotionSpec(customPath);
      onSaveSpec(nextSpec);
      setLocalSuccess('Animasyon verisi sahneye kaydedildi.');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Animasyon verisi kaydedilemedi.');
    }
  };

  const handleRenderClick = async () => {
    setLocalError(null);
    setLocalSuccess(null);
    try {
      const customPath = await ensureCustomHtmlSavedIfNeeded();
      const nextSpec = buildMotionSpec(customPath);
      onSaveSpec(nextSpec);
      await onRenderScene(nextSpec);
      setLocalSuccess('1080p 30fps animasyon render edildi ve oynatıcıya bağlandı.');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Animasyon render edilemedi.');
    }
  };

  const busy = isRendering || isSavingHtml;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mt-3 rounded-md border border-violet-400/35 bg-[#0F1520] p-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-violet-400" />
          <span className="text-xs font-semibold text-[#F1F5F9]">
            Sahne #{scene.orderNumber} — Animasyon Düzenleyici (1920×1080 · 30fps)
          </span>
          {scene.motionSpec?.renderedPath && (
            <span className="rounded border border-emerald-500/35 bg-emerald-950/30 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
              Hazır: {scene.motionSpec.renderedPath.split('/').pop()}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-[#94A3B8] hover:bg-white/[0.06] hover:text-[#F1F5F9]"
          aria-label="Animasyon düzenleyiciyi kapat"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Template Selector */}
      <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {TEMPLATE_OPTIONS.map((opt) => {
          const active = template === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={busy}
              onClick={() => {
                setTemplate(opt.value);
                setLocalError(null);
                setLocalSuccess(null);
              }}
              title={opt.desc}
              className={`rounded-md border px-2.5 py-2 text-left text-[11px] font-medium transition-colors ${
                active
                  ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                  : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Dynamic Form Fields */}
      <div className="mt-3.5 space-y-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/75 p-3.5">
        {template === 'cinematic_scene' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Atmosferik Sahne Teması (theme)
                </label>
                <select
                  value={cinematicTheme}
                  onChange={(e) => setCinematicTheme(normalizeCinematicTheme(e.target.value))}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                >
                  {CINEMATIC_THEME_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} — {opt.desc}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Üst Dönem / Bağlam Etiketi (eraLabel)
                </label>
                <input
                  type="text"
                  value={cinematicEraLabel}
                  onChange={(e) => setCinematicEraLabel(e.target.value)}
                  placeholder="örn. M.Ö. 9600 · YUKARI MEZOPOTAMYA"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Ana Sinematik Başlık (headline — kelime kelime belirir)
              </label>
              <input
                type="text"
                value={cinematicHeadline}
                onChange={(e) => setCinematicHeadline(e.target.value)}
                placeholder="örn. İnsanlığın İlk Kutsal Eşiği"
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Alt Anlatı Cümlesi (subtext — tam ve kesiksiz cümle)
              </label>
              <textarea
                rows={2}
                value={cinematicSubtext}
                onChange={(e) => setCinematicSubtext(e.target.value)}
                placeholder="Bozkırın ortasında yükselen anıtsal taşlar..."
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs leading-relaxed text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Kavram Rozetleri (keywords){' '}
                <span className="text-[#64748B]">(Virgül veya satır sonuyla ayırın · maks. 5)</span>
              </label>
              <input
                type="text"
                value={cinematicKeywordsText}
                onChange={(e) => setCinematicKeywordsText(e.target.value)}
                placeholder="Kutsal Merkez, Anadolu, İlk Uygarlık, Ortak Bellek"
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
              />
            </div>
          </>
        )}

        {template === 'highlighter_doc' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Kaynak Künyesi (sourceLabel)
                </label>
                <input
                  type="text"
                  value={sourceLabel}
                  onChange={(e) => setSourceLabel(e.target.value)}
                  placeholder="örn. İskenderiye Arşivi · M.S. 4. Yüzyıl"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Kâğıt Teması
                </label>
                <select
                  value={paperStyle}
                  onChange={(e) =>
                    setPaperStyle(
                      e.target.value === 'archive_light' ? 'archive_light' : 'parchment_dark'
                    )
                  }
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                >
                  <option value="parchment_dark">Koyu Parşömen (Dark)</option>
                  <option value="archive_light">Arşiv Kâğıdı (Sıcak Açık)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Belge Alıntı Metni (excerpt)
              </label>
              <textarea
                rows={3}
                value={excerpt}
                onChange={(e) => setExcerpt(e.target.value)}
                placeholder="Ekranda görünecek tarihsel metin veya alıntı..."
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs leading-relaxed text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Fosforlu Kalemle Vurgulanacak İfadeler{' '}
                <span className="text-[#64748B]">(Her satıra bir ifade veya virgülle ayırın)</span>
              </label>
              <textarea
                rows={2}
                value={highlightsText}
                onChange={(e) => setHighlightsText(e.target.value)}
                placeholder={'en büyük bilgi merkezi\nbinlerce parşömen rulosu'}
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
              />
            </div>
          </>
        )}

        {template === 'data_chart' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">Başlık</label>
                <input
                  type="text"
                  value={chartTitle}
                  onChange={(e) => setChartTitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Grafik Türü
                </label>
                <select
                  value={chartType}
                  onChange={(e) => setChartType(e.target.value as 'bar' | 'line' | 'counter')}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                >
                  <option value="bar">Sütun (Bar)</option>
                  <option value="line">Çizgi (Line)</option>
                  <option value="counter">Büyük Sayaç (Counter)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">Birim</label>
                <input
                  type="text"
                  value={chartUnit}
                  onChange={(e) => setChartUnit(e.target.value)}
                  placeholder="Milyon / %"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Alt Başlık
                </label>
                <input
                  type="text"
                  value={chartSubtitle}
                  onChange={(e) => setChartSubtitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#94A3B8]">Veri Noktaları</span>
                <button
                  type="button"
                  onClick={() =>
                    setChartItems((prev) => [
                      ...prev,
                      { label: `Öğe ${prev.length + 1}`, value: 50 },
                    ])
                  }
                  className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-violet-400/50"
                >
                  <Plus className="h-3 w-3 text-violet-400" />
                  <span>Satır Ekle</span>
                </button>
              </div>
              {chartItems.map((it, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={it.label}
                    onChange={(e) =>
                      setChartItems((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, label: e.target.value } : row))
                      )
                    }
                    placeholder="Etiket (örn. M.S. 117)"
                    className="flex-1 rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                  />
                  <input
                    type="number"
                    step="any"
                    value={it.value}
                    onChange={(e) =>
                      setChartItems((prev) =>
                        prev.map((row, idx) =>
                          idx === i ? { ...row, value: Number(e.target.value) } : row
                        )
                      )
                    }
                    className="w-28 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={chartItems.length <= 1}
                    onClick={() => setChartItems((prev) => prev.filter((_, idx) => idx !== i))}
                    className="rounded p-1 text-[#64748B] hover:text-rose-400 disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {template === 'timeline_bar' && (
          <>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Zaman Çizelgesi Başlığı
              </label>
              <input
                type="text"
                value={timelineTitle}
                onChange={(e) => setTimelineTitle(e.target.value)}
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#94A3B8]">Kronolojik Duraklar</span>
                <button
                  type="button"
                  onClick={() =>
                    setTimelineEvents((prev) => [
                      ...prev,
                      { year: 'Tarih', label: 'Yeni Olay', highlight: false },
                    ])
                  }
                  className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-violet-400/50"
                >
                  <Plus className="h-3 w-3 text-violet-400" />
                  <span>Olay Ekle</span>
                </button>
              </div>
              {timelineEvents.map((ev, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={ev.year}
                    onChange={(e) =>
                      setTimelineEvents((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, year: e.target.value } : row))
                      )
                    }
                    placeholder="Yıl (örn. M.S. 325)"
                    className="w-28 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={ev.label}
                    onChange={(e) =>
                      setTimelineEvents((prev) =>
                        prev.map((row, idx) =>
                          idx === i ? { ...row, label: e.target.value } : row
                        )
                      )
                    }
                    placeholder="Kısa olay başlığı"
                    className="min-w-[160px] flex-1 rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                  />
                  <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[#CBD5E1]">
                    <input
                      type="checkbox"
                      checked={Boolean(ev.highlight)}
                      onChange={(e) =>
                        setTimelineEvents((prev) =>
                          prev.map((row, idx) =>
                            idx === i ? { ...row, highlight: e.target.checked } : row
                          )
                        )
                      }
                      className="accent-[#D99B26]"
                    />
                    <span>Vurgu</span>
                  </label>
                  <button
                    type="button"
                    disabled={timelineEvents.length <= 1}
                    onClick={() => setTimelineEvents((prev) => prev.filter((_, idx) => idx !== i))}
                    className="rounded p-1 text-[#64748B] hover:text-rose-400 disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {template === 'route_map' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Harita / Rota Başlığı
                </label>
                <input
                  type="text"
                  value={mapTitle}
                  onChange={(e) => setMapTitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Bölge Etiketi
                </label>
                <input
                  type="text"
                  value={mapRegion}
                  onChange={(e) => setMapRegion(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#94A3B8]">
                  Rota Durakları (X / Y: 0–100 harita koordinatı)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setMapStops((prev) => [
                      ...prev,
                      {
                        name: `Durak ${prev.length + 1}`,
                        year: '',
                        x: Math.min(90, 20 + prev.length * 20),
                        y: 50,
                      },
                    ])
                  }
                  className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-violet-400/50"
                >
                  <Plus className="h-3 w-3 text-violet-400" />
                  <span>Durak Ekle</span>
                </button>
              </div>
              {mapStops.map((st, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={st.name}
                    onChange={(e) =>
                      setMapStops((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, name: e.target.value } : row))
                      )
                    }
                    placeholder="Şehir / Yer"
                    className="min-w-[130px] flex-1 rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={st.year || ''}
                    onChange={(e) =>
                      setMapStops((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, year: e.target.value } : row))
                      )
                    }
                    placeholder="Yıl"
                    className="w-24 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                  />
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#94A3B8]">
                    <span>X</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={st.x}
                      onChange={(e) =>
                        setMapStops((prev) =>
                          prev.map((row, idx) =>
                            idx === i ? { ...row, x: Number(e.target.value) } : row
                          )
                        )
                      }
                      className="w-14 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-1 text-center text-xs text-[#F1F5F9]"
                    />
                  </label>
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#94A3B8]">
                    <span>Y</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={st.y}
                      onChange={(e) =>
                        setMapStops((prev) =>
                          prev.map((row, idx) =>
                            idx === i ? { ...row, y: Number(e.target.value) } : row
                          )
                        )
                      }
                      className="w-14 rounded border border-white/[0.1] bg-[#131924] px-1.5 py-1 text-center text-xs text-[#F1F5F9]"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={mapStops.length <= 2}
                    onClick={() => setMapStops((prev) => prev.filter((_, idx) => idx !== i))}
                    className="rounded p-1 text-[#64748B] hover:text-rose-400 disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {template === 'custom_html' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#CBD5E1]">
                <Code2 className="h-3.5 w-3.5 text-violet-400" />
                <span>Tek-Dosya Özel HTML Kodu (window.setTime(t, duration) destekli)</span>
              </label>
              {savedCustomHtmlPath && (
                <span className="font-mono text-[10px] text-emerald-300">
                  Kayıtlı: {savedCustomHtmlPath}
                </span>
              )}
            </div>
            <textarea
              rows={7}
              value={customHtmlCode}
              onChange={(e) => setCustomHtmlCode(e.target.value)}
              placeholder="<!DOCTYPE html>... Gemini 4 Neon'dan kopyaladığınız 1920x1080 tek-dosya HTML animasyon kodunu buraya yapıştırın..."
              className="w-full rounded border border-white/[0.1] bg-[#131924] p-2.5 font-mono text-[11px] leading-relaxed text-[#E2E8F0] placeholder-[#475569] focus:border-violet-400/60 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Feedback */}
      {localError && (
        <div className="mt-2.5 flex items-start gap-2 rounded border border-rose-500/30 bg-rose-950/25 px-3 py-1.5 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{localError}</span>
        </div>
      )}
      {localSuccess && (
        <div className="mt-2.5 flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-xs text-emerald-200">
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>{localSuccess}</span>
        </div>
      )}

      {/* Action Footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-[#64748B]">
          Render süresi: ~{Math.round(scene.renderDurationSec * 30)} kare (
          {scene.renderDurationSec.toFixed(1)} sn · dissolve dahil)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveOnly()}
            className="rounded-md border border-white/[0.12] bg-[#131924] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.24] hover:text-[#F1F5F9] disabled:opacity-50"
          >
            Veriyi Kaydet
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRenderClick()}
            className="flex items-center gap-1.5 rounded-md bg-violet-500 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:opacity-55"
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{isSavingHtml ? 'HTML Kaydediliyor...' : '1080p Render Ediliyor...'}</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Bu Animasyonu Render Et</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
