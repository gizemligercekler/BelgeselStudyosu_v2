import type {
  CulturalMotifId,
  CulturalMotifMeta,
  MotionThemeId,
  MotionThemePalette,
} from '../../server/motionThemes';
export type { CulturalMotifId, CulturalMotifMeta, MotionThemeId, MotionThemePalette };
export {
  CULTURAL_MOTIFS,
  CULTURAL_MOTIF_IDS,
  DEFAULT_CULTURAL_MOTIF_ID,
  DEFAULT_MOTION_THEME_ID,
  MOTION_THEMES,
  MOTION_THEME_IDS,
  isValidCulturalMotifId,
  isValidMotionThemeId,
  normalizeCulturalMotifOrUndefined,
  resolveCulturalMotif,
  resolveMotionTheme,
  suggestMotionThemeForProject,
} from '../../server/motionThemes';

export type WizardStep = 1 | 2 | 3;
export type ZoomDirection = 'uzaklas' | 'yakinlas';

export type SceneMediaType =
  | 'motion_graphic'
  | 'ai_video'
  | 'stock_video'
  | 'ai_image'
  | 'stock_image';

export const ALL_SCENE_MEDIA_TYPES: readonly SceneMediaType[] = [
  'motion_graphic',
  'ai_video',
  'stock_video',
  'ai_image',
  'stock_image',
] as const;

export const STATIC_SCENE_MEDIA_TYPES: readonly SceneMediaType[] = [
  'ai_image',
  'stock_image',
] as const;

export type CameraMotionType =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'pan_zoom_diag'
  | 'zoom_breathe'
  | 'orbit_drift'
  | 'zoom_then_pan_right'
  | 'pan_left_then_zoom_in'
  | 'zoom_out_then_pan_left'
  | 'tilt_up_then_zoom';

export type VideoFitMode = 'trim' | 'slow_mo' | 'loop' | 'hold_zoom';
export type SceneAssetStatus = 'pending' | 'ready' | 'error';

export interface SceneVideoClip {
  path: string;
  trimStartSec?: number;
  durationSec?: number;
  speed?: number;
  source?: StockMediaSource;
  sourceId?: string;
  sourceFile?: string;
  downloadUrl?: string;
}

export type BuiltinMotionTemplate =
  | 'highlighter_doc'
  | 'data_chart'
  | 'timeline_bar'
  | 'route_map'
  | 'empire_map'
  | 'cinematic_scene'
  | 'annotated_photo'
  | 'parallax_stage'
  | 'split_compare'
  | 'living_photo'
  | 'brand_intro'
  | 'brand_outro';

export type CinemaActorType =
  | 'bird_flock'
  | 'walking_caravan'
  | 'sailing_ship'
  | 'aircraft_route'
  | 'running_animals'
  | 'torch_fire'
  | 'monument_rise'
  | 'atmosphere';

export interface CinemaActorConfig {
  type: CinemaActorType;
  count?: number;
  x?: number;
  y?: number;
  direction?: 1 | -1 | 'left' | 'right';
  scale?: number;
  speed?: number;
  color?: string;
  soaring?: boolean;
  style?: string;
  species?: 'gazelle' | 'horse' | 'wolf' | 'bull';
  mode?: 'god_rays' | 'clouds' | 'mist' | 'water_shimmer' | 'starfall';
  wind?: number;
  intensity?: number;
  emberCount?: number;
  duration?: number;
  opacity?: number;
}

export type LivingPhotoLightingTone = 'golden' | 'warm' | 'cool' | 'neutral';
export type LivingPhotoBadgePosition = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'hidden';

export type ParallaxAtmosphere = 'dust_rays' | 'embers' | 'mist' | 'stars';

export interface AnnotatedPhotoCallout {
  x: number;
  y: number;
  label: string;
  detail?: string;
}

export type CinematicSceneTheme =
  | 'eden_paradise'
  | 'sacred_temple'
  | 'cosmos_stars'
  | 'ancient_desert'
  | 'evolution_tree';

export interface SceneMotionSpec {
  template: string;
  renderedPath?: string;
  customHtmlPath?: string;
  inlineHtml?: string;
  data?: Record<string, unknown>;
}

export interface SfxEvent {
  id: string;
  atSec: number;
  file: string;
  volumeDb: number;
  label?: string;
}

export interface SfxLibraryCategoryMeta {
  id: string;
  labelTr: string;
  descriptionTr: string;
  keywordsTr: string[];
  keywordsEn: string[];
  actorTriggers: string[];
  defaultDb: number;
  maxDurationSec: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface SfxLibraryFileItem {
  name: string;
  path: string;
  durationSec: number;
  sizeBytes?: number;
  url?: string;
}

export interface SfxLibraryCategoryStatus extends SfxLibraryCategoryMeta {
  files: SfxLibraryFileItem[];
  ready: boolean;
}

export interface SfxLibraryStatusResponse {
  ok: boolean;
  totalCategories: number;
  readyCategories: number;
  totalFiles: number;
  categories: SfxLibraryCategoryStatus[];
  ambienceStatus?: AmbienceStatusResponse;
  /** v5.0.8: sfx-library/user_sfx_defaults.json kalıcı varsayılan dB haritası */
  userDefaults?: Record<string, number>;
}

export type VideoEncoderMode = 'auto' | 'cpu';

export interface AnimationFingerprintParts {
  theme: string;
  spec: string;
  backdrop: string;
  html: string;
  engine: string;
  duration: string;
}

export interface SceneAnimationFingerprintStatus {
  sceneIndex: number;
  sceneId: string;
  orderNumber: number;
  cleanTitle: string;
  template: string;
  renderedPath: string | null;
  fingerprint: string;
  storedFingerprint: string | null;
  parts: AnimationFingerprintParts;
  needsRefresh: boolean;
  reasonsTr: string[];
  renderedAt?: string | null;
}

export interface ProjectAnimationsFingerprintResponse {
  ok: boolean;
  projectSlug: string;
  total: number;
  changedCount: number;
  upToDateCount: number;
  scenes: SceneAnimationFingerprintStatus[];
}

export type AtmosphereFxMode = 'off' | 'subtle' | 'vivid';

export type AtmosphereFxProfile =
  | 'lightning'
  | 'rain'
  | 'smoke'
  | 'embers'
  | 'mist_wind'
  | 'god_rays';

export const ATMOSPHERE_FX_PROFILES: readonly AtmosphereFxProfile[] = [
  'lightning',
  'rain',
  'smoke',
  'embers',
  'mist_wind',
  'god_rays',
] as const;

export const MAX_SCENE_VISUAL_FX = 3;

export type AtmosphereFxOverride =
  | 'auto'
  | 'none'
  | AtmosphereFxProfile;

export type AmbienceProfileId =
  | 'fire'
  | 'sea'
  | 'river'
  | 'storm'
  | 'wind'
  | 'temple'
  | 'crowd';

export interface AmbienceProfileStatus {
  id: AmbienceProfileId;
  labelTr: string;
  exampleFilename: string;
  ready: boolean;
  fileCount: number;
  primaryFile: string | null;
  source: 'ambience' | 'sfx-library' | null;
}

export type MicroSfxCategoryId = 'chapter' | 'infographic' | 'cta' | 'reveal';

export interface MicroSfxCategoryStatus {
  ready: boolean;
  file: string | null;
  labelTr: string;
}

export interface MicroSfxStatusResponse {
  readyCount: number;
  totalCategories: number;
  categories: Record<MicroSfxCategoryId, MicroSfxCategoryStatus>;
}

export interface AmbienceStatusResponse {
  ok: boolean;
  ambienceDir: string;
  readyCount: number;
  totalProfiles: number;
  profiles: AmbienceProfileStatus[];
  microSfx?: MicroSfxStatusResponse;
}

export interface RealSfxEvent {
  sceneIndex: number;
  orderNumber?: number;
  categoryId: string;
  categoryLabelTr?: string;
  filePath: string;
  fileName?: string;
  /** v5.0.7: sfx-library/ içi göreli yol (ör. ambience/fire.mp3 veya events/thunder.mp3) */
  relPath?: string;
  /** v5.0.7: Tarayıcıda doğrudan dinleme için güvenli /api/sfx-preview?path=... URL'i */
  previewUrl?: string;
  startSec: number;
  durationSec: number;
  volumeDb: number;
  fadeInSec: number;
  fadeOutSec: number;
  reasonTr: string;
}

export interface RealSfxConfig {
  enabled: boolean;
  masterDb: number;
  events: RealSfxEvent[];
}

export interface BrandMusicTrackInfo {
  filename: string;
  path: string;
  durationSec: number;
  sizeBytes: number;
  url: string;
}

export type BrandIntroPlacement = 'after_hook' | 'start';
export type ChapterPauseSec = 0 | 2 | 3 | 4 | 5;

export type {
  VisualMoodPreset,
  SceneLightingMood,
} from '../utils/visualMood';
import type {
  VisualMoodPreset,
  SceneLightingMood,
} from '../utils/visualMood';

export interface BrandPackagingConfig {
  /** v5.2.6: Proje bazlı kanal adı (YouTube CTA ve marka paketinde %100 WYSIWYG kullanılır) */
  channelName?: string;
  introEnabled: boolean;
  introSec: number;
  introPlacement?: BrandIntroPlacement;
  chapterPauseSec?: number;
  introVideoPath?: string | null;
  outroEnabled: boolean;
  outroSec: number;
  outroVideoPath?: string | null;
  outroTitle?: string;
  outroSubtitle?: string;
  musicEnabled: boolean;
  musicTracks: string[];
  musicDuckDb: number;
  musicIntroFullDb?: number;
  musicFadeDownSec?: number;
  musicFadeUpSec?: number;
  musicOutroFadeOutSec?: number;
  youtubeCtaEnabled?: boolean;
  motionThemeId?: MotionThemeId;
  /** v4.9.9: Proje bazlı 6 sinematik color grading teması (varsayılan: 'neutral', proje-izole brand_config.json) */
  visualMoodPreset?: VisualMoodPreset;
  /** v5.0.1: Proje bazlı kültürel mimari motif ('classic' | 'mesopotamian' | 'islamic_arabesque' | 'levant_hebraic') */
  culturalMotif?: CulturalMotifId;
}

export const DEFAULT_BRAND_PACKAGING: BrandPackagingConfig = {
  introEnabled: false,
  introSec: 5,
  introPlacement: 'after_hook',
  chapterPauseSec: 3,
  introVideoPath: null,
  outroEnabled: false,
  outroSec: 10,
  outroVideoPath: null,
  outroTitle: 'İzlediğiniz için teşekkürler',
  outroSubtitle: 'Yeni bölümler için abone olmayı unutmayın',
  musicEnabled: false,
  musicTracks: [],
  musicDuckDb: -24,
  musicIntroFullDb: -1.5,
  musicFadeDownSec: 1.3,
  musicFadeUpSec: 1.5,
  musicOutroFadeOutSec: 2.5,
};

export const DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC = 2.2;

export function clampChapterSilenceThresholdSec(val: unknown): number {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  }
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  return Number(Math.max(1.0, Math.min(4.0, n)).toFixed(2));
}

