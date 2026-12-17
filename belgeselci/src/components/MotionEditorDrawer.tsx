import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logAction } from '../utils/clientLogger';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  AnnotatedPhotoCallout,
  CinemaActorConfig,
  CinemaActorType,
  CinematicSceneTheme,
  EditorSettings,
  LivingPhotoBadgePosition,
  LivingPhotoLightingTone,
  ParallaxAtmosphere,
  SceneMotionSpec,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  fetchCustomMotionHtml,
  generateCustomMotionHtmlWithAi,
  groundAnnotatedPhotoCalloutsApi,
  updateCustomMotionHtml,
  uploadSceneMediaFile,
} from '../services/editorApi';
import {
  applyCustomHtmlTextEdits,
  extractEditableTextsFromCustomHtml,
} from '../utils/customHtmlTextEditor';
import { buildProjectMediaUrl } from '../utils/sceneMediaMeta';
import { StockMediaPickerDrawer } from './StockMediaPickerDrawer';
import {
  MOTION_ATMOSPHERE_OPTIONS,
  MotionAtmosphereChoice,
  normalizeMotionAtmosphereChoice,
} from './SceneVisualFxPopover';

type MotionTemplateChoice =
  | 'living_photo'
  | 'annotated_photo'
  | 'parallax_stage'
  | 'split_compare'
  | 'highlighter_doc'
  | 'cinematic_scene'
  | 'data_chart'
  | 'timeline_bar'
  | 'route_map'
  | 'empire_map'
  | 'custom_html';

const CINEMA_ACTOR_PRESETS: ReadonlyArray<{
  type: CinemaActorType;
  label: string;
  shortLabel: string;
  defaults: CinemaActorConfig;
}> = [
  {
    type: 'bird_flock',
    label: 'Kuş / Akbaba Sürüsü',
    shortLabel: '🦅 Kuş Sürüsü',
    defaults: { type: 'bird_flock', count: 6, y: 0.22, direction: 1, scale: 0.9, speed: 0.95, soaring: true, color: '#14110F' },
  },
  {
    type: 'walking_caravan',
    label: 'Yürüyen İnsan / Kervan',
    shortLabel: '🚶 Kervan',
    defaults: { type: 'walking_caravan', count: 6, y: 0.84, direction: 1, scale: 0.92, speed: 0.95, color: '#130F0C' },
  },
  {
    type: 'sailing_ship',
    label: 'Dalgada Yüzen Gemi',
    shortLabel: '⛵ Gemi',
    defaults: { type: 'sailing_ship', style: 'ancient_galley', y: 0.74, direction: 1, scale: 0.95, speed: 0.9, color: '#161922' },
  },
  {
    type: 'aircraft_route',
    label: 'Uçak & Rota İzi',
    shortLabel: '✈️ Uçak Rotası',
    defaults: { type: 'aircraft_route', style: 'propeller', y: 0.32, direction: 1, scale: 1.0, speed: 1.0, color: '#1A202C' },
  },
  {
    type: 'running_animals',
    label: 'Koşan Hayvan Sürüsü',
    shortLabel: '🦌 Hayvan Sürüsü',
    defaults: { type: 'running_animals', species: 'gazelle', count: 5, y: 0.80, direction: 1, scale: 0.95, speed: 1.0, color: '#1A1410' },
  },
  {
    type: 'torch_fire',
    label: 'Meşale Ateşi & Közler',
    shortLabel: '🔥 Ateş & Köz',
    defaults: { type: 'torch_fire', style: 'torch', x: 0.85, y: 0.82, scale: 0.95, wind: -0.35, emberCount: 40, intensity: 1.0 },
  },
  {
    type: 'monument_rise',
    label: 'Yükselen Antik Yapı',
    shortLabel: '🏛️ Antik Yapı',
    defaults: { type: 'monument_rise', style: 'pillars', x: 0.5, y: 0.88, scale: 0.95, duration: 3.6, color: '#1B1612' },
  },
  {
    type: 'atmosphere',
    label: 'Atmosfer Katmanı',
    shortLabel: '✨ Atmosfer',
    defaults: { type: 'atmosphere', mode: 'god_rays', intensity: 0.82, speed: 1.0 },
  },
];

const CINEMA_ACTOR_LABEL_MAP: Record<CinemaActorType, string> = {
  bird_flock: '🦅 Kuş Sürüsü',
  walking_caravan: '🚶 Kervan',
  sailing_ship: '⛵ Gemi',
  aircraft_route: '✈️ Uçak Rotası',
  running_animals: '🦌 Hayvan Sürüsü',
  torch_fire: '🔥 Ateş & Köz',
  monument_rise: '🏛️ Antik Yapı',
  atmosphere: '✨ Atmosfer',
};

const VALID_CINEMA_ACTOR_TYPES = new Set<CinemaActorType>([
  'bird_flock',
  'walking_caravan',
  'sailing_ship',
  'aircraft_route',
  'running_animals',
  'torch_fire',
  'monument_rise',
  'atmosphere',
]);

function normalizeLivingPhotoActors(raw: unknown): CinemaActorConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: CinemaActorConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawType = String(obj.type || '').trim().toLowerCase() as CinemaActorType;
    if (!VALID_CINEMA_ACTOR_TYPES.has(rawType)) continue;
    const preset = CINEMA_ACTOR_PRESETS.find((p) => p.type === rawType);
    const merged: CinemaActorConfig = {
      ...(preset ? preset.defaults : { type: rawType }),
      ...obj,
      type: rawType,
    };
    out.push(merged);
  }
  return out.slice(0, 6);
}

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

const PARALLAX_ATMOSPHERE_OPTIONS: ReadonlyArray<{
  value: ParallaxAtmosphere;
  label: string;
  desc: string;
}> = [
  { value: 'dust_rays', label: 'Güneş Huzmesi + Altın Toz (dust_rays)', desc: 'Sıcak hacimsel ışık ışınları ve süzülen toz' },
  { value: 'embers', label: 'Yükselen Ateş Közleri (embers)', desc: 'Sıcak ocak parıltısı ve yükselen kıvılcımlar' },
  { value: 'mist', label: 'Antik Sis & Pus (mist)', desc: 'Katmanlı serin sis tabakaları' },
  { value: 'stars', label: 'Gece Yıldızları (stars)', desc: 'Yıldızlı gökyüzü ve gök taşı parıltısı' },
];