/** v5.0.3: Kinetik & Seçme altyazı kulak-senkron ince ayarı (Deepgram ön-tetik + MP3 23ms dengesi) */
export const DEFAULT_SUBTITLE_SYNC_OFFSET_SEC = 0.22;
export const MIN_SUBTITLE_SYNC_OFFSET_SEC = -0.6;
export const MAX_SUBTITLE_SYNC_OFFSET_SEC = 0.6;
export const SUBTITLE_SYNC_OFFSET_STEP_SEC = 0.05;

export function clampSubtitleSyncOffsetSec(val: unknown): number {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  }
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  const clamped = Number(
    Math.max(MIN_SUBTITLE_SYNC_OFFSET_SEC, Math.min(MAX_SUBTITLE_SYNC_OFFSET_SEC, n)).toFixed(2)
  );
  return Object.is(clamped, -0) ? 0 : clamped;
}

export interface StudioDefaults {
  kineticSubtitleMode: KineticSubtitleMode;
  subtitleSyncOffsetSec?: number;
  chaptersEnabled: boolean;
  ambientAudioEnabled: boolean;
  syntheticSfxEnabled: boolean;
  realSfxEnabled: boolean;
  realSfxMasterDb: number;
  brandIntroEnabled: boolean;
  brandIntroSec: number;
  brandIntroPlacement?: BrandIntroPlacement;
  chapterPauseSec?: number;
  chapterSilenceThresholdSec?: number;
  brandOutroEnabled: boolean;
  brandOutroSec: number;
  brandMusicEnabled: boolean;
  brandMusicDuckDb: number;
  youtubeCtaEnabled: boolean;
  atmosphereFxMode?: AtmosphereFxMode;
  ambienceAudioEnabled?: boolean;
  enableMicroSfx?: boolean;
  zoomRate: number; // percent per second (0.25 => 0.25%/sn <=> 0.0025 decimal/sn)
  playerVolume: number; // 0..1
  playerMuted: boolean;
  burnSubtitles?: boolean;
  subtitleSourceMode?: SubtitleSourceMode;
  aiVideoAudioVolumeDb?: number;
  sfxVolumeDb?: number;
  brandOutroTitle?: string;
  brandOutroSubtitle?: string;
  channelName?: string;
  ctaFarewellText?: string;
  llmProvider?: LlmProviderMode;
  alignmentModel?: string;
  customLlmBaseUrl?: string;
  customLlmModel?: string;
  allowFlashFallback?: boolean;
  videoEncoderMode?: VideoEncoderMode;
  updatedAt?: string;
}

export const DEFAULT_STUDIO_DEFAULTS: StudioDefaults = {
  kineticSubtitleMode: 'highlights',
  subtitleSyncOffsetSec: DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  chaptersEnabled: true,
  ambientAudioEnabled: true,
  syntheticSfxEnabled: false,
  realSfxEnabled: true,
  realSfxMasterDb: -14,
  brandIntroEnabled: true,
  brandIntroSec: 5,
  brandIntroPlacement: 'after_hook',
  chapterPauseSec: 3,
  chapterSilenceThresholdSec: DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC,
  brandOutroEnabled: true,
  brandOutroSec: 10,
  brandMusicEnabled: true,
  brandMusicDuckDb: -24,
  youtubeCtaEnabled: true,
  atmosphereFxMode: 'subtle',
  ambienceAudioEnabled: true,
  enableMicroSfx: true,
  zoomRate: 0.65,
  playerVolume: 1.0,
  playerMuted: false,
  allowFlashFallback: true,
};

export type StudioAutomationMode = 'auto' | 'manual';

export type SceneMediaRatios = Record<SceneMediaType, number>;

export interface StudioFlowSettings {
  automationMode: StudioAutomationMode;
  sceneRatios: SceneMediaRatios;
  customHtmlRatioPct?: number; // 0 | 20 | 40 | 70 (default 20)
  enforceHookDynamicWindow: boolean;
  hookDynamicWindowSec: number;
  maxStaticImageSec: number;
  maxConsecutiveStatic: number;
  transitionDurationSec: number;
  /** v4.8.4: Bölüm arası sessizlik çapası algılama eşiği (1.00–4.00 sn, varsayılan 2.20) */
  chapterSilenceThresholdSec?: number;
  enableSfx: boolean;
  sfxVolumeDb: number;
  enableRealSfx?: boolean;
  realSfxMasterDb?: number;
  enableAiVideoAudio: boolean;
  aiVideoAudioVolumeDb: number;
  preferLocalLibrary: boolean;
  aiMediaCuratorEnabled: boolean;
  pexelsApiKey: string;
  pixabayApiKey: string;
}

export const DEFAULT_MEDIA_MIX: Record<SceneMediaType, number> = {
  motion_graphic: 35,
  ai_image: 30,
  ai_video: 10,
  stock_video: 15,
  stock_image: 10,
};

export const DEFAULT_STUDIO_FLOW_SETTINGS: StudioFlowSettings = {
  automationMode: 'auto',
  sceneRatios: { ...DEFAULT_MEDIA_MIX },
  customHtmlRatioPct: 20,
  enforceHookDynamicWindow: true,
  hookDynamicWindowSec: 120,
  maxStaticImageSec: 18,
  maxConsecutiveStatic: 1,
  transitionDurationSec: 1.0,
  chapterSilenceThresholdSec: DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC,
  enableSfx: false,
  sfxVolumeDb: -20,
  enableRealSfx: true,
  realSfxMasterDb: -14,
  enableAiVideoAudio: false,
  aiVideoAudioVolumeDb: -22,
  preferLocalLibrary: true,
  aiMediaCuratorEnabled: true,
  pexelsApiKey: '',
  pixabayApiKey: '',
};

export type EditorialRuleCode =
  | 'hook_static_image'
  | 'consecutive_static'
  | 'static_duration_exceeded'
  | 'dynamic_duration_exceeded';

export interface EditorialRuleWarning {
  code: EditorialRuleCode;
  severity: 'warning' | 'error';
  sceneIndex: number;
  orderNumber: number;
  message: string;
}

export interface EditorialValidationReport {
  isValid: boolean;
  warnings: EditorialRuleWarning[];
  totalScenes: number;
  totalDurationSec: number;
  countsByMediaType: Record<SceneMediaType, number>;
  durationByMediaTypeSec: Record<SceneMediaType, number>;
  actualRatiosByCount: Record<SceneMediaType, number>;
  actualRatiosByDuration: Record<SceneMediaType, number>;
}

export interface UploadedImage {
  id: string;
  orderNumber: number;
  filename: string;
  cleanTitle: string;
  objectUrl: string;
  file?: File;
}

export interface TranscriptWord {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
  words?: TranscriptWord[];
}

export type KineticSubtitleMode = 'off' | 'highlights' | 'all';
export type KineticSubtitleSceneOverride = 'auto' | 'force_on' | 'force_off';
/** Maps deterministic kinetic highlight candidate keys -> explicit user enabled/disabled override */
export type KineticHighlightSelectionMap = Record<string, boolean>;