const TEMPLATE_OPTIONS: ReadonlyArray<{
  value: MotionTemplateChoice;
  label: string;
  desc: string;
  badge?: string;
}> = [
  {
    value: 'living_photo',
    label: 'Canlanan Fotoğraf',
    desc: '2K görsel + 2.5D derinlik + kuş, kervan, gemi, uçak, hayvan, ateş ve atmosfer aktörleri',
    badge: 'v3.5',
  },
  {
    value: 'annotated_photo',
    label: 'İşaretçili Fotoğraf',
    desc: 'Vox/BBC stili 2.5D Ken Burns + odak halkaları ve buzlu cam açıklama kartları',
    badge: 'v3',
  },
  {
    value: 'parallax_stage',
    label: '2.5D Paralaks Sahne',
    desc: 'CSS 3D derinlik + deterministik atmosfer (ışık huzmesi/köz/sis/yıldız)',
    badge: 'v3',
  },
  {
    value: 'split_compare',
    label: 'Önce / Sonra Karşılaştırma',
    desc: 'İki dönem veya kavramı sıcak/soğuk görsel kontrastla karşılaştırır',
    badge: 'v3',
  },
  {
    value: 'highlighter_doc',
    label: 'Belge / Fosforlu Kalem',
    desc: 'Kelime kelime kinetik akış ve çok satırlı fosforlu vurgulama',
  },
  {
    value: 'cinematic_scene',
    label: 'Atmosferik Sahne',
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
    value: 'empire_map',
    label: '🗺️ Büyük Çizimli Tarihsel Harita',
    desc: 'Tam ekran (~%94) kabartma harita: yavaş çizilen sınırlar, bölgeler ve rotalar',
    badge: 'v5.2.5',
  },
  {
    value: 'custom_html',
    label: 'AI Özel İnteraktif (HTML)',
    desc: 'window.setTime(t, duration) uyumlu sıfırdan interaktif HTML/SVG/Canvas',
    badge: 'AI',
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
  studioFlow: StudioFlowSettings;
  settings: EditorSettings;
  isRendering: boolean;
  onEnsureProjectSlug: () => Promise<string>;
  onSaveSpec: (nextSpec: SceneMotionSpec) => void;
  /** v4.9.6: Atomik arka plan (backdrop) otomatik kayıt + anında bayat işaretleme (0 ekstra buton) */
  onBackdropAutoSave?: (nextSpec: SceneMotionSpec, changedPath: string) => void | Promise<void>;
  onRenderScene: (nextSpec: SceneMotionSpec) => Promise<void>;
  /** v5.0.9: Canlı 16:9 animasyon & aktör önizleme pop-up açıcısı */
  onOpenAnimationPreview?: (focusActorLabel?: string) => void;
  onClose: () => void;
}

function getInitialTemplate(spec?: SceneMotionSpec): MotionTemplateChoice {
  if (spec?.customHtmlPath || spec?.inlineHtml || spec?.template === 'custom_html') {
    return 'custom_html';
  }
  const t = spec?.template;
  if (
    t === 'living_photo' ||
    t === 'annotated_photo' ||
    t === 'parallax_stage' ||
    t === 'split_compare' ||
    t === 'data_chart' ||
    t === 'timeline_bar' ||
    t === 'route_map' ||
    t === 'empire_map' ||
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

function normalizeParallaxAtmosphere(raw: unknown): ParallaxAtmosphere {
  const s = String(raw || '').trim();
  if (s === 'dust_rays' || s === 'embers' || s === 'mist' || s === 'stars') {
    return s;
  }
  return 'dust_rays';
}

export const MotionEditorDrawer: React.FC<MotionEditorDrawerProps> = ({
  scene,
  projectSlug,
  studioFlow,
  settings,
  isRendering,
  onEnsureProjectSlug,
  onSaveSpec,
  onBackdropAutoSave,
  onRenderScene,
  onOpenAnimationPreview,
  onClose,
}) => {
  const rawData = (scene.motionSpec?.data || {}) as Record<string, unknown>;
  const [template, setTemplate] = useState<MotionTemplateChoice>(() =>
    getInitialTemplate(scene.motionSpec)
  );

  // Shared v3 backdrop image & AI Studio backdrop queue controls
  const [imagePath, setImagePath] = useState<string>(() => {
    const p =
      (typeof rawData.imagePath === 'string' && rawData.imagePath.trim()) ||
      (typeof rawData.backgroundImage === 'string' && rawData.backgroundImage.trim()) ||
      '';
    return p;
  });
  const [leftImagePath, setLeftImagePath] = useState<string>(() =>
    typeof rawData.leftImagePath === 'string' ? rawData.leftImagePath.trim() : ''
  );
  const [rightImagePath, setRightImagePath] = useState<string>(() =>
    typeof rawData.rightImagePath === 'string' ? rawData.rightImagePath.trim() : ''
  );
  const [needsAiBackdrop, setNeedsAiBackdrop] = useState<boolean>(
    rawData.needsAiBackdrop === true
  );
  const [backdropPickerTarget, setBackdropPickerTarget] = useState<
    'main' | 'left' | 'right' | null
  >(null);
  // v5.0.9: Universal motionSpec.data.atmosphere control across custom_html / split_compare / living_photo / all templates
  const [motionAtmosphere, setMotionAtmosphere] = useState<MotionAtmosphereChoice>(() =>
    normalizeMotionAtmosphereChoice(rawData.atmosphere)
  );

  // New v3.5: 0) living_photo fields (Canlanan Fotoğraf + CinemaActors)
  const [lpEra, setLpEra] = useState<string>(
    typeof rawData.era === 'string' ? rawData.era : scene.era || ''
  );
  const [lpTitle, setLpTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [lpSubtitle, setLpSubtitle] = useState<string>(
    typeof rawData.subtitle === 'string'
      ? rawData.subtitle
      : typeof rawData.caption === 'string'
        ? rawData.caption
        : ''
  );
  const [lpBadgePosition, setLpBadgePosition] = useState<LivingPhotoBadgePosition>(() => {
    const pos = String(rawData.badgePosition || '').trim();
    if (pos === 'top_right' || pos === 'bottom_left' || pos === 'bottom_right' || pos === 'hidden') {
      return pos;
    }
    return 'top_left';
  });
  const [lpLightingTone, setLpLightingTone] = useState<LivingPhotoLightingTone>(() => {
    const tone = String(rawData.lightingTone || '').trim();
    if (tone === 'warm' || tone === 'cool' || tone === 'neutral') return tone;
    return 'golden';
  });
  const [lpWaterShimmer, setLpWaterShimmer] = useState<boolean>(rawData.waterShimmer === true);
  const [lpActors, setLpActors] = useState<CinemaActorConfig[]>(() => {
    const parsed = normalizeLivingPhotoActors(rawData.actors);
    if (parsed.length > 0) return parsed;
    return [
      { ...CINEMA_ACTOR_PRESETS[7].defaults }, // atmosphere god_rays
      { ...CINEMA_ACTOR_PRESETS[0].defaults }, // bird_flock
    ];
  });
  const [selectedActorIdx, setSelectedActorIdx] = useState<number>(0);

  // New v3: 1) annotated_photo fields
  const [apBadge, setApBadge] = useState<string>(
    typeof rawData.badge === 'string' && rawData.badge
      ? rawData.badge
      : scene.era || 'TARİHSEL İNCELEME'
  );
  const [apTitle, setApTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [apGuideEnabled, setApGuideEnabled] = useState<boolean>(rawData.guideEnabled === true);
  const [apVisionGrounded, setApVisionGrounded] = useState<boolean>(
    rawData.visionGrounded === true
  );
  const [isGroundingCallouts, setIsGroundingCallouts] = useState<boolean>(false);
  const [apCallouts, setApCallouts] = useState<AnnotatedPhotoCallout[]>(() => {
    const arr = Array.isArray(rawData.callouts)
      ? (rawData.callouts as Array<{ x?: unknown; y?: unknown; label?: unknown; detail?: unknown }>)
          .map((c, idx) => ({
            x: Number.isFinite(Number(c?.x)) ? Number(c.x) : 30 + idx * 22,
            y: Number.isFinite(Number(c?.y)) ? Number(c.y) : 44 + (idx % 2) * 18,
            label: String(c?.label || '').trim(),
            detail: String(c?.detail || '').trim(),
          }))
          .filter((c) => c.label)
      : [];
    return arr.length > 0
      ? arr
      : [
          {
            x: 32,
            y: 44,
            label: scene.cleanTitle,
            detail: (scene.matchedExcerpt || '').slice(0, 110),
          },
          {
            x: 68,
            y: 40,
            label: scene.era || 'Mimari Detay',
            detail: 'Dönemin özgün yapısal ve tarihsel unsuru.',
          },
        ];
  });

  // New v3: 2) parallax_stage fields
  const [psAtmosphere, setPsAtmosphere] = useState<ParallaxAtmosphere>(() =>
    normalizeParallaxAtmosphere(rawData.atmosphere)
  );
  const [psEra, setPsEra] = useState<string>(
    typeof rawData.era === 'string'
      ? rawData.era
      : typeof rawData.year === 'string'
        ? rawData.year
        : scene.era || ''
  );
  const [psTitle, setPsTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [psSubtitle, setPsSubtitle] = useState<string>(
    typeof rawData.subtitle === 'string'
      ? rawData.subtitle
      : typeof rawData.caption === 'string'
        ? rawData.caption
        : scene.matchedExcerpt || ''
  );
  const [psLayout, setPsLayout] = useState<'bottom' | 'left'>(
    rawData.layout === 'left' ? 'left' : 'bottom'
  );

  // New v3: 3) split_compare fields
  const [scEra, setScEra] = useState<string>(
    typeof rawData.era === 'string' ? rawData.era : scene.era || 'KARŞILAŞTIRMALI ANALİZ'
  );
  const [scTitle, setScTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [scLeftTitle, setScLeftTitle] = useState<string>(
    typeof rawData.leftTitle === 'string' && rawData.leftTitle ? rawData.leftTitle : 'Önceki Dönem'
  );
  const [scLeftSubtitle, setScLeftSubtitle] = useState<string>(
    typeof rawData.leftSubtitle === 'string' ? rawData.leftSubtitle : ''
  );
  const [scLeftPointsText, setScLeftPointsText] = useState<string>(() => {
    const arr = Array.isArray(rawData.leftPoints)
      ? rawData.leftPoints.map((p) => String(p || '').trim()).filter(Boolean)
      : [];
    return arr.length > 0 ? arr.join('\n') : 'Geleneksel dönem düzeni\nYerel kaynaklara dayalı yapı';
  });
  const [scRightTitle, setScRightTitle] = useState<string>(
    typeof rawData.rightTitle === 'string' && rawData.rightTitle ? rawData.rightTitle : 'Yeni Dönem'
  );
  const [scRightSubtitle, setScRightSubtitle] = useState<string>(
    typeof rawData.rightSubtitle === 'string' ? rawData.rightSubtitle : ''
  );
  const [scRightPointsText, setScRightPointsText] = useState<string>(() => {
    const arr = Array.isArray(rawData.rightPoints)
      ? rawData.rightPoints.map((p) => String(p || '').trim()).filter(Boolean)
      : [];
    return arr.length > 0 ? arr.join('\n') : 'Dönüştürücü mimari ve sosyal yapı\nKalıcı ortak bellek';
  });
  const [scVerdict, setScVerdict] = useState<string>(
    typeof rawData.verdict === 'string' ? rawData.verdict : ''
  );

  // Classic 1. highlighter_doc fields
  const [sourceLabel, setSourceLabel] = useState<string>(
    typeof rawData.sourceLabel === 'string' && rawData.sourceLabel
      ? rawData.sourceLabel
      : scene.era || scene.cleanTitle
  );
  const [paperStyle, setPaperStyle] = useState<'parchment_dark' | 'archive_light'>(
    rawData.paperStyle === 'parchment_dark' ? 'parchment_dark' : 'archive_light'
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

  // Classic 2. data_chart fields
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

  // Classic 3. timeline_bar fields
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

  // Classic 4. route_map fields
  const [mapTitle, setMapTitle] = useState<string>(
    typeof rawData.title === 'string' && rawData.title ? rawData.title : scene.cleanTitle
  );
  const [mapRegion, setMapRegion] = useState<string>(
    typeof rawData.region === 'string' && rawData.region
      ? rawData.region
      : scene.era || 'Tarihsel Coğrafya'
  );
  const [empirePreset, setEmpirePreset] = useState<string>(
    typeof rawData.preset === 'string' && rawData.preset
      ? rawData.preset
      : 'eastern_mediterranean'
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

  // Classic 5. cinematic_scene fields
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

  // 6. custom_html fields + Zero-AI Easy Text Editor state
  const [customHtmlCode, setCustomHtmlCode] = useState<string>(
    scene.motionSpec?.inlineHtml || ''
  );
  const [savedCustomHtmlPath, setSavedCustomHtmlPath] = useState<string>(
    scene.motionSpec?.customHtmlPath || ''
  );
  const [isLoadingCustomHtml, setIsLoadingCustomHtml] = useState<boolean>(false);
  const [customHtmlNotFound, setCustomHtmlNotFound] = useState<boolean>(false);
  const [hasLoadedCustomHtmlForKey, setHasLoadedCustomHtmlForKey] = useState<string>('');
  const [customTextDrafts, setCustomTextDrafts] = useState<Record<string, string>>({});
  const [showRawCustomHtml, setShowRawCustomHtml] = useState<boolean>(false);

  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const [isSavingHtml, setIsSavingHtml] = useState(false);
  const [isGeneratingAiHtml, setIsGeneratingAiHtml] = useState(false);

  const extractedCustomTexts = useMemo(
    () => extractEditableTextsFromCustomHtml(customHtmlCode),
    [customHtmlCode]
  );

  // Sync easy-editor text inputs whenever the underlying HTML changes
  useEffect(() => {
    const nextDrafts: Record<string, string> = {};
    for (const item of extractedCustomTexts) {
      nextDrafts[item.id] = item.originalText;
    }
    setCustomTextDrafts(nextDrafts);
  }, [extractedCustomTexts]);

  const modifiedCustomTextCount = useMemo(() => {
    let count = 0;
    for (const item of extractedCustomTexts) {
      const draft = customTextDrafts[item.id];
      if (draft !== undefined && draft !== item.originalText) {
        count += 1;
      }
    }
    return count;
  }, [extractedCustomTexts, customTextDrafts]);

  // Auto-load custom_html content from backend when opening a custom_html motion editor
  // v4.0-D: the load key lives in a ref (NOT state/deps). Previously setting state-based key re-ran the
  // effect, whose cleanup flagged `cancelled` before fetch resolved -> isLoading stayed true forever.
  const customHtmlLoadKeyRef = useRef<string>('');
  useEffect(() => {
    if (template !== 'custom_html') return;
    if (!projectSlug) return;
    const loadKey = `${projectSlug}:${scene.id}`;
    if (customHtmlLoadKeyRef.current === loadKey) return;
    customHtmlLoadKeyRef.current = loadKey;
    setHasLoadedCustomHtmlForKey(loadKey);
    if (customHtmlCode.trim().length > 0 && !savedCustomHtmlPath) return;

    let alive = true;
    setIsLoadingCustomHtml(true);
    setCustomHtmlNotFound(false);

    const timeoutId = window.setTimeout(() => {
      if (!alive) return;
      alive = false;
      setIsLoadingCustomHtml(false);
      setCustomHtmlNotFound(true);
    }, 12000);

    fetchCustomMotionHtml(projectSlug, scene.id, savedCustomHtmlPath || undefined)
      .then((res) => {
        if (!alive) return;
        if (res.found === false || !res.html) {
          setCustomHtmlNotFound(true);
          return;
        }
        setCustomHtmlCode(res.html);
        if (res.relativePath) {
          setSavedCustomHtmlPath(res.relativePath);
        }
      })
      .catch(() => {
        if (alive) setCustomHtmlNotFound(true);
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (alive) setIsLoadingCustomHtml(false);
        alive = false;
      });
    // Intentionally no cleanup that cancels: loading flag must always be released.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, projectSlug, scene.id]);

  const [backdropDragTarget, setBackdropDragTarget] = useState<'main' | 'left' | 'right' | null>(null);
  const [isUploadingBackdropDrop, setIsUploadingBackdropDrop] = useState(false);

  const attachSharedBackdropFields = (
    base: Record<string, unknown>,
    backdropOverride?: {
      imagePath?: string;
      leftImagePath?: string;
      rightImagePath?: string;
      needsAiBackdrop?: boolean;
    }
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...base };
    const effImage = (backdropOverride?.imagePath ?? imagePath).trim();
    const effLeft = (backdropOverride?.leftImagePath ?? leftImagePath).trim();
    const effRight = (backdropOverride?.rightImagePath ?? rightImagePath).trim();
    const effNeedsAi = backdropOverride?.needsAiBackdrop ?? needsAiBackdrop;
    if (template === 'split_compare') {
      if (effLeft) out.leftImagePath = effLeft;
      if (effRight) out.rightImagePath = effRight;
      if (effImage) out.imagePath = effImage;
    } else if (effImage) {
      out.imagePath = effImage;
    }
    if (effNeedsAi) {
      out.needsAiBackdrop = true;
    }
    if (typeof rawData.visualPrompt === 'string' && rawData.visualPrompt.trim()) {
      out.visualPrompt = rawData.visualPrompt.trim();
    }
    if (template !== 'parallax_stage') {
      if (motionAtmosphere !== 'auto') {
        out.atmosphere = motionAtmosphere;
      } else {
        delete out.atmosphere;
      }
    }
    return out;
  };

  const triggerBackdropAutoSave = (
    backdropOverride: {
      imagePath?: string;
      leftImagePath?: string;
      rightImagePath?: string;
      needsAiBackdrop?: boolean;
    },
    changedPath: string
  ) => {
    const baseSpec = buildMotionSpec();
    const nextData: Record<string, unknown> = {
      ...(baseSpec.data || {}),
    };
    const effImage = (backdropOverride.imagePath ?? imagePath).trim();
    const effLeft = (backdropOverride.leftImagePath ?? leftImagePath).trim();
    const effRight = (backdropOverride.rightImagePath ?? rightImagePath).trim();
    const effNeedsAi = backdropOverride.needsAiBackdrop ?? needsAiBackdrop;

    if (template === 'split_compare') {
      nextData.leftImagePath = effLeft;
      nextData.rightImagePath = effRight;
      if (effImage) nextData.imagePath = effImage;
      else delete nextData.imagePath;
    } else {
      nextData.imagePath = effImage;
      delete nextData.backgroundImage;
    }
    nextData.needsAiBackdrop = effNeedsAi;

    const nextSpec: SceneMotionSpec = {
      ...baseSpec,
      data: nextData,
    };
    if (onBackdropAutoSave) {
      void onBackdropAutoSave(nextSpec, changedPath);
    } else {
      onSaveSpec(nextSpec);
    }
  };

  const handleBackdropDropFile = async (
    e: React.DragEvent,
    target: 'main' | 'left' | 'right'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setBackdropDragTarget(null);
    const file = e.dataTransfer?.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    setIsUploadingBackdropDrop(true);
    try {
      const slug = projectSlug?.trim() || (await onEnsureProjectSlug());
      if (!slug) return;
      const uploaded = await uploadSceneMediaFile({
        projectSlug: slug,
        file,
        mediaKind: 'image',
        sceneOrderNumber: scene.orderNumber,
        suffix: target === 'main' ? 'backdrop' : `backdrop_${target}`,
      });
      const rel = uploaded.relativePath;
      if (target === 'left') {
        setLeftImagePath(rel);
        setNeedsAiBackdrop(false);
        triggerBackdropAutoSave({ leftImagePath: rel, needsAiBackdrop: false }, rel);
      } else if (target === 'right') {
        setRightImagePath(rel);
        setNeedsAiBackdrop(false);
        triggerBackdropAutoSave({ rightImagePath: rel, needsAiBackdrop: false }, rel);
      } else {
        setImagePath(rel);
        setApVisionGrounded(false);
        setNeedsAiBackdrop(false);
        triggerBackdropAutoSave({ imagePath: rel, needsAiBackdrop: false }, rel);
      }
      setLocalSuccess(`Arka plan yüklendi ve otomatik kaydedildi: ${rel}`);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Sürükle-bırak arka plan yüklenemedi.'
      );
    } finally {
      setIsUploadingBackdropDrop(false);
    }
  };

  const buildMotionSpec = (customPathOverride?: string): SceneMotionSpec => {
    const existingRendered = scene.motionSpec?.renderedPath;

    if (template === 'custom_html') {
      return {
        template: 'custom_html',
        customHtmlPath: customPathOverride ?? savedCustomHtmlPath,
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          title: scene.cleanTitle,
          era: scene.era || '',
          subtitle: scene.matchedExcerpt || '',
        }),
      };
    }

    if (template === 'living_photo') {
      return {
        template: 'living_photo',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          era: lpEra.trim(),
          title: lpTitle.trim(),
          subtitle: lpSubtitle.trim(),
          badgePosition: lpBadgePosition,
          lightingTone: lpLightingTone,
          ...(lpWaterShimmer ? { waterShimmer: true } : {}),
          actors: lpActors.map((a) => ({ ...a })),
        }),
      };
    }

    if (template === 'annotated_photo') {
      return {
        template: 'annotated_photo',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          badge: apBadge.trim() || scene.era || 'TARİHSEL İNCELEME',
          title: apTitle.trim() || scene.cleanTitle,
          guideEnabled: apGuideEnabled,
          ...(apVisionGrounded ? { visionGrounded: true } : {}),
          callouts: apCallouts
            .map((c) => ({
              x: Math.max(12, Math.min(88, Number(c.x) || 50)),
              y: Math.max(15, Math.min(82, Number(c.y) || 48)),
              label: c.label.trim(),
              ...(c.detail?.trim() ? { detail: c.detail.trim() } : {}),
            }))
            .filter((c) => c.label.length > 0)
            .slice(0, 3),
        }),
      };
    }

    if (template === 'parallax_stage') {
      return {
        template: 'parallax_stage',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          atmosphere: psAtmosphere,
          era: psEra.trim(),
          title: psTitle.trim() || scene.cleanTitle,
          subtitle: psSubtitle.trim(),
          layout: psLayout,
        }),
      };
    }

    if (template === 'split_compare') {
      const leftPoints = scLeftPointsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      const rightPoints = scRightPointsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      return {
        template: 'split_compare',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          era: scEra.trim(),
          title: scTitle.trim() || scene.cleanTitle,
          leftTitle: scLeftTitle.trim() || 'Önce',
          leftSubtitle: scLeftSubtitle.trim(),
          leftPoints,
          rightTitle: scRightTitle.trim() || 'Sonra',
          rightSubtitle: scRightSubtitle.trim(),
          rightPoints,
          verdict: scVerdict.trim(),
        }),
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
        data: attachSharedBackdropFields({
          theme: cinematicTheme,
          eraLabel: cinematicEraLabel.trim(),
          headline: cinematicHeadline.trim() || scene.cleanTitle,
          subtext: cinematicSubtext.trim(),
          keywords,
        }),
      };
    }

    if (template === 'data_chart') {
      return {
        template: 'data_chart',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          title: chartTitle.trim() || scene.cleanTitle,
          subtitle: chartSubtitle.trim(),
          chartType,
          unit: chartUnit.trim(),
          items: chartItems
            .map((it) => ({ label: it.label.trim(), value: Number(it.value) || 0 }))
            .filter((it) => it.label.length > 0),
        }),
      };
    }

    if (template === 'timeline_bar') {
      return {
        template: 'timeline_bar',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          title: timelineTitle.trim() || scene.cleanTitle,
          events: timelineEvents
            .map((ev) => ({
              year: ev.year.trim(),
              label: ev.label.trim(),
              ...(ev.highlight ? { highlight: true } : {}),
            }))
            .filter((ev) => ev.year.length > 0 || ev.label.length > 0),
        }),
      };
    }

    if (template === 'route_map' || template === 'empire_map') {
      const cleanedStops = mapStops
        .map((st) => ({
          name: st.name.trim(),
          ...(st.year?.trim() ? { year: st.year.trim() } : {}),
          x: Math.max(0, Math.min(100, Number(st.x) || 50)),
          y: Math.max(0, Math.min(100, Number(st.y) || 50)),
        }))
        .filter((st) => st.name.length > 0);
      if (template === 'empire_map') {
        const preservedRegions = Array.isArray(rawData.regions) ? rawData.regions : undefined;
        const preservedBorders = Array.isArray(rawData.borders) ? rawData.borders : undefined;
        const preservedRoutes = Array.isArray(rawData.routes) ? rawData.routes : undefined;
        const preservedSeaLabels = Array.isArray(rawData.seaLabels) ? rawData.seaLabels : undefined;
        return {
          template: 'empire_map',
          ...(existingRendered ? { renderedPath: existingRendered } : {}),
          data: attachSharedBackdropFields({
            title: mapTitle.trim() || scene.cleanTitle,
            era: mapRegion.trim() || scene.era || 'ANTİK DOĞU AKDENİZ',
            region: mapRegion.trim() || 'Doğu Akdeniz',
            preset: empirePreset || 'eastern_mediterranean',
            ...(preservedRegions ? { regions: preservedRegions } : {}),
            ...(preservedBorders ? { borders: preservedBorders } : {}),
            ...(preservedRoutes ? { routes: preservedRoutes } : {}),
            ...(preservedSeaLabels ? { seaLabels: preservedSeaLabels } : {}),
            markers: cleanedStops.map((st) => ({
              name: st.name,
              ...(st.year ? { subtitle: st.year } : {}),
              x: st.x,
              y: st.y,
            })),
            stops: cleanedStops,
          }),
        };
      }
      return {
        template: 'route_map',
        ...(existingRendered ? { renderedPath: existingRendered } : {}),
        data: attachSharedBackdropFields({
          title: mapTitle.trim() || scene.cleanTitle,
          region: mapRegion.trim() || 'Tarihsel Coğrafya',
          stops: cleanedStops,
        }),
      };
    }

    const highlights = highlightsText
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      template: 'highlighter_doc',
      ...(existingRendered ? { renderedPath: existingRendered } : {}),
      data: attachSharedBackdropFields({
        sourceLabel: sourceLabel.trim() || scene.era || scene.cleanTitle,
        excerpt: excerpt.trim() || scene.cleanTitle,
        highlights,
        paperStyle,
      }),
    };
  };

  const getEffectiveCustomHtml = (): string => {
    if (template !== 'custom_html' || !customHtmlCode) return customHtmlCode;
    if (modifiedCustomTextCount === 0) return customHtmlCode;
    return applyCustomHtmlTextEdits(customHtmlCode, extractedCustomTexts, customTextDrafts);
  };

  const ensureCustomHtmlSavedIfNeeded = async (): Promise<string | undefined> => {
    if (template !== 'custom_html') return undefined;
    const effectiveHtml = getEffectiveCustomHtml();
    if (effectiveHtml.trim().length > 0) {
      setIsSavingHtml(true);
      try {
        const slug = projectSlug || (await onEnsureProjectSlug());
        const saved = await updateCustomMotionHtml(slug, scene.id, {
          html: effectiveHtml,
          orderNumber: scene.orderNumber,
          customHtmlPath: savedCustomHtmlPath || undefined,
        });
        if (effectiveHtml !== customHtmlCode) {
          setCustomHtmlCode(effectiveHtml);
        }
        setSavedCustomHtmlPath(saved.relativePath);
        setHasLoadedCustomHtmlForKey(`${slug}:${scene.id}:${saved.relativePath}`);
        return saved.relativePath;
      } finally {
        setIsSavingHtml(false);
      }
    }
    if (!savedCustomHtmlPath) {
      throw new Error('Lütfen önce özel HTML kodunu yapıştırın veya "AI ile Özel Animasyon Kodu Üret" butonunu kullanın.');
    }
    return savedCustomHtmlPath;
  };

  const handleGenerateAiCustomHtml = async () => {
    if (isGeneratingAiHtml || isRendering || isSavingHtml) return;
    setLocalError(null);
    setLocalSuccess(null);
    setIsGeneratingAiHtml(true);
    logAction('Animasyon', 'AI ile özel HTML animasyon kodu üretimi başlatıldı', {
      projectSlug: projectSlug || undefined,
      sceneNumber: scene.orderNumber,
      sceneId: scene.id,
    });
    try {
      const slug = projectSlug || (await onEnsureProjectSlug());
      const res = await generateCustomMotionHtmlWithAi(settings, {
        projectSlug: slug,
        sceneId: scene.id,
        orderNumber: scene.orderNumber,
        title: scene.cleanTitle,
        era: scene.era,
        transcriptExcerpt: scene.matchedExcerpt || scene.transcriptSnippet || scene.cleanTitle,
        durationSec: scene.renderDurationSec || scene.durationSec,
        imagePath: imagePath.trim() || undefined,
        visualPrompt:
          (typeof rawData.visualPrompt === 'string' && rawData.visualPrompt.trim()) ||
          scene.imagePrompt,
      });

      setTemplate('custom_html');
      setCustomHtmlCode(res.html);
      const nextCustomPath = res.relativePath || savedCustomHtmlPath;
      if (nextCustomPath) {
        setSavedCustomHtmlPath(nextCustomPath);
      }
      setHasLoadedCustomHtmlForKey(`${slug}:${scene.id}:${nextCustomPath}`);

      const nextSpec: SceneMotionSpec = {
        template: 'custom_html',
        ...(nextCustomPath ? { customHtmlPath: nextCustomPath } : {}),
        ...(scene.motionSpec?.renderedPath ? { renderedPath: scene.motionSpec.renderedPath } : {}),
        data: {
          title: scene.cleanTitle,
          era: scene.era || '',
          subtitle: scene.matchedExcerpt || '',
          ...(imagePath.trim() ? { imagePath: imagePath.trim() } : {}),
          ...(needsAiBackdrop ? { needsAiBackdrop: true } : {}),
          ...(res.usesSceneImage ? { usesSceneImage: true } : {}),
        },
      };
      onSaveSpec(nextSpec);
      setLocalSuccess(
        `✨ Özel interaktif 1080p HTML kodu üretildi ve kaydedildi (${res.modelUsed}${res.usesSceneImage ? ' · {{SCENE_IMAGE}} destekli' : ''}).`
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'AI ile özel animasyon HTML kodu üretilemedi.'
      );
    } finally {
      setIsGeneratingAiHtml(false);
    }
  };

  const handleGroundCalloutsWithVision = async () => {
    setLocalError(null);
    setLocalSuccess(null);
    const trimmedImg = imagePath.trim();
    if (!trimmedImg) {
      setLocalError('Önce bu sahneye bir arka plan fotoğrafı atayın (Vision analiz edecek görseli bulamadı).');
      return;
    }
    setIsGroundingCallouts(true);
    try {
      const activeSlug = projectSlug || (await onEnsureProjectSlug());
      const res = await groundAnnotatedPhotoCalloutsApi(settings, {
        projectSlug: activeSlug,
        sceneId: scene.id,
        imagePath: trimmedImg,
        narration: scene.matchedExcerpt || scene.transcriptSnippet || '',
        title: apTitle.trim() || scene.cleanTitle,
        era: apBadge.trim() || scene.era || '',
        existingCallouts: apCallouts.map((c) => ({
          label: c.label,
          ...(c.detail ? { detail: c.detail } : {}),
        })),
      });
      const nextCallouts: AnnotatedPhotoCallout[] = res.callouts.map((c) => ({
        x: c.x,
        y: c.y,
        label: c.label,
        detail: c.detail || '',
      }));
      setApCallouts(nextCallouts);
      setApGuideEnabled(res.guideEnabled);
      setApVisionGrounded(true);

      const nextSpec: SceneMotionSpec = {
        template: 'annotated_photo',
        ...(scene.motionSpec?.renderedPath ? { renderedPath: scene.motionSpec.renderedPath } : {}),
        data: attachSharedBackdropFields({
          badge: apBadge.trim() || scene.era || 'TARİHSEL İNCELEME',
          title: apTitle.trim() || scene.cleanTitle,
          guideEnabled: res.guideEnabled,
          visionGrounded: true,
          callouts: nextCallouts.map((c) => ({
            x: c.x,
            y: c.y,
            label: c.label,
            ...(c.detail?.trim() ? { detail: c.detail.trim() } : {}),
          })),
        }),
      };
      onSaveSpec(nextSpec);
      logAction('Animasyon', 'Vision hedef noktaları tespit edildi', {
        sceneId: scene.id,
        count: nextCallouts.length,
        guideEnabled: res.guideEnabled,
        modelUsed: res.modelUsed,
      });
      setLocalSuccess(
        `🎯 Vision ${nextCallouts.length} hedef noktası tespit etti (${res.modelUsed || 'Vision'} · Rehber: ${res.guideEnabled ? 'Açık' : 'Kapalı'}). İsterseniz hemen yeniden render edebilirsiniz.`
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Vision ile hedef noktaları tespit edilemedi.'
      );
    } finally {
      setIsGroundingCallouts(false);
    }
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

  const busy =
    isRendering ||
    isSavingHtml ||
    isGeneratingAiHtml ||
    isLoadingCustomHtml ||
    isGroundingCallouts;
  const mainThumbUrl = buildProjectMediaUrl(projectSlug, imagePath);
  const leftThumbUrl = buildProjectMediaUrl(projectSlug, leftImagePath);
  const rightThumbUrl = buildProjectMediaUrl(projectSlug, rightImagePath);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mt-3 rounded-md border border-violet-400/35 bg-[#0F1520] p-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 text-violet-400" />
          <span className="text-xs font-semibold text-[#F1F5F9]">
            Sahne #{scene.orderNumber} — Animasyon Düzenleyici (1920×1080 · 30fps · v3.5)
          </span>
          {scene.motionSpec?.renderedPath && (
            <span className="rounded border border-emerald-500/35 bg-emerald-950/30 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
              Hazır: {scene.motionSpec.renderedPath.split('/').pop()}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onOpenAnimationPreview && (
            <button
              type="button"
              onClick={() => onOpenAnimationPreview()}
              title="Bu animasyonu 16:9 canlı pop-up içinde önizle"
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 transition-all hover:border-emerald-400/75 hover:bg-emerald-500/25 active:scale-[0.98]"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>Önizle</span>
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGenerateAiCustomHtml()}
            title="Aktif AI (Hydrogen → Colab Qwen 4 / 3.8) ile bu sahneye özel 1080p interaktif SVG/Canvas HTML animasyon kodu üret"
            className="flex items-center gap-1.5 rounded-md border border-fuchsia-400/50 bg-fuchsia-500/15 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-100 transition-colors hover:bg-fuchsia-500/25 disabled:opacity-50"
          >
            {isGeneratingAiHtml ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-fuchsia-300" />
                <span>AI Kodu Üretiliyor...</span>
              </>
            ) : (
              <>
                <Wand2 className="h-3.5 w-3.5 text-fuchsia-300" />
                <span>✨ AI ile Özel Animasyon Kodu Üret</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98]"
            aria-label="Animasyon düzenleyiciyi kapat"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Template Selector (10 choices: 9 built-in + custom_html) */}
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
              className={`flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 text-left text-[11px] font-medium transition-colors ${
                active
                  ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                  : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
              }`}
            >
              <span className="truncate">{opt.label}</span>
              {opt.badge && (
                <span
                  className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold ${
                    opt.badge === 'AI'
                      ? 'bg-fuchsia-500/25 text-fuchsia-200'
                      : opt.badge === 'v3.5'
                        ? 'bg-emerald-500/25 text-emerald-200'
                        : 'bg-amber-500/20 text-amber-200'
                  }`}
                >
                  {opt.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Shared v3: 🖼️ Animasyon Görseli & ✨ AI Studio Arka Plan Kuyruğu */}
      <div className="mt-3 space-y-2.5 rounded-md border border-amber-400/25 bg-amber-950/10 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ImageIcon className="h-3.5 w-3.5 text-[#D99B26]" />
            <span className="text-[11px] font-semibold text-[#FDE68A]">
              🖼️ Animasyon Görseli {template === 'split_compare' ? '(Sol & Sağ Arka Plan)' : '(Opsiyonel 2.5D / Arka Plan)'}
            </span>
          </div>

          <button
            type="button"
            disabled={busy || isUploadingBackdropDrop}
            role="switch"
            aria-checked={needsAiBackdrop}
            onClick={() => {
              const nextVal = !needsAiBackdrop;
              setNeedsAiBackdrop(nextVal);
              triggerBackdropAutoSave({ needsAiBackdrop: nextVal }, imagePath || '');
            }}
            title="Açık olduğunda AIStudioBot (Nano Banana 3) bu animasyon sahnesi için 2K arka plan görseli üretip imagePath alanına bağlar"
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              needsAiBackdrop
                ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                : 'border-white/[0.12] bg-[#131924] text-[#94A3B8] hover:border-amber-400/40 hover:text-[#FDE68A]'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            <span>
              {needsAiBackdrop
                ? '✨ AI Studio Arka Plan Kuyruğunda'
                : '✨ AI Studio ile Arka Plan Üret'}
            </span>
          </button>
        </div>

        {template === 'split_compare' ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {/* Left Image */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setBackdropDragTarget('left');
              }}
              onDragLeave={() => setBackdropDragTarget((cur) => (cur === 'left' ? null : cur))}
              onDrop={(e) => void handleBackdropDropFile(e, 'left')}
              className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 transition-colors ${
                backdropDragTarget === 'left'
                  ? 'border-[#D99B26] bg-[#D99B26]/10'
                  : 'border-white/[0.08] bg-[#0B0F17]/80'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {leftThumbUrl ? (
                  <img
                    src={leftThumbUrl}
                    alt=""
                    className="h-9 w-14 shrink-0 rounded object-cover border border-amber-400/40"
                  />
                ) : (
                  <div className="flex h-9 w-14 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#131924] text-[10px] text-[#64748B]">
                    Sol
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-amber-200">Sol Görsel (leftImagePath)</p>
                  <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                    {leftImagePath || 'Prosedürel sıcak fon · sürükle-bırak'}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy || isUploadingBackdropDrop}
                  onClick={() =>
                    setBackdropPickerTarget((prev) => (prev === 'left' ? null : 'left'))
                  }
                  className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/25"
                >
                  Seç
                </button>
                {leftImagePath && (
                  <button
                    type="button"
                    onClick={() => {
                      setLeftImagePath('');
                      triggerBackdropAutoSave({ leftImagePath: '' }, '');
                    }}
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                    title="Sol görseli temizle"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Right Image */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setBackdropDragTarget('right');
              }}
              onDragLeave={() => setBackdropDragTarget((cur) => (cur === 'right' ? null : cur))}
              onDrop={(e) => void handleBackdropDropFile(e, 'right')}
              className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 transition-colors ${
                backdropDragTarget === 'right'
                  ? 'border-sky-400 bg-sky-500/10'
                  : 'border-white/[0.08] bg-[#0B0F17]/80'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {rightThumbUrl ? (
                  <img
                    src={rightThumbUrl}
                    alt=""
                    className="h-9 w-14 shrink-0 rounded object-cover border border-sky-400/40"
                  />
                ) : (
                  <div className="flex h-9 w-14 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#131924] text-[10px] text-[#64748B]">
                    Sağ
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-sky-200">Sağ Görsel (rightImagePath)</p>
                  <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                    {rightImagePath || 'Prosedürel soğuk fon · sürükle-bırak'}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy || isUploadingBackdropDrop}
                  onClick={() =>
                    setBackdropPickerTarget((prev) => (prev === 'right' ? null : 'right'))
                  }
                  className="rounded border border-sky-400/40 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/25"
                >
                  Seç
                </button>
                {rightImagePath && (
                  <button
                    type="button"
                    onClick={() => {
                      setRightImagePath('');
                      triggerBackdropAutoSave({ rightImagePath: '' }, '');
                    }}
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                    title="Sağ görseli temizle"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setBackdropDragTarget('main');
            }}
            onDragLeave={() => setBackdropDragTarget((cur) => (cur === 'main' ? null : cur))}
            onDrop={(e) => void handleBackdropDropFile(e, 'main')}
            className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-2 transition-colors ${
              backdropDragTarget === 'main'
                ? 'border-[#D99B26] bg-[#D99B26]/10'
                : 'border-white/[0.08] bg-[#0B0F17]/80'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {mainThumbUrl ? (
                <img
                  src={mainThumbUrl}
                  alt=""
                  className="h-10 w-16 shrink-0 rounded object-cover border border-amber-400/45"
                />
              ) : (
                <div className="flex h-10 w-16 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#131924] text-[#475569]">
                  {isUploadingBackdropDrop ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
                  ) : (
                    <ImageIcon className="h-4 w-4" />
                  )}
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate font-mono text-[11px] text-[#E2E8F0]">
                  {imagePath || 'Görsel seçilmedi (Prosedürel sinematik fon kullanılır)'}
                </p>
                <p className="text-[10px] text-[#64748B]">
                  ⭐ Arşiv / Pexels / Wikimedia / Yükle veya görseli buraya sürükle-bırak — anında otomatik kaydedilir
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busy || isUploadingBackdropDrop}
                onClick={() =>
                  setBackdropPickerTarget((prev) => (prev === 'main' ? null : 'main'))
                }
                className="flex items-center gap-1 rounded border border-[#D99B26]/50 bg-[#D99B26]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] hover:bg-[#D99B26]/25"
              >
                <ImageIcon className="h-3 w-3" />
                <span>{imagePath ? 'Görseli Değiştir' : 'Görsel Seç / Yükle'}</span>
              </button>
              {imagePath && (
                <button
                  type="button"
                  onClick={() => {
                    setImagePath('');
                    setApVisionGrounded(false);
                    triggerBackdropAutoSave({ imagePath: '' }, '');
                  }}
                  className="rounded border border-white/[0.08] p-1 text-[#94A3B8] hover:border-rose-400/40 hover:text-rose-300"
                  title="Görseli kaldır"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Embedded StockMediaPickerDrawer for selecting motion backdrop image */}
        {backdropPickerTarget && (
          <div className="pt-1">
            <StockMediaPickerDrawer
              scene={scene}
              mediaKind="image"
              projectSlug={projectSlug}
              studioFlow={studioFlow}
              onEnsureProjectSlug={onEnsureProjectSlug}
              onSelectDownloaded={(downloaded) => {
                const rel = downloaded.relativePath;
                if (backdropPickerTarget === 'left') {
                  setLeftImagePath(rel);
                  setNeedsAiBackdrop(false);
                  triggerBackdropAutoSave({ leftImagePath: rel, needsAiBackdrop: false }, rel);
                } else if (backdropPickerTarget === 'right') {
                  setRightImagePath(rel);
                  setNeedsAiBackdrop(false);
                  triggerBackdropAutoSave({ rightImagePath: rel, needsAiBackdrop: false }, rel);
                } else {
                  setImagePath(rel);
                  setApVisionGrounded(false);
                  setNeedsAiBackdrop(false);
                  triggerBackdropAutoSave({ imagePath: rel, needsAiBackdrop: false }, rel);
                }
                setBackdropPickerTarget(null);
                setLocalSuccess(`Animasyon görseli bağlandı ve otomatik kaydedildi: ${rel}`);
              }}
              onClose={() => setBackdropPickerTarget(null)}
            />
          </div>
        )}
      </div>

      {/* v5.0.9 + v5.2.4: Universal Sahne Atmosfer Efekti (motionSpec.data.atmosphere — tüm şablonlarda açık) */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-[#0B0F17]/80 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-semibold text-[#CBD5E1]">
            ✨ Şablon Atmosferi:
          </span>
          {MOTION_ATMOSPHERE_OPTIONS.map((opt) => {
            const active = motionAtmosphere === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={busy}
                onClick={() => setMotionAtmosphere(opt.id)}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-all active:scale-[0.98] ${
                  active
                    ? opt.id === 'none'
                      ? 'border-rose-400/65 bg-rose-500/20 text-rose-100'
                      : 'border-violet-400/70 bg-violet-500/22 text-violet-100'
                    : 'border-white/[0.1] bg-[#131924] text-[#94A3B8] hover:border-white/[0.24] hover:text-[#F1F5F9]'
                }`}
              >
                <span>{opt.emoji}</span>
                <span>{opt.labelTr}</span>
              </button>
            );
          })}
        </div>
        {onOpenAnimationPreview && (
          <button
            type="button"
            onClick={() => onOpenAnimationPreview()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/[0.14] bg-white/[0.06] px-2 py-1 text-[10.5px] font-semibold text-[#E2E8F0] transition-all hover:border-violet-400/60 hover:bg-violet-500/20 hover:text-violet-100 active:scale-[0.98]"
          >
            <Eye className="h-3 w-3" />
            <span>Önizle</span>
          </button>
        )}
      </div>

      {/* Dynamic Form Fields */}
      <div className="mt-3.5 space-y-3 rounded-md border border-white/[0.07] bg-[#0B0F17]/75 p-3.5">
        {template === 'living_photo' && (
          <>
            {/* Actor Quick-Add Chips & Active Actor Chips */}
            <div className="space-y-2 rounded border border-emerald-400/25 bg-emerald-950/10 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-emerald-200">
                  🎬 Sinematik Aktör Katmanları ({lpActors.length}/6 · CinemaActors v3.5)
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-[#94A3B8]">
                    Aktör ekleyin, düzenlemek için chip&apos;e tıklayın
                  </span>
                  {onOpenAnimationPreview && (
                    <button
                      type="button"
                      onClick={() => onOpenAnimationPreview('Sinematik Aktörler')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-100 transition-all hover:border-emerald-400/75 hover:bg-emerald-500/25 active:scale-[0.98]"
                    >
                      <Eye className="h-3 w-3" />
                      <span>Önizle</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Active Actor Chips */}
              <div className="flex flex-wrap gap-1.5">
                {lpActors.length === 0 ? (
                  <span className="rounded border border-dashed border-white/15 px-2 py-1 text-[10px] text-[#94A3B8]">
                    Aktör listesi boş — render sırasında başlığa göre akıllı varsayılan aktörler seçilir.
                  </span>
                ) : (
                  lpActors.map((actor, idx) => {
                    const isSel = idx === selectedActorIdx;
                    const detailTag =
                      actor.type === 'sailing_ship' || actor.type === 'aircraft_route' || actor.type === 'monument_rise' || actor.type === 'torch_fire'
                        ? actor.style || ''
                        : actor.type === 'running_animals'
                          ? actor.species || ''
                          : actor.type === 'atmosphere'
                            ? actor.mode || 'god_rays'
                            : actor.count
                              ? `×${actor.count}`
                              : '';
                    return (
                      <div
                        key={`${actor.type}_${idx}`}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          isSel
                            ? 'border-emerald-400/80 bg-emerald-500/25 text-emerald-100'
                            : 'border-white/[0.12] bg-[#131924] text-[#CBD5E1] hover:border-emerald-400/40'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedActorIdx(idx)}
                          className="flex items-center gap-1"
                        >
                          <span>{CINEMA_ACTOR_LABEL_MAP[actor.type] || actor.type}</span>
                          {detailTag && (
                            <span className="font-mono text-[9px] text-emerald-300/90">
                              ({detailTag})
                            </span>
                          )}
                        </button>
                        {onOpenAnimationPreview && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAnimationPreview(CINEMA_ACTOR_LABEL_MAP[actor.type] || actor.type);
                            }}
                            className="ml-0.5 cursor-pointer rounded-full p-0.5 text-emerald-300/80 hover:bg-emerald-500/25 hover:text-emerald-100"
                            title={`${CINEMA_ACTOR_LABEL_MAP[actor.type] || actor.type} katmanını 16:9 canlı önizle`}
                          >
                            <Eye className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setLpActors((prev) => prev.filter((_, i) => i !== idx));
                            setSelectedActorIdx((prevSel) => Math.max(0, Math.min(prevSel, lpActors.length - 2)));
                          }}
                          className="ml-0.5 rounded-full p-0.5 text-[#94A3B8] hover:bg-rose-500/20 hover:text-rose-300"
                          title="Aktörü kaldır"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Add Actor Preset Buttons */}
              <div className="flex flex-wrap items-center gap-1 border-t border-white/[0.06] pt-2">
                <span className="mr-1 text-[10px] font-medium text-[#94A3B8]">+ Ekle:</span>
                {CINEMA_ACTOR_PRESETS.map((preset) => (
                  <button
                    key={preset.type}
                    type="button"
                    disabled={busy || lpActors.length >= 6}
                    onClick={() => {
                      const nextIdx = lpActors.length;
                      setLpActors((prev) => [...prev, { ...preset.defaults }]);
                      setSelectedActorIdx(nextIdx);
                    }}
                    title={preset.label}
                    className="rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-0.5 text-[10px] text-[#CBD5E1] transition-colors hover:border-emerald-400/50 hover:text-emerald-100 disabled:opacity-40"
                  >
                    + {preset.shortLabel}
                  </button>
                ))}
              </div>

              {/* Selected Actor Parameter Controls */}
              {lpActors[selectedActorIdx] && (() => {
                const cur = lpActors[selectedActorIdx];
                const updateCur = (patch: Partial<CinemaActorConfig>) => {
                  setLpActors((prev) =>
                    prev.map((row, i) => (i === selectedActorIdx ? { ...row, ...patch } : row))
                  );
                };
                return (
                  <div className="grid grid-cols-2 gap-2 rounded border border-white/[0.08] bg-[#0B0F17]/90 p-2.5 sm:grid-cols-4">
                    {(cur.type === 'bird_flock' || cur.type === 'walking_caravan' || cur.type === 'running_animals') && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Adet (count)
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={cur.count ?? 6}
                          onChange={(e) => updateCur({ count: Math.max(1, Number(e.target.value) || 1) })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        />
                      </label>
                    )}

                    {cur.type === 'sailing_ship' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Gemi Stili
                        <select
                          value={cur.style || 'ancient_galley'}
                          onChange={(e) => updateCur({ style: e.target.value })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="ancient_galley">Antik Kadırga</option>
                          <option value="tall_ship">Yelkenli Kalyon</option>
                          <option value="modern_vessel">Modern / Buharlı</option>
                        </select>
                      </label>
                    )}

                    {cur.type === 'aircraft_route' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Uçak Tipi
                        <select
                          value={cur.style || 'propeller'}
                          onChange={(e) => updateCur({ style: e.target.value })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="propeller">Pervaneli (Tarihsel)</option>
                          <option value="jet">Jet Uçağı</option>
                        </select>
                      </label>
                    )}

                    {cur.type === 'running_animals' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Tür (species)
                        <select
                          value={cur.species || 'gazelle'}
                          onChange={(e) =>
                            updateCur({
                              species: e.target.value as 'gazelle' | 'horse' | 'wolf' | 'bull',
                            })
                          }
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="gazelle">Ceylan</option>
                          <option value="horse">At</option>
                          <option value="wolf">Kurt</option>
                          <option value="bull">Yaban Boğası</option>
                        </select>
                      </label>
                    )}

                    {cur.type === 'torch_fire' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Ateş Stili
                        <select
                          value={cur.style || 'torch'}
                          onChange={(e) => updateCur({ style: e.target.value })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="torch">Meşale</option>
                          <option value="campfire">Kamp Ateşi</option>
                          <option value="embers_only">Sadece Közler</option>
                        </select>
                      </label>
                    )}

                    {cur.type === 'monument_rise' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Mimari Stil
                        <select
                          value={cur.style || 'pillars'}
                          onChange={(e) => updateCur({ style: e.target.value })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="pillars">T-Dikilitaş / Sütunlar</option>
                          <option value="pyramid">Piramit</option>
                          <option value="ziggurat">Ziggurat</option>
                          <option value="city">Antik Şehir</option>
                        </select>
                      </label>
                    )}

                    {cur.type === 'atmosphere' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Atmosfer Modu
                        <select
                          value={cur.mode || 'god_rays'}
                          onChange={(e) =>
                            updateCur({
                              mode: e.target.value as
                                | 'god_rays'
                                | 'clouds'
                                | 'mist'
                                | 'water_shimmer'
                                | 'starfall',
                            })
                          }
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="god_rays">Güneş Hüzmeleri (god_rays)</option>
                          <option value="clouds">Süzülen Bulutlar (clouds)</option>
                          <option value="mist">Antik Sis (mist)</option>
                          <option value="water_shimmer">Su Parıltısı (water_shimmer)</option>
                          <option value="starfall">Yıldız Kayması (starfall)</option>
                        </select>
                      </label>
                    )}

                    {cur.type !== 'atmosphere' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Dikey Konum (y: 0–1)
                        <input
                          type="number"
                          step={0.05}
                          min={0.05}
                          max={0.98}
                          value={cur.y ?? 0.5}
                          onChange={(e) => updateCur({ y: Number(e.target.value) })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        />
                      </label>
                    )}

                    {(cur.type === 'torch_fire' || cur.type === 'monument_rise') && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Yatay Konum (x: 0–1)
                        <input
                          type="number"
                          step={0.05}
                          min={0.05}
                          max={0.95}
                          value={cur.x ?? (cur.type === 'torch_fire' ? 0.85 : 0.5)}
                          onChange={(e) => updateCur({ x: Number(e.target.value) })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        />
                      </label>
                    )}

                    {(cur.type === 'bird_flock' ||
                      cur.type === 'walking_caravan' ||
                      cur.type === 'sailing_ship' ||
                      cur.type === 'aircraft_route' ||
                      cur.type === 'running_animals') && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Yön
                        <select
                          value={cur.direction === -1 || cur.direction === 'left' ? '-1' : '1'}
                          onChange={(e) => updateCur({ direction: e.target.value === '-1' ? -1 : 1 })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        >
                          <option value="1">Sağa →</option>
                          <option value="-1">← Sola</option>
                        </select>
                      </label>
                    )}

                    {cur.type !== 'atmosphere' && (
                      <label className="text-[10px] text-[#94A3B8]">
                        Ölçek (scale)
                        <input
                          type="number"
                          step={0.1}
                          min={0.3}
                          max={2.5}
                          value={cur.scale ?? 1.0}
                          onChange={(e) => updateCur({ scale: Number(e.target.value) })}
                          className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                        />
                      </label>
                    )}

                    <label className="text-[10px] text-[#94A3B8]">
                      {cur.type === 'torch_fire' || cur.type === 'atmosphere' ? 'Yoğunluk' : 'Hız (speed)'}
                      <input
                        type="number"
                        step={0.1}
                        min={0.2}
                        max={2.5}
                        value={
                          cur.type === 'torch_fire' || cur.type === 'atmosphere'
                            ? cur.intensity ?? 0.9
                            : cur.speed ?? 1.0
                        }
                        onChange={(e) =>
                          cur.type === 'torch_fire' || cur.type === 'atmosphere'
                            ? updateCur({ intensity: Number(e.target.value) })
                            : updateCur({ speed: Number(e.target.value) })
                        }
                        className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-xs text-[#F1F5F9]"
                      />
                    </label>

                    {cur.type === 'bird_flock' && (
                      <label className="flex items-center gap-1.5 self-end pb-1 text-[11px] text-[#CBD5E1]">
                        <input
                          type="checkbox"
                          checked={Boolean(cur.soaring)}
                          onChange={(e) => updateCur({ soaring: e.target.checked })}
                          className="rounded border-white/20 bg-[#131924]"
                        />
                        <span>Süzülme (Akbaba)</span>
                      </label>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Scene-level Living Photo settings */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Işık Süpürme Tonu
                </label>
                <select
                  value={lpLightingTone}
                  onChange={(e) => setLpLightingTone(e.target.value as LivingPhotoLightingTone)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                >
                  <option value="golden">Altın Şafak / Gün Batımı</option>
                  <option value="warm">Sıcak Ateş / Kehribar</option>
                  <option value="cool">Serin Mavi / Ay Işığı</option>
                  <option value="neutral">Nötr Belgesel</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Dönem Rozeti Konumu
                </label>
                <select
                  value={lpBadgePosition}
                  onChange={(e) => setLpBadgePosition(e.target.value as LivingPhotoBadgePosition)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                >
                  <option value="top_left">Üst-Sol (Önerilen — Altyazı Koruma)</option>
                  <option value="top_right">Üst-Sağ</option>
                  <option value="bottom_left">Alt-Sol (Altyazı Üstü)</option>
                  <option value="bottom_right">Alt-Sağ (Altyazı Üstü)</option>
                  <option value="hidden">Gizle (Saf Görsel)</option>
                </select>
              </div>
              <label className="flex items-center gap-2 self-end rounded border border-white/[0.08] bg-[#131924] px-2.5 py-1.5 text-[11px] text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={lpWaterShimmer}
                  onChange={(e) => setLpWaterShimmer(e.target.checked)}
                />
                <span>Alt Bölgede Su Parıltısı</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Dönem Rozeti (era · opsiyonel)
                </label>
                <input
                  type="text"
                  value={lpEra}
                  onChange={(e) => setLpEra(e.target.value)}
                  placeholder="M.Ö. 9600 · GÖBEKLİTEPE"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Zarif Sahne Başlığı (title · opsiyonel)
                </label>
                <input
                  type="text"
                  value={lpTitle}
                  onChange={(e) => setLpTitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Kısa Alt Not (subtitle · opsiyonel)
              </label>
              <input
                type="text"
                value={lpSubtitle}
                onChange={(e) => setLpSubtitle(e.target.value)}
                placeholder="Görüntüyü kapatmayan tek satırlık kısa belgesel notu..."
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>
          </>
        )}

        {template === 'annotated_photo' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Üst Köşe Dönem / Konum Rozeti (badge)
                </label>
                <input
                  type="text"
                  value={apBadge}
                  onChange={(e) => setApBadge(e.target.value)}
                  placeholder="M.Ö. 9600 · GÖBEKLİTEPE"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Sahne Başlığı (title)
                </label>
                <input
                  type="text"
                  value={apTitle}
                  onChange={(e) => setApTitle(e.target.value)}
                  placeholder="Anıtsal T Biçimli Dikilitaşlar"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-amber-400/20 bg-amber-950/15 px-3 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#F1F5F9]">
                <input
                  type="checkbox"
                  checked={apGuideEnabled}
                  onChange={(e) => setApGuideEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-amber-400/50 bg-[#0B0F17] accent-amber-400"
                />
                <span className="font-medium">🎓 Profesör / Rehber Aktörü</span>
                <span className="rounded border border-white/[0.08] bg-[#0B0F17] px-1.5 py-0.5 text-[10px] text-[#94A3B8]">
                  {apGuideEnabled ? 'Açık · çubukla işaret eder' : 'Kapalı'}
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                {apVisionGrounded && (
                  <span className="inline-flex items-center gap-1 rounded border border-emerald-400/35 bg-emerald-950/35 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    <Check className="h-3 w-3" />
                    Vision Doğrulandı
                  </span>
                )}
                <button
                  type="button"
                  disabled={busy || !imagePath.trim()}
                  onClick={() => void handleGroundCalloutsWithVision()}
                  title={
                    imagePath.trim()
                      ? 'Fotoğrafı Vision modeliyle analiz edip somut nesnelerin gerçek X/Y koordinatlarını bul'
                      : 'Önce bu sahneye bir arka plan fotoğrafı seçin'
                  }
                  className="inline-flex items-center gap-1.5 rounded border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isGroundingCallouts ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <span>🎯</span>
                  )}
                  <span>
                    {isGroundingCallouts
                      ? 'Vision Analiz Ediyor...'
                      : 'Vision ile Hedef Noktalarını Bul'}
                  </span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#94A3B8]">
                  Odak İşaretçileri (callouts · X/Y 0–100 · maks. 3)
                </span>
                <button
                  type="button"
                  disabled={apCallouts.length >= 3}
                  onClick={() =>
                    setApCallouts((prev) => [
                      ...prev,
                      {
                        x: Math.min(82, 26 + prev.length * 24),
                        y: 48,
                        label: `Odak ${prev.length + 1}`,
                        detail: '',
                      },
                    ])
                  }
                  className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-violet-400/50 disabled:opacity-40"
                >
                  <Plus className="h-3 w-3 text-violet-400" />
                  <span>İşaretçi Ekle</span>
                </button>
              </div>
              {apCallouts.map((c, i) => (
                <div
                  key={i}
                  className="space-y-1.5 rounded border border-white/[0.06] bg-[#131924]/70 p-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={c.label}
                      onChange={(e) =>
                        setApCallouts((prev) =>
                          prev.map((row, idx) =>
                            idx === i ? { ...row, label: e.target.value } : row
                          )
                        )
                      }
                      placeholder="Türkçe odak başlığı"
                      className="min-w-[160px] flex-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                    />
                    <label className="flex items-center gap-1 font-mono text-[11px] text-[#94A3B8]">
                      <span>X</span>
                      <input
                        type="number"
                        min={5}
                        max={95}
                        value={c.x}
                        onChange={(e) =>
                          setApCallouts((prev) =>
                            prev.map((row, idx) =>
                              idx === i ? { ...row, x: Number(e.target.value) } : row
                            )
                          )
                        }
                        className="w-14 rounded border border-white/[0.1] bg-[#0B0F17] px-1.5 py-1 text-center text-xs text-[#F1F5F9]"
                      />
                    </label>
                    <label className="flex items-center gap-1 font-mono text-[11px] text-[#94A3B8]">
                      <span>Y</span>
                      <input
                        type="number"
                        min={5}
                        max={95}
                        value={c.y}
                        onChange={(e) =>
                          setApCallouts((prev) =>
                            prev.map((row, idx) =>
                              idx === i ? { ...row, y: Number(e.target.value) } : row
                            )
                          )
                        }
                        className="w-14 rounded border border-white/[0.1] bg-[#0B0F17] px-1.5 py-1 text-center text-xs text-[#F1F5F9]"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={apCallouts.length <= 1}
                      onClick={() => setApCallouts((prev) => prev.filter((_, idx) => idx !== i))}
                      className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98] disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={c.detail || ''}
                    onChange={(e) =>
                      setApCallouts((prev) =>
                        prev.map((row, idx) =>
                          idx === i ? { ...row, detail: e.target.value } : row
                        )
                      )
                    }
                    placeholder="Kısa Türkçe açıklama detayı..."
                    className="w-full rounded border border-white/[0.08] bg-[#0B0F17] px-2.5 py-1 text-[11px] text-[#CBD5E1] focus:border-violet-400/60 focus:outline-none"
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {template === 'parallax_stage' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Deterministik Atmosfer Katmanı (atmosphere)
                </label>
                <select
                  value={psAtmosphere}
                  onChange={(e) => setPsAtmosphere(normalizeParallaxAtmosphere(e.target.value))}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                >
                  {PARALLAX_ATMOSPHERE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Metin Yerleşimi
                </label>
                <select
                  value={psLayout}
                  onChange={(e) => setPsLayout(e.target.value === 'left' ? 'left' : 'bottom')}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                >
                  <option value="bottom">Alt Sinematik Şerit</option>
                  <option value="left">Sol Yan Blok</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Dönem / Yıl Etiketi (era)
                </label>
                <input
                  type="text"
                  value={psEra}
                  onChange={(e) => setPsEra(e.target.value)}
                  placeholder="M.Ö. 9600 · ANADOLU"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Ana Başlık (title · clip-path reveal)
                </label>
                <input
                  type="text"
                  value={psTitle}
                  onChange={(e) => setPsTitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Kısa Vurucu Tez Cümlesi (subtitle)
              </label>
              <textarea
                rows={2}
                value={psSubtitle}
                onChange={(e) => setPsSubtitle(e.target.value)}
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs leading-relaxed text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>
          </>
        )}

        {template === 'split_compare' && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Üst Etiket (era)
                </label>
                <input
                  type="text"
                  value={scEra}
                  onChange={(e) => setScEra(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 font-mono text-xs text-[#FDE68A] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                  Karşılaştırma Ana Sorusu / Başlığı (title)
                </label>
                <input
                  type="text"
                  value={scTitle}
                  onChange={(e) => setScTitle(e.target.value)}
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs font-medium text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded border border-amber-400/25 bg-amber-950/10 p-2.5">
                <p className="text-[11px] font-semibold text-amber-200">Sol Taraf (Sıcak Kehribar)</p>
                <input
                  type="text"
                  value={scLeftTitle}
                  onChange={(e) => setScLeftTitle(e.target.value)}
                  placeholder="Sol başlık"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9]"
                />
                <input
                  type="text"
                  value={scLeftSubtitle}
                  onChange={(e) => setScLeftSubtitle(e.target.value)}
                  placeholder="Sol alt etiket / tarih"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 font-mono text-[11px] text-[#FDE68A]"
                />
                <textarea
                  rows={3}
                  value={scLeftPointsText}
                  onChange={(e) => setScLeftPointsText(e.target.value)}
                  placeholder="Her satıra 1 madde (maks. 4)"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9]"
                />
              </div>

              <div className="space-y-2 rounded border border-sky-400/25 bg-sky-950/10 p-2.5">
                <p className="text-[11px] font-semibold text-sky-200">Sağ Taraf (Petrol Mavisi)</p>
                <input
                  type="text"
                  value={scRightTitle}
                  onChange={(e) => setScRightTitle(e.target.value)}
                  placeholder="Sağ başlık"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9]"
                />
                <input
                  type="text"
                  value={scRightSubtitle}
                  onChange={(e) => setScRightSubtitle(e.target.value)}
                  placeholder="Sağ alt etiket / tarih"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 font-mono text-[11px] text-sky-200"
                />
                <textarea
                  rows={3}
                  value={scRightPointsText}
                  onChange={(e) => setScRightPointsText(e.target.value)}
                  placeholder="Her satıra 1 madde (maks. 4)"
                  className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1 text-xs text-[#F1F5F9]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#94A3B8]">
                Alt Sonuç / Özet Şeridi (verdict · opsiyonel)
              </label>
              <input
                type="text"
                value={scVerdict}
                onChange={(e) => setScVerdict(e.target.value)}
                placeholder="Karşılaştırmayı özetleyen kısa Türkçe sonuç cümlesi..."
                className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-violet-400/60 focus:outline-none"
              />
            </div>
          </>
        )}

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
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98] disabled:opacity-30"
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
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98] disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {(template === 'route_map' || template === 'empire_map') && (
          <>
            {template === 'empire_map' && (
              <div className="rounded border border-amber-400/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-100">
                <div className="mb-1.5 font-semibold">🗺️ Tam Ekran Çizimli Tarihsel Harita Bölge Hazır Kalıbı</div>
                <select
                  value={empirePreset}
                  onChange={(e) => setEmpirePreset(e.target.value)}
                  className="w-full rounded border border-white/[0.12] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-amber-400/60 focus:outline-none"
                >
                  <option value="eastern_mediterranean">Doğu Akdeniz · Mısır · Kenan · Suriye · Mezopotamya</option>
                  <option value="anatolia">Anadolu · Bereketli Hilal · Yukarı Mezopotamya</option>
                  <option value="generic_world">Evrensel Tarihsel Atlas (Özel Koordinatlar)</option>
                </select>
              </div>
            )}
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
                  {template === 'empire_map' ? 'Dönem / Bölge Üst Etiketi' : 'Bölge Etiketi'}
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
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98] disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {template === 'custom_html' && (
          <div className="space-y-3">
            {/* Easy Text Editor Panel (0-AI Smart Extractor) */}
            <div className="space-y-2.5 rounded-md border border-emerald-400/30 bg-emerald-950/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-emerald-200">
                    📝 Ekrandaki Metinler (Kolay Düzenle)
                  </span>
                  {extractedCustomTexts.length > 0 && (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200">
                      {extractedCustomTexts.length} metin
                    </span>
                  )}
                  {modifiedCustomTextCount > 0 && (
                    <span className="rounded border border-amber-400/40 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                      {modifiedCustomTextCount} değişiklik
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {modifiedCustomTextCount > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const reset: Record<string, string> = {};
                        for (const item of extractedCustomTexts) {
                          reset[item.id] = item.originalText;
                        }
                        setCustomTextDrafts(reset);
                      }}
                      className="flex items-center gap-1 rounded border border-white/[0.12] bg-[#131924] px-2 py-0.5 text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white disabled:opacity-45"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Geri Al</span>
                    </button>
                  )}
                  {savedCustomHtmlPath && (
                    <span className="font-mono text-[10px] text-emerald-300/90">
                      {savedCustomHtmlPath}
                    </span>
                  )}
                </div>
              </div>

              {isLoadingCustomHtml ? (
                <div className="flex items-center gap-2 rounded border border-white/[0.08] bg-[#0B0F17]/80 px-3 py-3 text-xs text-[#94A3B8]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                  <span>Özel HTML içeriği yükleniyor ve görünür metinler ayıklanıyor...</span>
                </div>
              ) : extractedCustomTexts.length > 0 ? (
                <div className="space-y-2">
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {extractedCustomTexts.map((item, idx) => {
                      const val = customTextDrafts[item.id] ?? item.originalText;
                      const isModified = val !== item.originalText;
                      const isMultiline =
                        item.originalText.length > 78 || item.originalText.includes('\n');
                      return (
                        <div
                          key={item.id}
                          className={`rounded border p-2 transition-colors ${
                            isModified
                              ? 'border-amber-400/50 bg-amber-950/15'
                              : 'border-white/[0.08] bg-[#0B0F17]/85'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 font-mono text-[10px] text-[#94A3B8]">
                              <span className="text-[#64748B]">#{idx + 1}</span>
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-emerald-200/90">
                                {item.badge}
                              </span>
                            </span>
                            {isModified && (
                              <span className="font-mono text-[10px] text-amber-300">
                                Değiştirildi
                              </span>
                            )}
                          </div>
                          {isMultiline ? (
                            <textarea
                              rows={2}
                              disabled={busy}
                              value={val}
                              onChange={(e) =>
                                setCustomTextDrafts((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                              className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs leading-relaxed text-[#F1F5F9] focus:border-emerald-400/60 focus:outline-none disabled:opacity-60"
                            />
                          ) : (
                            <input
                              type="text"
                              disabled={busy}
                              value={val}
                              onChange={(e) =>
                                setCustomTextDrafts((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                              className="w-full rounded border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-xs text-[#F1F5F9] focus:border-emerald-400/60 focus:outline-none disabled:opacity-60"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2">
                    <span className="text-[10px] text-[#94A3B8]">
                      JS tırnak/escape ve HTML sözdizimi otomatik korunur · Yalnızca Sahne #{scene.orderNumber} yeniden render edilir
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRenderClick()}
                      className="flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-600/85 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {busy ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>
                            {isSavingHtml ? 'Metinler Kaydediliyor...' : 'Sahne Yeniden Render Ediliyor...'}
                          </span>
                        </>
                      ) : (
                        <>
                          <Save className="h-3.5 w-3.5" />
                          <span>💾 Metinleri Kaydet &amp; Sadece Bu Sahneyi Yeniden Render Et</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : customHtmlCode.trim().length > 0 ? (
                <p className="text-[11px] text-[#94A3B8]">
                  Bu özel HTML dosyasında otomatik düzenlenebilir sabit görünür metin tespit edilmedi. Aşağıdaki ham HTML bölümünden kodu doğrudan düzenleyebilirsiniz.
                </p>
              ) : (
                <p className="text-[11px] text-[#94A3B8]">
                  {customHtmlNotFound
                    ? 'Bu sahne için diskte özel HTML dosyası bulunamadı. '
                    : ''}
                  Henüz kayıtlı özel HTML kodu yok. Üstteki &ldquo;✨ AI ile Özel Animasyon Kodu Üret&rdquo; butonuna basın veya aşağıdaki ham HTML alanına kodunuzu yapıştırın.
                </p>
              )}
            </div>

            {/* Collapsible Advanced Raw HTML Code Editor */}
            <div className="rounded-md border border-white/[0.08] bg-[#0B0F17]/70">
              <button
                type="button"
                onClick={() => setShowRawCustomHtml((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-white/[0.14] bg-white/[0.06] px-3 py-2 text-left text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-white active:scale-[0.99]"
              >
                <span className="flex items-center gap-1.5">
                  {showRawCustomHtml || customHtmlCode.trim().length === 0 ? (
                    <ChevronDown className="h-3.5 w-3.5 text-violet-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-violet-400" />
                  )}
                  <Code2 className="h-3.5 w-3.5 text-violet-400" />
                  <span>&lt;/&gt; Gelişmiş: Ham HTML Kodunu Düzenle</span>
                </span>
                <span className="font-mono text-[10px] text-[#64748B]">
                  window.setTime(t, duration) · {'{{SCENE_IMAGE}}'}
                </span>
              </button>

              {(showRawCustomHtml || customHtmlCode.trim().length === 0) && (
                <div className="border-t border-white/[0.07] p-2.5">
                  <textarea
                    rows={8}
                    value={customHtmlCode}
                    onChange={(e) => setCustomHtmlCode(e.target.value)}
                    placeholder="<!DOCTYPE html>... Üstteki '✨ AI ile Özel Animasyon Kodu Üret' butonuna basın veya 1920x1080 tek-dosya HTML kodunu yapıştırın..."
                    className="w-full rounded border border-white/[0.1] bg-[#131924] p-2.5 font-mono text-[11px] leading-relaxed text-[#E2E8F0] placeholder-[#475569] focus:border-violet-400/60 focus:outline-none"
                  />
                </div>
              )}
            </div>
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
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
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
          {onOpenAnimationPreview && (
            <button
              type="button"
              onClick={() => onOpenAnimationPreview()}
              title="Bu animasyonu 16:9 canlı pop-up içinde önizle"
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 transition-all hover:border-emerald-400/75 hover:bg-emerald-500/25 active:scale-[0.98]"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>Önizle</span>
            </button>
          )}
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
                <span>
                  {isGeneratingAiHtml
                    ? 'AI HTML Üretiliyor...'
                    : isSavingHtml
                      ? 'HTML Kaydediliyor...'
                      : '1080p Render Ediliyor...'}
                </span>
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