export interface TimingPlanEntry {
  orderNumber: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export type StockMediaSource = 'local' | 'pexels' | 'pixabay' | 'wikimedia';
export type StockMediaKind = 'video' | 'image';

export interface StockMediaCandidate {
  id: string;
  source: StockMediaSource;
  mediaKind: StockMediaKind;
  title: string;
  thumbnailUrl: string;
  previewUrl: string;
  downloadUrl: string;
  width: number;
  height: number;
  durationSec?: number;
  author: string;
  license: string;
  filename?: string;
  cleanName?: string;
}

export interface SceneUsedCandidateMeta {
  id: string;
  source: StockMediaSource;
  title?: string;
  author?: string;
  license?: string;
  filename?: string;
  downloadUrl?: string;
}

export type EffectsConfidence = 'high' | 'medium' | 'low';

export interface GeneratedScenePlanItem extends TimingPlanEntry {
  era: string;
  imagePrompt: string;
  mediaType?: SceneMediaType;
  cameraMotion?: CameraMotionType;
  stockQueries?: string[];
  motionSpec?: SceneMotionSpec;
  effectsConfidence?: EffectsConfidence;
  plannedVisualFx?: AtmosphereFxProfile[];
  plannedSfx?: string[];
  startSegIdx?: number;
  endSegIdx?: number;
  transcriptSnippet?: string;
  isFallbackSplit?: boolean;
  warningNote?: string;
}

export type DialogueSubtitleKind = 'diyalog' | 'ayet' | 'alinti';

export interface DialogueSubtitleEntry {
  id: string;
  startSec: number;
  endSec: number;
  source: string; // e.g. "Kral", "Rahip", "Kur'an Ayeti", "Tevrat", "İncil"
  text: string;
  kind: DialogueSubtitleKind;
}

export type SubtitleFontFamily =
  | 'Arial'
  | 'Georgia'
  | 'Times New Roman'
  | 'Trebuchet MS'
  | 'Verdana'
  | 'Calibri'
  | 'Segoe UI';

export type SubtitleBgMode = 'box' | 'outline' | 'none';
export type SubtitlePosition = 'bottom' | 'lower_mid' | 'center';
export type SubtitleSourceMode = 'selective' | 'full';

export interface SubtitleStyleConfig {
  fontName: SubtitleFontFamily;
  fontSize: number; // ASS logical font size at 1080p (16..34)
  bold: boolean;
  italic: boolean;
  textColor: string; // Hex color e.g. #FFFFFF
  backgroundMode: SubtitleBgMode;
  backgroundColor: string; // Hex color e.g. #000000
  backgroundOpacity: number; // 0..100
  outlineWidth: number; // 0..4
  position: SubtitlePosition;
  includeSourcePrefix: boolean; // Prepends "Kaynak: " before subtitle line
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyleConfig = {
  fontName: 'Georgia',
  fontSize: 22,
  bold: false,
  italic: false,
  textColor: '#FEF3C7',
  backgroundMode: 'box',
  backgroundColor: '#000000',
  backgroundOpacity: 72,
  outlineWidth: 2,
  position: 'bottom',
  includeSourcePrefix: true,
};

export interface ChapterTitleEntry {
  id: string;
  startSec: number; // Exact chapter transition timestamp in seconds
  durationSec: number; // Total visible duration including fade-in & fade-out (e.g. 5.0s)
  title: string; // Main chapter title (e.g. "Babil'in Yükselişi")
  eyebrow?: string; // Optional short eyebrow label (e.g. "BÖLÜM 1" or "M.Ö. 605")
}

export type ChapterTitleVariant =
  | 'sol_serit'
  | 'alt_cizgi'
  | 'etiket_rozet'
  | 'sinematik_cerceve'
  | 'minimal_saf'
  | 'vurgulu_blok';

export interface ChapterTitleStyleConfig {
  variant: ChapterTitleVariant;
  fontName: SubtitleFontFamily;
  fontSize: number; // Logical px at 1080p (22..44)
  bold: boolean;
  italic: boolean;
  textColor: string; // Hex color
  accentColor: string; // Eyebrow / accent bar / badge color
  backgroundColor: string; // Box fill hex color
  backgroundOpacity: number; // 0..100
  fadeInMs: number; // Fade-in (ortaya çıkış) duration in ms (150..950ms, strictly < 1s)
  fadeOutMs: number; // Fade-out (kaybolma) duration in ms (150..950ms, strictly < 1s)
  fadeMs?: number; // Legacy fallback from earlier saved prefs
  defaultDurationSec: number; // Default on-screen duration (3..15s, default 7s)
}

export const DEFAULT_CHAPTER_TITLE_STYLE: ChapterTitleStyleConfig = {
  variant: 'sol_serit',
  fontName: 'Georgia',
  fontSize: 32,
  bold: true,
  italic: false,
  textColor: '#FEF3C7',
  accentColor: '#D99B26',
  backgroundColor: '#0B0F17',
  backgroundOpacity: 82,
  fadeInMs: 550,
  fadeOutMs: 650,
  fadeMs: 600,
  defaultDurationSec: 7,
};

export interface TimelineScene {
  id: string;
  orderNumber: number;
  filename: string;
  cleanTitle: string;
  startSec: number;
  endSec: number;
  durationSec: number; // D_i = endSec - startSec
  renderDurationSec: number; // L_i = D_i + 1.0 (for i < N - 1), D_{N-1} for last clip
  zoomDirection: ZoomDirection;
  startScale: number; // Exact scale at t = 0 of clip L_i
  endScale: number; // Exact scale at t = L_i of clip
  matchedExcerpt: string;
  // v2 Hybrid Documentary Studio fields (all optional for full v1 compatibility)
  mediaType?: SceneMediaType; // Defaults to 'ai_image' when omitted
  cameraMotion?: CameraMotionType; // 7 sub-pixel motions for ai_image / stock_image
  videoClips?: SceneVideoClip[];
  videoFitMode?: VideoFitMode;
  motionSpec?: SceneMotionSpec;
  stockQueries?: string[];
  status?: SceneAssetStatus;
  era?: string;
  imagePrompt?: string;
  startSegIdx?: number;
  endSegIdx?: number;
  transcriptSnippet?: string;
  /** Infinite-loop protection: true once Autopilot already checked 2nd/3rd clip budget and no additional clip was available */
  clipBudgetChecked?: boolean;
  /** Optional per-scene override for kinetic documentary subtitles */
  kineticSubtitleOverride?: KineticSubtitleSceneOverride;
  /** Provenance of stock/local candidates assigned to this scene (v4.1-A project-wide duplicate shield) */
  candidatesUsed?: SceneUsedCandidateMeta[];
  /** Optional explicit atmosphere tag override (fire|sea|river|storm|wind|temple|crowd|none) */
  atmosphereTag?: string;
  /** v5.0.9: Per-scene WYSIWYG Atmosfer VFX manual override ('auto' | 'none' | 6 cinema profiles) */
  atmosphereFxOverride?: AtmosphereFxOverride;
  /** v5.1.4: Aynı sahnede eşzamanlı üst üste bindirilebilen çoklu görsel efekt katmanları (maks. 3) */
  atmosphereFxLayers?: AtmosphereFxProfile[];
  /** v5.2.3: Sahne efektlerinin %100 kesinlik güven seviyesi ('high' dışındakiler otomatik temizlenir) */
  effectsConfidence?: EffectsConfidence;
  /** v5.2.0: Sahne planlayıcısı/küratörün açıkça planladığı görsel efektler */
  plannedVisualFx?: AtmosphereFxProfile[];
  /** v5.2.0: Sahne planlayıcısı/küratörün açıkça planladığı gerçek ses efektleri */
  plannedSfx?: string[];
  /** Canonical image path synced with `filename` for ai_image / stock_image scenes */
  imagePath?: string;
  /** Legacy/secondary path aliases explicitly cleared on media replacement to prevent ghost images */
  aiImagePath?: string;
  localPath?: string;
  mediaPath?: string;
  assetPath?: string;
  /** Hydrated disk-sync preview metadata from /api/projects/:slug/load-timeline */
  previewUrl?: string | null;
  clipPreviewUrls?: string[];
  existsOnDisk?: boolean;
  /** v4.7.7: true ise bu sahnede otomatik Event-SFX / Micro-SFX çalınmaz */
  muteAutoSfx?: boolean;
  /** v5.0.0: true ise kullanıcı SFX'i elle belirledi/susturdu; oto-SFX ve oto-iyileştirme bu sahneyi asla ezmez */
  sfxLocked?: boolean;
  /** v4.7.7: sfx-library/ içi göreli yol ile sahneye özel gerçek SFX ataması */
  customSfx?: SceneCustomSfxConfig | null;
  /** v5.1.2: Aynı sahnede Katman 1'in (customSfx veya Oto SFX) üstüne eklenen eşzamanlı SFX katmanları (maks. 3) */
  extraSfx?: SceneCustomSfxConfig[];
  /** v4.8.1: Sahne SFX ses seviyesi (-30..-4 dB; hem customSfx hem otomatik Event-SFX için) */
  sfxVolumeDb?: number | null;
  /** v4.8.4: Motion arka plan görseli diskteki animasyon MP4'ten en az 1 sn daha yeniyse true */
  staleMotionBackdrop?: boolean;
  /** v4.9.9: Sahne bazlı duygu ışığı ('auto' | 'none' | 'tragic_dim' | 'dark_ominous' | 'divine_glow' | 'sepia_memory') */
  lightingMood?: SceneLightingMood;
}

export const MAX_SCENE_EXTRA_SFX = 3;

export interface SceneCustomSfxConfig {
  path: string;
  label?: string;
  volumeDb?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface SfxLibraryEntryItem {
  relPath: string;
  name: string;
  category: string;
  sizeBytes?: number;
}

export interface AutoSfxPlanPreviewItem {
  sceneIndex: number;
  sceneId?: string;
  orderNumber: number;
  kind: 'event_sfx' | 'micro_sfx' | 'none';
  concept?: string;
  labelTr?: string;
  relPath?: string;
  fileName?: string;
  matchedTerm?: string;
  defaultVolumeDb?: number;
  blockedByDepictionShield?: boolean;
  blockedReason?: string;
}

export type DeepgramModel = 'nova-3' | 'nova-2';
export type LlmProviderMode =
  | 'gemini'
  | 'custom_openai'
  | 'custom_with_gemini_fallback'
  | 'gemini_with_custom_fallback';

export interface EditorSettings {
  deepgramApiKey: string; // Optional Deepgram API key override (console.deepgram.com)
  deepgramModel: DeepgramModel; // Deepgram Pre-Recorded Audio model ('nova-3' | 'nova-2')
  alignmentModel: string; // Semantic image-to-transcript alignment model, default 'gemini-4-hydrogen'
  customApiKey: string; // Optional Gemini API key override for image alignment
  llmProvider?: LlmProviderMode; // 'gemini' | 'custom_openai' | 'custom_with_gemini_fallback'
  customLlmBaseUrl?: string; // e.g. https://xxxx.trycloudflare.com or http://127.0.0.1:11434
  customLlmModel?: string; // e.g. qwen3:30b-a3b-instruct-2507-q4_K_M, gemma3:27b, qwen3:14b
  customLlmApiKey?: string; // Optional Bearer token for OpenAI-compatible server
  allowFlashFallback?: boolean; // v5.2.18: Default true (Hydrogen -> Helium -> gemini-3.8-flash -> Colab qwen4:latest)
}

export function formatActiveLlmLabel(settings?: Partial<EditorSettings>): string {
  const provider = settings?.llmProvider || 'gemini';
  const customModel = (settings?.customLlmModel || '').trim();
  const customUrl = (settings?.customLlmBaseUrl || '').trim();
  const rawGeminiModel = (settings?.alignmentModel || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
  const geminiModel = /flash-lite/i.test(rawGeminiModel) ? 'gemini-4-hydrogen' : rawGeminiModel;
  const allowFlashFallback = settings?.allowFlashFallback !== false;

  if (provider === 'custom_openai') {
    if (customModel) return `Colab · ${customModel}`;
    return customUrl ? 'Colab · Özel Sunucu' : 'Colab (Ayarlanmadı)';
  }
  if (provider === 'custom_with_gemini_fallback') {
    if (customModel && customUrl) return `Colab · ${customModel} (+Gemini)`;
    return `${geminiModel} (Colab Yedekli)`;
  }

  const routeSteps: string[] = [];
  const pushUnique = (model: string) => {
    if (!model || routeSteps.includes(model)) return;
    routeSteps.push(model);
  };

  if (!allowFlashFallback && /flash/i.test(geminiModel)) {
    pushUnique('gemini-4-hydrogen');
  } else {
    pushUnique(geminiModel);
  }
  pushUnique('gemini-4-hydrogen');
  pushUnique('gemini-4-helium');
  if (allowFlashFallback) {
    pushUnique('gemini-3.8-flash');
  }
  if (provider === 'gemini_with_custom_fallback') {
    routeSteps.push(customModel ? `Colab (${customModel})` : 'Colab');
  }
  return routeSteps.join(' → ');
}

export interface ZoomSpeedPreset {
  id: string;
  label: string;
  speedPerSec: number; // decimal per second, e.g. 0.0025 = 0.25%/sn
  pctLabel: string;
}

export const ZOOM_SPEED_PRESETS: ZoomSpeedPreset[] = [
  { id: 'calm', label: 'Sakin Sinematik', speedPerSec: 0.006, pctLabel: '%0.60/sn' },
  { id: 'cinematic', label: 'Sinematik', speedPerSec: 0.0065, pctLabel: '%0.65/sn' },
  { id: 'lively', label: 'Canlı', speedPerSec: 0.008, pctLabel: '%0.80/sn' },
  { id: 'dynamic', label: 'Dinamik', speedPerSec: 0.01, pctLabel: '%1.00/sn' },
  { id: 'dramatic', label: 'Dramatik', speedPerSec: 0.012, pctLabel: '%1.20/sn' },
];

export const DEFAULT_ZOOM_SPEED_PER_SEC = 0.0065; // v4.9.5 Sinematik %0.65/sn (10 sn'de %6.5)
export const MIN_EFFECTIVE_ZOOM_SPEED_PER_SEC = 0.006;
export const MAX_EFFECTIVE_ZOOM_SPEED_PER_SEC = 0.012;
export const FIXED_DISSOLVE_SEC = 1.0;
export const MIN_SCENE_DURATION_SEC = 2.0;

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  deepgramApiKey: '',
  deepgramModel: 'nova-3',
  alignmentModel: 'gemini-4-hydrogen',
  customApiKey: '',
  llmProvider: 'gemini',
  customLlmBaseUrl: '',
  customLlmModel: '',
  customLlmApiKey: '',
  allowFlashFallback: true,
};

export interface PlanPreferences {
  maxSceneSec: number;
  targetScenesChoice: number;
  styleDirection: string;
}

export const DEFAULT_PLAN_PREFERENCES: PlanPreferences = {
  maxSceneSec: 60,
  targetScenesChoice: 0,
  styleDirection: '',
};

export interface PersistedUserPreferences {
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  kineticSubtitleMode?: KineticSubtitleMode;
  subtitleSyncOffsetSec?: number;
  subtitleSourceMode: SubtitleSourceMode;
  subtitleStyle: SubtitleStyleConfig;
  burnChapterTitles: boolean;
  chapterTitleStyle: ChapterTitleStyleConfig;
  settings: EditorSettings;
  planPrefs: PlanPreferences;
  studioFlow?: StudioFlowSettings;
  playerVolume?: number;
  playerMuted?: boolean;
  chapterPauseSec?: ChapterPauseSec;
  atmosphereFxMode?: AtmosphereFxMode;
  brandIntroPlacement?: BrandIntroPlacement;
  ambienceAudioEnabled?: boolean;
  enableMicroSfx?: boolean;
}

export interface PersistedSession {
  projectSlug?: string;
  audioFileName: string;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  kineticSubtitleMode?: KineticSubtitleMode;
  kineticHighlightSelection?: KineticHighlightSelectionMap;
  subtitleSyncOffsetSec?: number;
  subtitleSourceMode?: SubtitleSourceMode;
  subtitleStyle?: SubtitleStyleConfig;
  selectiveSubtitles?: DialogueSubtitleEntry[];
  selectiveSrtFileName?: string;
  burnChapterTitles?: boolean;
  chapterTitleStyle?: ChapterTitleStyleConfig;
  chapterTitles?: ChapterTitleEntry[];
  chapterTitlesFileName?: string;
  alignmentModelUsed: string;
  transcriptSegments: TranscriptSegment[];
  scenes: TimelineScene[];
  sfxTrack?: SfxEvent[];
  /** v5.2.3: Kullanıcının dakika ve ekran koordinatına göre konumlandırdığı YouTube etkileşim kartları */
  youtubeCtaPlacements?: YoutubeCtaPlacement[];
  motionThemeId?: MotionThemeId;
  visualMoodPreset?: VisualMoodPreset;
  culturalMotif?: CulturalMotifId;
  settings: EditorSettings;
}

// ---------------------------------------------------------------------------
// v5.2.3: Diversified & Positionable YouTube Engagement Animations
// ---------------------------------------------------------------------------
export type YoutubeCtaVariantId =
  | 'subscribe_bell'
  | 'like_support'
  | 'comment_question'
  | 'triple_engage'
  | 'archive_series'
  | 'minimal_badge'
  | 'subscribe_like_pair'
  | 'like_comment_pair'
  | 'hype_subscribe_bar'
  | 'share_save_card';

export type YoutubeCtaAnchor =
  | 'top_left'
  | 'top_center'
  | 'top_right'
  | 'middle_left'
  | 'center'
  | 'middle_right'
  | 'bottom_left'
  | 'bottom_center'
  | 'bottom_right'
  | 'custom';

export interface YoutubeCtaPlacement {
  id: string;
  variantId: YoutubeCtaVariantId;
  label?: string;
  startSec: number;
  durationSec: number;
  anchor: YoutubeCtaAnchor;
  customXPercent?: number;
  customYPercent?: number;
  customTitle?: string;
  customSubtitle?: string;
  scale?: number;
  playClickSfx?: boolean;
}

// ---------------------------------------------------------------------------
// v4.2-D: AI Forensic Quality Auditor Types
// ---------------------------------------------------------------------------
export type QualityAuditSeverity = 'critical' | 'high' | 'warning';

export type QualityAuditCategory =
  | 'anachronism'
  | 'iconography'
  | 'turkish_text'
  | 'visual_defect'
  | 'weak_match'
  | 'low_relevance'
  | 'stale_animation'
  | 'missing_media'
  | 'duplicate_media';

export type QualityAuditScope = 'all' | 'custom_and_ai' | 'selected';

export interface TimelineEraAnchor {
  label: string;
  era: string;
  region: string;
  allowedArchitecture: string[];
  allowedGarments: string[];
}

export interface EraAnchorSheet {
  genre: string;
  era: string;
  region: string;
  allowedGarments: string[];
  allowedArchitecture: string[];
  allowedProps: string[];
  forbiddenAnachronisms: string[];
  iconographyRules: string[];
  ambientPalette: string[];
  timelineEras?: TimelineEraAnchor[];
  generatedAt?: string;
  modelUsed?: string;
}

export interface QualityAuditIssue {
  id: string;
  sceneIndex: number;
  orderNumber?: number;
  sceneTitle?: string;
  severity: QualityAuditSeverity;
  category: QualityAuditCategory;
  message?: string;
  description?: string;
  visualObservation: string;
  evidence: string;
  fixHint: string;
  source: 'local' | 'local_html' | 'deterministic' | 'vision';
  sceneEffectiveEra?: string;
  issueCode?: string;
  suggestedSec?: number;
  currentCutSec?: number;
  chapterTitle?: string;
  dismissed?: boolean;
}

export interface QualityAuditSkippedScene {
  sceneIndex: number;
  orderNumber?: number;
  reason: string;
}

export interface QualityAuditStats {
  totalScenes: number;
  auditedScenes: number;
  skippedScenes: number;
  criticalCount: number;
  warningCount: number;
  dismissedCount: number;
}

export interface RenderedOutputMp4TransitionBoundary {
  timeSec: number;
  label: string;
  fromSceneNum?: number;
  toSceneNum?: number;
  isIntroBoundary?: boolean;
  isChapterBoundary?: boolean;
}

export interface RenderedOutputMp4BlackSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
  kind?: 'transition_black_dip' | 'severe_midclip_blackout' | 'flat_dead_frame';
  timecodeMmSs?: string;
  boundaryLabel?: string;
  nearestBoundarySec?: number;
  meanYavg?: number;
}

export interface RenderedOutputMp4CheckItem {
  id: 'av_sync' | 'loudness_lufs' | 'true_peak' | 'black_frames' | 'dead_frames' | 'pause_budget';
  labelTr: string;
  status: 'ok' | 'warn' | 'fail' | 'skipped';
  detailTr: string;
}

export interface RenderedOutputMp4Audit {
  status: 'ok' | 'warn' | 'fail' | 'skipped';
  reason?: string;
  filePath?: string;
  fileName?: string;
  fileSizeBytes?: number;
  videoDurationSec?: number;
  audioDurationSec?: number;
  avDriftSec?: number;
  integratedLufs?: number | null;
  truePeakDbtp?: number | null;
  blackSegments?: RenderedOutputMp4BlackSegment[];
  transitionBlackDips?: RenderedOutputMp4BlackSegment[];
  severeMidClipBlackouts?: RenderedOutputMp4BlackSegment[];
  flatDeadSegments?: RenderedOutputMp4BlackSegment[];
  transitionBoundariesSec?: RenderedOutputMp4TransitionBoundary[];
  sourceAudioFile?: string;
  sourceAudioDurationSec?: number;
  expectedIntroPauseSec?: number;
  expectedChapterPauseSec?: number;
  expectedOutroPauseSec?: number;
  expectedPauseCount?: number;
  expectedPauseTotalSec?: number;
  actualAddedSec?: number;
  pauseDeltaSec?: number;
  checks: RenderedOutputMp4CheckItem[];
  summaryTr: string;
}

export interface ProductionAuditStaleAnimationEntry {
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
  reason: 'needs_rerender' | 'html_newer_than_mp4' | 'unrendered_mp4';
  detailTr: string;
}

export interface ProductionAuditSummary {
  checkedAt: string;
  audioHealth: {
    status: 'ok' | 'warn' | 'fail';
    hasNarrationAudio: boolean;
    narrationFile?: string;
    hasSelectedMusic: boolean;
    selectedMusicName?: string;
    chapterCount: number;
    chapterTwoPlusCount: number;
    alignedChapterTwoPlusCount: number;
    chapterAlignmentStatus: 'ok' | 'warn' | 'not_applicable';
    warnings: string[];
  };
  sfxForecast: {
    ambienceCount: number;
    ambienceTotal: number;
    microSfxCount: number;
    microSfxTotal: number;
    eventsCount: number;
    status: 'ok' | 'warn';
    detailTr: string;
  };
  pacingHealth: {
    status: 'ok' | 'warn';
    maxStaticRunSec: number;
    longStaticSceneIndices: number[];
    summaryTr: string;
  };
  staleAnimations: {
    count: number;
    /** v5.0.7: Bayat HTML animasyonu olan sahnelerin doğrudan 1-bazlı sahne numaraları (#47, #109) */
    orderNumbers?: number[];
    /** v5.0.7: Kısa özet etiket (ör. "2 bayat HTML (#47, #109)") */
    summaryLabelTr?: string;
    scenes: ProductionAuditStaleAnimationEntry[];
  };
  renderedMp4?: RenderedOutputMp4Audit;
}

export interface SafeAutoFixBatchSnapshot {
  sceneIndex: number;
  orderNumber: number;
  fixKind: 'html' | 'media' | 'sfx' | 'chapter_cut' | 'text';
  previousHtml?: string;
  previousCustomHtmlPath?: string | null;
  previousInlineHtml?: string | null;
  previousRenderedPath?: string | null;
  previousMedia?: QaSceneMediaSnapshot;
  previousSfx?: {
    customSfx?: {
      path?: string;
      label?: string;
      volumeDb?: number;
    } | null;
    muteAutoSfx?: boolean;
    sfx?: string;
    sfxLocked?: boolean;
  };
  previousChapterCut?: {
    prevSceneIndex?: number;
    prevEndSec?: number;
    prevDurationSec?: number;
    prevRenderDurationSec?: number;
    targetStartSec: number;
    targetDurationSec: number;
    targetRenderDurationSec?: number;
    chapterIndex?: number;
    prevChapterStartSec?: number;
  };
  /** v5.0.7: 0-LLM Türkçe özel isim/imla düzeltmesi için geri alma anlık görüntüsü */
  previousTextFields?: {
    cleanTitle?: string;
    title?: string;
    era?: string;
    motionSpecData?: Record<string, string | undefined>;
  };
  appliedDescriptionTr: string;
}

export interface ZeroClickAutoHealItem {
  sceneIndex: number;
  orderNumber: number;
  kind: 'html' | 'sfx' | 'chapter_cut' | 'text';
  detailTr: string;
}

export interface ZeroClickAutoHealSummary {
  batchId: string;
  healedCount: number;
  htmlCount: number;
  sfxCount: number;
  chapterCutCount: number;
  /** v5.0.7: 0-LLM Türkçe özel isim/imla otomatik düzeltme sayısı */
  textCount?: number;
  skippedLockedSfxCount: number;
  items: ZeroClickAutoHealItem[];
  previousSnapshots: SafeAutoFixBatchSnapshot[];
  summaryTr: string;
  reverted?: boolean;
}

export interface QaAutoFixSafeResponse {
  ok: boolean;
  projectSlug: string;
  batchId: string;
  fixedCount: number;
  fixedScenes: Array<{
    sceneIndex: number;
    orderNumber: number;
    fixKind: 'html' | 'media' | 'sfx' | 'chapter_cut' | 'text';
    category: string;
    confidence?: number;
    detailTr: string;
  }>;
  needsHumanReview: Array<{
    sceneIndex: number;
    orderNumber: number;
    category: string;
    reasonTr: string;
  }>;
  staleScenesToRender: Array<{
    sceneIndex: number;
    orderNumber: number;
    detailTr: string;
  }>;
  previousSnapshots: SafeAutoFixBatchSnapshot[];
  summaryTr: string;
}

export interface QaRevertBatchResponse {
  ok: true;
  projectSlug: string;
  batchId: string;
  revertedCount: number;
  revertedScenes: number[];
}

export interface QualityAuditReport {
  auditedAt: string;
  scope: QualityAuditScope;
  localOnly?: boolean;
  eraAnchor: EraAnchorSheet | null;
  stats: QualityAuditStats;
  skippedScenes: QualityAuditSkippedScene[];
  issues: QualityAuditIssue[];
  productionAudit?: ProductionAuditSummary;
  /** v5.0.0: Sıfır-tık güvenli otomatik iyileştirme özeti + tek-tık geri alma anlık görüntüleri */
  autoHeal?: ZeroClickAutoHealSummary;
  /** v5.0.0: Sıfır-gürültü filtresiyle bastırılan kozmetik/otomatik çözülmüş madde sayısı */
  noiseSuppressedCount?: number;
  partial?: boolean;
  stoppedReason?: string;
  errorCode?: string;
  modelUsed?: string;
}

export interface QualityAuditProgress {
  running: boolean;
  mode?: 'local' | 'ai' | null;
  checked: number;
  total: number;
  scannedCount?: number;
  totalScenes?: number;
  percent?: number;
  elapsedSec?: number;
  currentScene: number | null;
  currentSceneTitle?: string;
  stage?: string;
  stageLabelTr?: string;
  startedAt: number | null;
  etaSec: number | null;
  error: string | null;
  errorCode: string | null;
  cancelled: boolean;
}

export interface QualityAuditStateResponse {
  ok: boolean;
  projectSlug: string;
  report: QualityAuditReport | null;
  eraAnchor: EraAnchorSheet | null;
  progress: QualityAuditProgress;
}

// ---------------------------------------------------------------------------
// v4.3-B: Director Command Assistant & QA One-Click Fix Types
// ---------------------------------------------------------------------------
export type DirectorAction =
  | { type: 'set_chapter_pause'; value: ChapterPauseSec }
  | { type: 'set_atmosphere_fx'; value: AtmosphereFxMode }
  | { type: 'set_intro_placement'; value: BrandIntroPlacement }
  | { type: 'set_ambience_audio'; value: boolean }
  | { type: 'set_micro_sfx'; value: boolean }
  | { type: 'navigate_step'; value: WizardStep }
  | { type: 'open_modal'; value: 'script_architect' | 'quality_audit' | 'youtube_packager' }
  | { type: 'set_sfx_default_db'; path: string; volumeDb: number; labelTr?: string }
  | { type: 'batch_scene_sfx_db'; target: string; volumeDb: number; labelTr?: string }
  | { type: 'batch_scene_sfx_mute'; target: string; mute: boolean; labelTr?: string }
  | { type: 'batch_scene_sfx_remove'; target: string; labelTr?: string }
  | { type: 'batch_scene_vfx_remove'; profile: AtmosphereFxProfile; labelTr?: string }
  | { type: 'clear_all_project_sfx' }
  | { type: 'clear_all_project_vfx' };

export type PacingRadarAlertCode = 'hook_slow' | 'long_static_scene' | 'monotone_streak';

export interface PacingRadarAlert {
  code: PacingRadarAlertCode;
  severity: 'warn';
  titleTr: string;
  detailTr: string;
  sceneNumbers: number[];
  startSec: number;
  durationSec: number;
}

export interface PacingRadarMetrics {
  totalScenes: number;
  hookTransitions: number;
  maxStaticSec: number;
  formatVarietyRatio: number;
}

export interface PacingRadarReport {
  score: number;
  status: 'optimal' | 'warn';
  summaryTr: string;
  metrics: PacingRadarMetrics;
  alerts: PacingRadarAlert[];
}

export type DirectorInterpretSource = 'local' | 'llm' | 'blocked';

export interface DirectorInterpretResponse {
  ok: boolean;
  source: DirectorInterpretSource;
  actions: DirectorAction[];
  summaryTr: string;
  warningTr?: string;
  rejectedCount?: number;
  modelUsed?: string;
}

export interface QaSceneMediaSnapshot {
  filename?: string;
  mediaType?: string;
  source?: string;
  stockSource?: string;
  stockId?: string;
  sourceFile?: string;
  previewUrl?: string;
  videoClips?: Array<{ path?: string; durationSec?: number }>;
}

export interface QaCleanMediaCandidate {
  id: string;
  filePath: string;
  filename: string;
  mediaKind: 'image' | 'video';
  previewUrl: string;
  titleTr: string;
  era: string;
  category: string;
  orientation: 'landscape' | 'portrait' | 'square';
  width: number;
  height: number;
  score: number;
  reasonTr: string;
}

export interface QaFixHtmlResponse {
  ok: boolean;
  sceneIndex: number;
  orderNumber: number;
  customHtmlPath: string | null;
  previousHtml: string;
  previousCustomHtmlPath: string | null;
  previousInlineHtml: string | null;
  previousRenderedPath: string | null;
  patchedHtml: string;
  modelUsed?: string;
  needsRerender: boolean;
  invalidatedCachePath: string | null;
  updatedScene: Record<string, unknown>;
}

export interface QaSuggestMediaResponse {
  ok: boolean;
  sceneIndex: number;
  orderNumber: number;
  candidates: QaCleanMediaCandidate[];
  excludedUsedCount: number;
  totalLibraryCount: number;
  searchSuggestionTr: string;
  emptyReasonTr?: string;
}

export interface QaApplyMediaResponse {
  ok: boolean;
  sceneIndex: number;
  orderNumber: number;
  previousMedia: QaSceneMediaSnapshot;
  appliedMedia: {
    candidateId: string;
    filename: string;
    relativePath: string;
    previewUrl: string;
    titleTr: string;
  };
  updatedScene: Record<string, unknown>;
}

export interface QaRevertSceneResponse {
  ok: boolean;
  sceneIndex: number;
  orderNumber: number;
  revertType: 'html' | 'media';
  updatedScene: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// v4.3-E: YouTube Publish & CTR Packager Types
// ---------------------------------------------------------------------------
export interface YoutubeChapterEntry {
  index: number;
  timestamp: string;
  globalStartSec: number;
  origStartSec: number;
  shiftedBySec: number;
  title: string;
  isColdOpen: boolean;
}

export interface YoutubeChaptersResponse {
  ok: boolean;
  chapters: YoutubeChapterEntry[];
  formattedText: string;
  effectiveIntroPlacement: BrandIntroPlacement;
  effectiveIntroDurationSec: number;
  hookEndOrigSec: number;
  chapterPauseSec: number;
  totalOriginalDurationSec: number;
  totalFinalDurationSec: number;
  hasHoursFormat: boolean;
}

export interface YoutubePackagerPromptResponse {
  ok: boolean;
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  coldOpenSummary: string;
  contentBrief?: string;
  chaptersResult: Omit<YoutubeChaptersResponse, 'ok'>;
}

export interface YoutubePackagerGenerateResponse {
  ok: boolean;
  packageText: string;
  modelUsed: string;
  projectTitle: string;
  chaptersResult: Omit<YoutubeChaptersResponse, 'ok'>;
}

// ---------------------------------------------------------------------------
// v4.9.7: Single-Screen Media Archive Management Center (`media-library/`)
// ---------------------------------------------------------------------------
export type ArchiveQualityFlag =
  | 'corrupt'
  | 'low_res'
  | 'non_16_9'
  | 'duplicate'
  | 'untagged'
  | 'bad_name'
  | 'ok';

export type VisualMatchReason =
  | 'Görsel İkiz (Format/Boyut)'
  | '16:9 Genişletilmiş / Kırpılmış İkiz'
  | 'Kesilmiş Video İkizi';

export interface ArchiveManagedItem {
  id: string;
  relPath: string;
  filename: string;
  mediaKind: 'image' | 'video';
  sizeBytes: number;
  mtimeMs: number;
  width: number;
  height: number;
  aspectRatio: number | null;
  durationSec: number | null;
  category: string;
  suggestedCategory?: string;
  hasNonOfficialCategory?: boolean;
  era: string;
  titleTr: string;
  descriptionTr?: string;
  tagsTr: string[];
  tagsEn: string[];
  qualityNote: string;
  qualityFlags: ArchiveQualityFlag[];
  hasProblem: boolean;
  hasBadName: boolean;
  badNameReasons?: string[];
  isDuplicate: boolean;
  duplicateGroupHash?: string;
  visualSimilarGroupId?: string;
  visualSimilarityPct?: number;
  visualMatchReason?: VisualMatchReason;
  deepAuditedAt?: string;
  deepAuditVersion?: string;
  sha256: string;
  indexed: boolean;
  previewUrl: string;
}

export interface ArchiveListStats {
  total: number;
  images: number;
  videos: number;
  ok: number;
  problematic: number;
  lowRes: number;
  non169: number;
  non16By9Count?: number;
  duplicates: number;
  extraDuplicates?: number;
  duplicateGroups?: number;
  visualSimilarCount?: number;
  visualSimilarGroups?: number;
  unifiedSimilarCount?: number;
  unifiedSimilarGroups?: number;
  visualFingerprintsCached?: number;
  unscannedVisualCount?: number;
  deepAuditedCount?: number;
  deepUnauditedCount?: number;
  unauditedDeepCount?: number;
  untagged: number;
  badNames: number;
  totalSizeBytes: number;
}

export interface ArchiveListResponse {
  ok?: boolean;
  items: ArchiveManagedItem[];
  stats: ArchiveListStats;
  categories: string[];
  eras: string[];
}

export interface ArchivePatchInput {
  category?: string;
  era?: string;
  titleTr?: string;
  descriptionTr?: string;
  tagsTr?: string[];
  tagsEn?: string[];
  qualityNote?: string;
}

export interface ArchiveRenameInput extends ArchivePatchInput {
  titleTr: string;
  renameDiskFile?: boolean;
}

export interface ArchiveRenameResponse {
  ok: boolean;
  item: ArchiveManagedItem;
  renamedOnDisk: boolean;
  oldFilename: string;
  newFilename: string;
  oldRelPath: string;
  newRelPath: string;
}

export interface ArchiveReplaceFileResponse {
  ok: boolean;
  item: ArchiveManagedItem;
  oldFilename: string;
  newFilename: string;
  oldRelPath: string;
  newRelPath: string;
  width: number;
  height: number;
  sizeBytes: number;
  is16By9: boolean;
}

export interface ArchiveCleanNameSuggestion {
  id: string;
  titleTr: string;
  category: string;
  suggestedCategory?: string;
  hasNonOfficialCategory?: boolean;
  era: string;
  suggestedFilename: string;
  tagsTr: string[];
  reason: string;
}

export interface ArchiveCleanNamesResponse {
  ok: boolean;
  modelUsed: string;
  usedLlm: boolean;
  cleanedCount: number;
  suggestions: ArchiveCleanNameSuggestion[];
  updatedItems: ArchiveManagedItem[];
  results?: Array<{
    id: string;
    ok: boolean;
    titleTr?: string;
    filename?: string;
    errorDetail?: string;
  }>;
  errors: Array<{ id: string; reason: string; errorDetail?: string }>;
}

export interface ArchiveDeleteResult {
  ok: boolean;
  deletedCount: number;
  movedToRecycleBinCount?: number;
  deletedIds: string[];
  deletedRelPaths: string[];
  rejected: Array<{ target: string; reason: string }>;
}

export interface ArchiveDismissVisualPairResult {
  ok: boolean;
  addedPairCount?: number;
  dismissedPairCount: number;
  resolvedRelPaths?: string[];
}

export interface ArchiveDeduplicateResult {
  ok: boolean;
  duplicateGroups: number;
  keptCount: number;
  deletedCount: number;
  freedBytes: number;
  keptRelPaths: string[];
  deletedRelPaths: string[];
  deletedIds: string[];
  rejected: Array<{ target: string; reason: string }>;
  summaryTr: string;
}

export interface ArchiveExportApprovedResult {
  ok: boolean;
  projectSlug: string;
  exportedCount: number;
  skippedDuplicateCount: number;
  skippedLowQualityOrExcludedCount: number;
  exportedItems: Array<{
    id: string;
    sourceRelPath: string;
    archiveRelPath: string;
    category: string;
    mediaKind: 'image' | 'video';
  }>;
  summaryTr: string;
}

export interface ArchiveExportAllProjectsCopiedItem {
  projectSlug: string;
  subFolder: 'images' | 'ai_video' | 'stock';
  sourceRelPath: string;
  copiedRelPath: string;
  mediaKind: 'image' | 'video';
  sha256: string;
}

export interface ArchiveExportAllProjectsResult {
  ok: true;
  copyOnly: true;
  scannedProjects: number;
  scannedProjectSlugs: string[];
  copiedCount: number;
  skippedDuplicateCount: number;
  skippedCorruptOrExcludedCount: number;
  targetDirRelPath: string;
  copiedItems: ArchiveExportAllProjectsCopiedItem[];
  summaryTr: string;
}

export interface ArchiveCopyPackResult {
  ok: boolean;
  copyOnly: true;
  copiedCount: number;
  skippedCount: number;
  targetFolderName: string;
  targetFolderRelPath: string;
  targetFolderAbsPath: string;
  manifestRelPath: string;
  manifestAbsPath: string;
  copiedItems: Array<{
    id: string;
    sourceRelPath: string;
    sourceFilename: string;
    copiedRelPath: string;
    copiedFilename: string;
    width: number;
    height: number;
    aspectRatio: number | null;
    category: string;
    titleTr: string;
  }>;
  summaryTr: string;
}

// ---------------------------------------------------------------------------
// v5.2.11: Perceptual Visual/Video Duplicate Finder (`dHash`) & Deep Archive Audit
// ---------------------------------------------------------------------------
export interface VisualSimilarityGroup {
  groupId: string;
  mediaKind: 'image' | 'video';
  similarityPct: number;
  matchReason: VisualMatchReason;
  memberRelPaths: string[];
}

export interface ArchiveVisualDuplicateScanResponse {
  ok: true;
  totalMediaCount: number;
  cachedCount: number;
  computedNow: number;
  failedCount: number;
  remainingToCompute: number;
  done: boolean;
  aborted: boolean;
  cacheFilePath: string;
  groups: VisualSimilarityGroup[];
  similarItemCount: number;
  summaryTr: string;
}

export interface DeepArchiveAuditDetail {
  id: string;
  action: 'verified' | 'fixed' | 'skipped' | 'error';
  oldTitleTr: string;
  newTitleTr: string;
  oldCategory: string;
  newCategory: string;
  oldRelPath: string;
  newRelPath: string;
  reason: string;
}

export interface DeepArchiveAuditResponse {
  ok: true;
  processed: number;
  verifiedCount: number;
  fixedCount: number;
  skippedCount: number;
  remainingCount: number;
  totalScopeCount: number;
  auditedScopeCount: number;
  resetApplied: boolean;
  modelUsed: string;
  deferredLlmOffline?: boolean;
  warningMessage?: string;
  details: DeepArchiveAuditDetail[];
}

// ---------------------------------------------------------------------------
// v5.2.10: Post-Project 60-Second Cinematic Trailer Generator
// ---------------------------------------------------------------------------
export type TrailerActNumber = 1 | 2 | 3 | 4;
export type TrailerItemKind = 'clip' | 'title_card' | 'cta_end';

export interface TrailerPlanItem {
  id: string;
  act: TrailerActNumber;
  actLabel: string;
  kind: TrailerItemKind;
  durationSec: number;
  sceneIndex?: number;
  sceneOrderNumber?: number;
  sceneTitle?: string;
  mediaType?: string;
  mediaPath?: string;
  cameraMotion?: string;
  useAudio?: boolean;
  audioStartSec?: number;
  audioEndSec?: number;
  wordAligned?: boolean;
  hookLineTr?: string;
  kicker?: string;
  headline?: string;
  subline?: string;
  accentTone?: 'gold' | 'red';
}

export interface TrailerPlan {
  schemaVersion: '1.0';
  generatedAt: string;
  projectSlug: string;
  projectTitle: string;
  modelUsed: string;
  usedLlm: boolean;
  totalDurationSec: number;
  actSummary: Array<{
    act: TrailerActNumber;
    label: string;
    durationSec: number;
    itemCount: number;
  }>;
  audioPath: string | null;
  bgmPath: string | null;
  bgmDuckDb: number;
  channelName: string | null;
  logoPath: string | null;
  ctaTemplateVersion: 'v5.2.6-posfix';
  ctaLabelTr: string;
  items: TrailerPlanItem[];
}

export interface TrailerRenderJobStatus {
  projectSlug: string;
  status: 'idle' | 'running' | 'done' | 'error';
  startedAt: string | null;
  finishedAt: string | null;
  progressPct: number;
  phase: number | null;
  phaseLabel: string | null;
  etaSec: number | null;
  lastLogAt: number | null;
  currentStage: string;
  logs: string[];
  outputFile: string | null;
  outputPath: string | null;
  outputSizeBytes: number | null;
  videoUrl: string | null;
  error: string | null;
  exitCode: number | null;
}
