import React, { useState, useEffect } from 'react';
import {
  X,
  Eye,
  EyeOff,
  Check,
  KeyRound,
  Sliders,
  Scale,
  RotateCcw,
  Volume2,
  ShieldCheck,
  Star,
  RefreshCw,
} from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  DEFAULT_STUDIO_FLOW_SETTINGS,
  DeepgramModel,
  EditorSettings,
  SceneMediaRatios,
  SceneMediaType,
  StudioAutomationMode,
  StudioFlowSettings,
} from '../types/editor';
import {
  fetchLocalLibraryStatus,
  LocalLibraryStatusResponse,
} from '../services/editorApi';

interface SettingsModalProps {
  open: boolean;
  settings: EditorSettings;
  studioFlow?: StudioFlowSettings;
  hasServerGeminiKey: boolean;
  hasDeepgramKey: boolean;
  onSave: (next: EditorSettings, nextStudioFlow: StudioFlowSettings) => void;
  onClose: () => void;
}

type SettingsTab = 'api' | 'flow';

const DEEPGRAM_MODEL_OPTIONS: Array<{ id: DeepgramModel; label: string; note: string }> = [
  {
    id: 'nova-3',
    label: 'nova-3',
    note: 'Varsayılan — Türkçe için en yüksek doğruluk',
  },
  {
    id: 'nova-2',
    label: 'nova-2',
    note: 'Hızlı & ekonomik',
  },
];

const ALIGNMENT_MODEL_OPTIONS = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Önerilen · Free Tier)' },
  { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash (Yedek)' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Hızlı)' },
];

const MEDIA_RATIO_FIELDS: Array<{
  key: SceneMediaType;
  label: string;
  hint: string;
  barColor: string;
}> = [
  {
    key: 'motion_graphic',
    label: 'Animasyon',
    hint: 'Harita, grafik, zaman çizelgesi, fosforlu belge',
    barColor: 'bg-sky-400',
  },
  {
    key: 'ai_video',
    label: 'YZ Video',
    hint: 'Google Flow Omni Flash / Veo klipleri',
    barColor: 'bg-violet-400',
  },
  {
    key: 'stock_video',
    label: 'Doğal Video',
    hint: 'Pexels / Pixabay / Wikimedia 1080p klipler',
    barColor: 'bg-emerald-400',
  },
  {
    key: 'ai_image',
    label: 'YZ Resim',
    hint: 'Nano Banana / Gemini (alt-piksel kamera hareketli)',
    barColor: 'bg-[#D99B26]',
  },
  {
    key: 'stock_image',
    label: 'Doğal Resim',
    hint: 'Gerçek arşiv ve doğa fotoğrafları',
    barColor: 'bg-rose-400',
  },
];

function mergeStudioFlow(raw?: Partial<StudioFlowSettings>): StudioFlowSettings {
  return {
    ...DEFAULT_STUDIO_FLOW_SETTINGS,
    ...(raw || {}),
    sceneRatios: {
      ...DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios,
      ...(raw?.sceneRatios || {}),
    },
  };
}

function normalizeRatiosTo100(ratios: SceneMediaRatios): SceneMediaRatios {
  const sanitized: SceneMediaRatios = {
    motion_graphic: Math.max(0, Math.round(Number(ratios.motion_graphic) || 0)),
    ai_video: Math.max(0, Math.round(Number(ratios.ai_video) || 0)),
    stock_video: Math.max(0, Math.round(Number(ratios.stock_video) || 0)),
    ai_image: Math.max(0, Math.round(Number(ratios.ai_image) || 0)),
    stock_image: Math.max(0, Math.round(Number(ratios.stock_image) || 0)),
  };

  const sum = ALL_SCENE_MEDIA_TYPES.reduce((acc, k) => acc + sanitized[k], 0);
  if (sum <= 0) {
    return { ...DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios };
  }
  if (sum === 100) {
    return sanitized;
  }

  const exact = ALL_SCENE_MEDIA_TYPES.map((k) => {
    const scaled = (sanitized[k] / sum) * 100;
    const floored = Math.floor(scaled);
    return { key: k, floored, frac: scaled - floored };
  });

  let remainder = 100 - exact.reduce((acc, item) => acc + item.floored, 0);
  const byFrac = [...exact].sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < byFrac.length && remainder > 0; i++) {
    byFrac[i].floored += 1;
    remainder -= 1;
  }

  const balanced = { ...sanitized };
  for (const item of exact) {
    balanced[item.key] = item.floored;
  }
  return balanced;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  studioFlow,
  hasServerGeminiKey,
  hasDeepgramKey,
  onSave,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('api');

  // Existing v1 API settings
  const [deepgramApiKey, setDeepgramApiKey] = useState(settings.deepgramApiKey || '');
  const [deepgramModel, setDeepgramModel] = useState<DeepgramModel>(
    settings.deepgramModel === 'nova-2' ? 'nova-2' : 'nova-3'
  );
  const [alignmentModel, setAlignmentModel] = useState(
    settings.alignmentModel || 'gemini-4-hydrogen'
  );
  const [customApiKey, setCustomApiKey] = useState(settings.customApiKey || '');
  const [showDeepgramKey, setShowDeepgramKey] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);

  // v2 Studio Flow & Stock API settings
  const mergedFlow = mergeStudioFlow(studioFlow);
  const [automationMode, setAutomationMode] = useState<StudioAutomationMode>(
    mergedFlow.automationMode
  );
  const [sceneRatios, setSceneRatios] = useState<SceneMediaRatios>(mergedFlow.sceneRatios);
  const [enforceHookDynamicWindow, setEnforceHookDynamicWindow] = useState<boolean>(
    mergedFlow.enforceHookDynamicWindow
  );
  const [hookDynamicWindowSec, setHookDynamicWindowSec] = useState<number>(
    mergedFlow.hookDynamicWindowSec
  );
  const [maxStaticImageSec, setMaxStaticImageSec] = useState<number>(mergedFlow.maxStaticImageSec);
  const [maxConsecutiveStatic, setMaxConsecutiveStatic] = useState<number>(
    mergedFlow.maxConsecutiveStatic
  );
  const [transitionDurationSec, setTransitionDurationSec] = useState<number>(
    mergedFlow.transitionDurationSec
  );
  const [enableSfx, setEnableSfx] = useState<boolean>(mergedFlow.enableSfx);
  const [sfxVolumeDb, setSfxVolumeDb] = useState<number>(mergedFlow.sfxVolumeDb);
  const [enableAiVideoAudio, setEnableAiVideoAudio] = useState<boolean>(
    mergedFlow.enableAiVideoAudio !== false
  );
  const [aiVideoAudioVolumeDb, setAiVideoAudioVolumeDb] = useState<number>(
    typeof mergedFlow.aiVideoAudioVolumeDb === 'number' ? mergedFlow.aiVideoAudioVolumeDb : -22
  );
  const [preferLocalLibrary, setPreferLocalLibrary] = useState<boolean>(
    mergedFlow.preferLocalLibrary !== false
  );
  const [localLibStatus, setLocalLibStatus] = useState<LocalLibraryStatusResponse | null>(null);
  const [loadingLocalStatus, setLoadingLocalStatus] = useState(false);
  const [pexelsApiKey, setPexelsApiKey] = useState<string>(mergedFlow.pexelsApiKey);
  const [pixabayApiKey, setPixabayApiKey] = useState<string>(mergedFlow.pixabayApiKey);
  const [showPexelsKey, setShowPexelsKey] = useState(false);
  const [showPixabayKey, setShowPixabayKey] = useState(false);

  const refreshLocalLibraryStatus = () => {
    setLoadingLocalStatus(true);
    void fetchLocalLibraryStatus()
      .then((st) => setLocalLibStatus(st))
      .finally(() => setLoadingLocalStatus(false));
  };

  useEffect(() => {
    if (open) {
      setDeepgramApiKey(settings.deepgramApiKey || '');
      setDeepgramModel(settings.deepgramModel === 'nova-2' ? 'nova-2' : 'nova-3');
      setAlignmentModel(settings.alignmentModel || 'gemini-4-hydrogen');
      setCustomApiKey(settings.customApiKey || '');

      const nextFlow = mergeStudioFlow(studioFlow);
      setAutomationMode(nextFlow.automationMode === 'manual' ? 'manual' : 'auto');
      setSceneRatios({ ...nextFlow.sceneRatios });
      setEnforceHookDynamicWindow(Boolean(nextFlow.enforceHookDynamicWindow));
      setHookDynamicWindowSec(nextFlow.hookDynamicWindowSec);
      setMaxStaticImageSec(nextFlow.maxStaticImageSec);
      setMaxConsecutiveStatic(nextFlow.maxConsecutiveStatic);
      setTransitionDurationSec(nextFlow.transitionDurationSec);
      setEnableSfx(Boolean(nextFlow.enableSfx));
      setSfxVolumeDb(nextFlow.sfxVolumeDb);
      setEnableAiVideoAudio(nextFlow.enableAiVideoAudio !== false);
      setAiVideoAudioVolumeDb(
        typeof nextFlow.aiVideoAudioVolumeDb === 'number' ? nextFlow.aiVideoAudioVolumeDb : -22
      );
      setPreferLocalLibrary(nextFlow.preferLocalLibrary !== false);
      setPexelsApiKey(nextFlow.pexelsApiKey || '');
      setPixabayApiKey(nextFlow.pixabayApiKey || '');
      refreshLocalLibraryStatus();
    }
  }, [open, settings, studioFlow]);

  if (!open) return null;

  const ratioSum = ALL_SCENE_MEDIA_TYPES.reduce(
    (acc, key) => acc + (Number.isFinite(sceneRatios[key]) ? sceneRatios[key] : 0),
    0
  );

  const handleRatioChange = (key: SceneMediaType, rawValue: string) => {
    const parsed = Number(rawValue);
    const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : 0;
    setSceneRatios((prev) => ({ ...prev, [key]: clamped }));
  };

  const handleBalanceRatios = () => {
    setSceneRatios((prev) => normalizeRatiosTo100(prev));
  };

  const handleResetRatios = () => {
    setSceneRatios({ ...DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nextSettings: EditorSettings = {
      deepgramApiKey: deepgramApiKey.trim(),
      deepgramModel,
      alignmentModel: alignmentModel.trim() || 'gemini-4-hydrogen',
      customApiKey: customApiKey.trim(),
    };
    const nextStudioFlow: StudioFlowSettings = {
      automationMode,
      sceneRatios: { ...sceneRatios },
      enforceHookDynamicWindow,
      hookDynamicWindowSec: Math.max(
        0,
        Math.min(600, Math.round(Number(hookDynamicWindowSec) || 0))
      ),
      maxStaticImageSec: Math.max(3, Math.min(120, Math.round(Number(maxStaticImageSec) || 18))),
      maxConsecutiveStatic: Math.max(
        0,
        Math.min(10, Math.round(Number(maxConsecutiveStatic) || 0))
      ),
      transitionDurationSec: Math.max(
        0,
        Math.min(3, Math.round((Number(transitionDurationSec) || 0) * 10) / 10)
      ),
      enableSfx,
      sfxVolumeDb: Math.max(-40, Math.min(0, Math.round(Number(sfxVolumeDb) || -20))),
      enableAiVideoAudio,
      aiVideoAudioVolumeDb: Math.max(
        -30,
        Math.min(-12, Math.round(Number(aiVideoAudioVolumeDb) || -22))
      ),
      preferLocalLibrary,
      pexelsApiKey: pexelsApiKey.trim(),
      pixabayApiKey: pixabayApiKey.trim(),
    };

    onSave(nextSettings, nextStudioFlow);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-lg border border-white/[0.1] bg-[#131924] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
          <h2 id="settings-modal-title" className="font-display text-lg font-medium text-[#F1F5F9]">
            Ayarlar
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.05] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Section Tabs */}
        <div className="flex items-center gap-1 border-b border-white/[0.07] bg-[#0B0F17]/50 px-5 py-2">
          <button
            type="button"
            onClick={() => setActiveTab('api')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'api'
                ? 'bg-[#D99B26]/15 text-[#F1F5F9] ring-1 ring-[#D99B26]/40'
                : 'text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9]'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5 text-[#D99B26]" />
            <span>API &amp; Modeller</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('flow')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'flow'
                ? 'bg-[#D99B26]/15 text-[#F1F5F9] ring-1 ring-[#D99B26]/40'
                : 'text-[#94A3B8] hover:bg-white/[0.04] hover:text-[#F1F5F9]'
            }`}
          >
            <Sliders className="h-3.5 w-3.5 text-[#D99B26]" />
            <span>Akış &amp; Medya Ayarları (v2)</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="max-h-[76vh] space-y-5 overflow-y-auto p-5">
          {activeTab === 'api' ? (
            <>
              {/* 1. Deepgram Pre-Recorded Audio Transcription */}
              <div className="space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="deepgram-api-key" className="block text-xs font-medium text-[#CBD5E1]">
                      Deepgram API Anahtarı
                    </label>
                    <span className="font-mono text-[11px] text-[#94A3B8]">
                      {hasDeepgramKey ? 'Sunucu anahtarı hazır' : 'Sunucu anahtarı yok'}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="deepgram-api-key"
                      type={showDeepgramKey ? 'text' : 'password'}
                      value={deepgramApiKey}
                      onChange={(e) => setDeepgramApiKey(e.target.value)}
                      placeholder="Boş bırakırsanız sunucu DEEPGRAM_API_KEY kullanılır"
                      autoComplete="off"
                      className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-2 pl-3 pr-9 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDeepgramKey((v) => !v)}
                      aria-label={showDeepgramKey ? 'Deepgram anahtarını gizle' : 'Deepgram anahtarını göster'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                    >
                      {showDeepgramKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#64748B]">
                    Ücretsiz $200 kredi:{' '}
                    <span className="font-mono text-[#94A3B8]">console.deepgram.com</span>{' '}
                    (kredi kartı gerekmez)
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="deepgram-model-select" className="block text-xs font-medium text-[#CBD5E1]">
                    Transkript Modeli <span className="font-normal text-[#64748B]">(Deepgram)</span>
                  </label>
                  <select
                    id="deepgram-model-select"
                    value={deepgramModel}
                    onChange={(e) =>
                      setDeepgramModel(e.target.value === 'nova-2' ? 'nova-2' : 'nova-3')
                    }
                    className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 text-xs text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                  >
                    {DEEPGRAM_MODEL_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id} className="bg-[#0B0F17] text-[#F1F5F9]">
                        {opt.label} ({opt.note})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 2. Gemini Image-to-Transcript Alignment */}
              <div className="space-y-3 border-t border-white/[0.06] pt-4">
                <div className="space-y-2">
                  <label
                    htmlFor="gemini-alignment-model-input"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    Görsel–Transkript Eşleştirme Modeli{' '}
                    <span className="font-normal text-[#64748B]">(Gemini)</span>
                  </label>
                  <input
                    id="gemini-alignment-model-input"
                    type="text"
                    value={alignmentModel}
                    onChange={(e) => setAlignmentModel(e.target.value)}
                    placeholder="gemini-4-hydrogen"
                    className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-3 py-2 font-mono text-sm text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {ALIGNMENT_MODEL_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAlignmentModel(opt.id)}
                        className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                          alignmentModel.trim() === opt.id
                            ? 'border-[#D99B26]/50 bg-[#D99B26]/10 text-[#F1F5F9]'
                            : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="custom-api-key" className="block text-xs font-medium text-[#CBD5E1]">
                      Özel Gemini API Anahtarı{' '}
                      <span className="font-normal text-[#64748B]">(İsteğe bağlı)</span>
                    </label>
                    <span className="font-mono text-[11px] text-[#94A3B8]">
                      {hasServerGeminiKey ? 'Sunucu anahtarı hazır' : 'Sunucu anahtarı yok'}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="custom-api-key"
                      type={showGeminiKey ? 'text' : 'password'}
                      value={customApiKey}
                      onChange={(e) => setCustomApiKey(e.target.value)}
                      placeholder="Boş bırakırsanız sunucu GEMINI_API_KEY kullanılır"
                      autoComplete="off"
                      className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-2 pl-3 pr-9 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGeminiKey((v) => !v)}
                      aria-label={showGeminiKey ? 'Gemini anahtarını gizle' : 'Gemini anahtarını göster'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                    >
                      {showGeminiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#64748B]">
                    Yalnızca görsel–transkript eşleştirmesi ve planlama için kullanılır; ses transkripti Deepgram ile yapılır.
                  </p>
                </div>
              </div>

              {/* 3. Stock Media API Keys (v2) */}
              <div className="space-y-3 border-t border-white/[0.06] pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-[#E2E8F0]">
                    Stok Medya API Anahtarları <span className="font-normal text-[#64748B]">(v2)</span>
                  </p>
                  <span className="text-[11px] text-[#64748B]">Doğal Video &amp; Doğal Resim</span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="pexels-api-key" className="block text-xs font-medium text-[#CBD5E1]">
                      Pexels API Key
                    </label>
                    <div className="relative">
                      <input
                        id="pexels-api-key"
                        type={showPexelsKey ? 'text' : 'password'}
                        value={pexelsApiKey}
                        onChange={(e) => setPexelsApiKey(e.target.value)}
                        placeholder="pexels.com/api"
                        autoComplete="off"
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-2 pl-3 pr-9 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPexelsKey((v) => !v)}
                        aria-label={showPexelsKey ? 'Pexels anahtarını gizle' : 'Pexels anahtarını göster'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                      >
                        {showPexelsKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="pixabay-api-key" className="block text-xs font-medium text-[#CBD5E1]">
                      Pixabay API Key
                    </label>
                    <div className="relative">
                      <input
                        id="pixabay-api-key"
                        type={showPixabayKey ? 'text' : 'password'}
                        value={pixabayApiKey}
                        onChange={(e) => setPixabayApiKey(e.target.value)}
                        placeholder="pixabay.com/api/docs"
                        autoComplete="off"
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-2 pl-3 pr-9 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPixabayKey((v) => !v)}
                        aria-label={showPixabayKey ? 'Pixabay anahtarını gizle' : 'Pixabay anahtarını göster'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1]"
                      >
                        {showPixabayKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>
                <p className="text-[11px] leading-relaxed text-[#64748B]">
                  Wikimedia Commons anahtar gerektirmez; Pexels ve Pixabay 1080p yatay telifsiz video &amp; fotoğraf araması için kullanılır.
                </p>
              </div>
            </>
          ) : (
            <>
              {/* 1. Automation Mode */}
              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-[#E2E8F0]">Çalışma Modu</label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setAutomationMode('auto')}
                    className={`rounded-md border p-3 text-left transition-colors ${
                      automationMode === 'auto'
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/10 text-[#F1F5F9]'
                        : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">Tam Otomatik</span>
                      {automationMode === 'auto' && (
                        <span className="rounded bg-[#D99B26]/20 px-1.5 py-0.5 font-mono text-[10px] text-[#FDE68A]">
                          AKTİF
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-[#94A3B8]">
                      Plan, medya üretimi ve hibrit render adımları onay beklemeden akar.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAutomationMode('manual')}
                    className={`rounded-md border p-3 text-left transition-colors ${
                      automationMode === 'manual'
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/10 text-[#F1F5F9]'
                        : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">Adım Adım Onaylı</span>
                      {automationMode === 'manual' && (
                        <span className="rounded bg-[#D99B26]/20 px-1.5 py-0.5 font-mono text-[10px] text-[#FDE68A]">
                          AKTİF
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-[#94A3B8]">
                      Her aşama sonunda önizleme ve editoryal kontrol için onay ister.
                    </p>
                  </button>
                </div>
              </div>

              {/* 2. 5 Media Type Percentage Mix */}
              <div className="space-y-3 border-t border-white/[0.06] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-[#E2E8F0]">5 Görsel Tipi Yüzde Dağılımı</p>
                    <p className="text-[11px] text-[#64748B]">
                      Belgesel boyunca hedeflenen sahne tipi ağırlıkları
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                        ratioSum === 100
                          ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40'
                      }`}
                    >
                      Toplam: %{ratioSum}
                    </span>
                    <button
                      type="button"
                      onClick={handleBalanceRatios}
                      disabled={ratioSum === 100}
                      className="flex items-center gap-1 rounded border border-[#D99B26]/40 bg-[#D99B26]/10 px-2 py-1 text-[11px] font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Scale className="h-3 w-3" />
                      <span>%100&apos;e Dengele</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleResetRatios}
                      title="Varsayılan dağılıma dön (25/20/25/15/15)"
                      className="rounded border border-white/[0.08] bg-[#0B0F17] p-1 text-[#94A3B8] transition-colors hover:border-white/[0.16] hover:text-[#F1F5F9]"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Stacked distribution bar */}
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                  {MEDIA_RATIO_FIELDS.map((field) => {
                    const val = sceneRatios[field.key] || 0;
                    const widthPct = ratioSum > 0 ? (val / ratioSum) * 100 : 0;
                    return (
                      <div
                        key={field.key}
                        style={{ width: `${widthPct}%` }}
                        title={`${field.label}: %${val}`}
                        className={`${field.barColor} transition-all`}
                      />
                    );
                  })}
                </div>

                <div className="space-y-2">
                  {MEDIA_RATIO_FIELDS.map((field) => (
                    <div
                      key={field.key}
                      className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/80 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${field.barColor}`} />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-[#E2E8F0]">{field.label}</p>
                          <p className="truncate text-[10px] text-[#64748B]">{field.hint}</p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          aria-label={`${field.label} yüzdesi`}
                          value={sceneRatios[field.key]}
                          onChange={(e) => handleRatioChange(field.key, e.target.value)}
                          className="hidden w-24 accent-[#D99B26] sm:block"
                        />
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            aria-label={`${field.label} yüzde değeri`}
                            value={sceneRatios[field.key]}
                            onChange={(e) => handleRatioChange(field.key, e.target.value)}
                            className="w-14 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-right font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                          />
                          <span className="font-mono text-xs text-[#64748B]">%</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 3. Editorial Rules & SFX */}
              <div className="space-y-3 border-t border-white/[0.06] pt-4">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#D99B26]" />
                  <p className="text-xs font-medium text-[#E2E8F0]">Editoryal Kurallar &amp; Geçiş</p>
                </div>

                {/* Hook Dynamic Window */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-[#0B0F17]/80 px-3 py-2.5">
                  <div>
                    <p className="text-xs font-medium text-[#E2E8F0]">
                      İlk 2 Dakika Hareketli Giriş Kuralı
                    </p>
                    <p className="text-[11px] text-[#64748B]">
                      Belirtilen sürede statik görsel kullanılırsa uyarı verir.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={600}
                        step={10}
                        disabled={!enforceHookDynamicWindow}
                        aria-label="Hareketli giriş penceresi (saniye)"
                        value={hookDynamicWindowSec}
                        onChange={(e) => setHookDynamicWindowSec(Number(e.target.value))}
                        className="w-16 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-right font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-40"
                      />
                      <span className="font-mono text-[11px] text-[#64748B]">sn</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enforceHookDynamicWindow}
                      onClick={() => setEnforceHookDynamicWindow((v) => !v)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        enforceHookDynamicWindow
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8]'
                      }`}
                    >
                      {enforceHookDynamicWindow ? 'Açık' : 'Kapalı'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="max-static-sec"
                      className="block text-[11px] font-medium text-[#CBD5E1]"
                    >
                      Tek Resim Maks. Süre
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        id="max-static-sec"
                        type="number"
                        min={3}
                        max={120}
                        step={1}
                        value={maxStaticImageSec}
                        onChange={(e) => setMaxStaticImageSec(Number(e.target.value))}
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      <span className="font-mono text-[11px] text-[#64748B]">sn</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="max-consecutive-static"
                      className="block text-[11px] font-medium text-[#CBD5E1]"
                    >
                      Ardışık Statik Sınırı
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        id="max-consecutive-static"
                        type="number"
                        min={0}
                        max={10}
                        step={1}
                        value={maxConsecutiveStatic}
                        onChange={(e) => setMaxConsecutiveStatic(Number(e.target.value))}
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      <span className="font-mono text-[11px] text-[#64748B]">adet</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="transition-duration-sec"
                      className="block text-[11px] font-medium text-[#CBD5E1]"
                    >
                      Geçiş (Dissolve) Süresi
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        id="transition-duration-sec"
                        type="number"
                        min={0}
                        max={3}
                        step={0.1}
                        value={transitionDurationSec}
                        onChange={(e) => setTransitionDurationSec(Number(e.target.value))}
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
                      />
                      <span className="font-mono text-[11px] text-[#64748B]">sn</span>
                    </div>
                  </div>
                </div>

                {/* AI Video Natural Ambient Audio Controls (Google Flow) */}
                <div className="space-y-2 rounded-md border border-emerald-500/25 bg-emerald-950/15 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Volume2
                        className={`h-4 w-4 ${enableAiVideoAudio ? 'text-emerald-400' : 'text-[#64748B]'}`}
                      />
                      <div>
                        <p className="text-xs font-medium text-[#E2E8F0]">
                          🎬 AI Video Ortam Sesleri (Flow Ateş / Rüzgâr / Doğa)
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          Google Flow kliplerinin kendi doğal ortam sesini yumuşak fade-in/out ile anlatıcının altına miksler.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enableAiVideoAudio}
                      onClick={() => setEnableAiVideoAudio((v) => !v)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        enableAiVideoAudio
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8]'
                      }`}
                    >
                      {enableAiVideoAudio ? 'Açık' : 'Kapalı'}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 border-t border-white/[0.06] pt-2">
                    <span className="text-[11px] text-[#94A3B8]">Ortam Sesi Seviyesi:</span>
                    <input
                      type="range"
                      min={-30}
                      max={-12}
                      step={1}
                      disabled={!enableAiVideoAudio}
                      aria-label="AI video ortam sesi seviyesi (dB)"
                      value={aiVideoAudioVolumeDb}
                      onChange={(e) => setAiVideoAudioVolumeDb(Number(e.target.value))}
                      className="w-36 accent-emerald-400 disabled:opacity-40"
                    />
                    <span className="w-12 font-mono text-xs tabular-nums text-emerald-300">
                      {aiVideoAudioVolumeDb} dB
                    </span>
                    <span className="text-[10px] text-[#64748B]">(Varsayılan -22 dB)</span>
                  </div>
                </div>

                {/* SFX Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/80 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Volume2
                      className={`h-4 w-4 ${enableSfx ? 'text-[#D99B26]' : 'text-[#64748B]'}`}
                    />
                    <div>
                      <p className="text-xs font-medium text-[#E2E8F0]">
                        Sentetik SFX Katmanı (İsteğe Bağlı · Varsayılan Kapalı)
                      </p>
                      <p className="text-[11px] text-[#64748B]">
                        Anlatıcı sesini koruyarak geçiş/vurgu efektlerini karıştırır.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={-40}
                        max={0}
                        step={1}
                        disabled={!enableSfx}
                        aria-label="SFX ses seviyesi (dB)"
                        value={sfxVolumeDb}
                        onChange={(e) => setSfxVolumeDb(Number(e.target.value))}
                        className="w-16 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-right font-mono text-xs tabular-nums text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none disabled:opacity-40"
                      />
                      <span className="font-mono text-[11px] text-[#64748B]">dB</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enableSfx}
                      onClick={() => setEnableSfx((v) => !v)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        enableSfx
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#F1F5F9]'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8]'
                      }`}
                    >
                      {enableSfx ? 'Açık' : 'Kapalı'}
                    </button>
                  </div>
                </div>

                {/* Faz 5B: Personal Local Media Library ("Kendi Arşivim") */}
                <div className="space-y-2.5 rounded-md border border-[#D99B26]/35 bg-[#D99B26]/[0.06] px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Star className="h-4 w-4 fill-[#D99B26]/30 text-[#D99B26]" />
                      <div>
                        <p className="text-xs font-semibold text-[#FDE68A]">
                          Kişisel Medya Kütüphanesi (Kendi Arşivim)
                        </p>
                        <p className="text-[11px] text-[#94A3B8]">
                          {loadingLocalStatus
                            ? 'Yerel arşiv durumu kontrol ediliyor...'
                            : localLibStatus && localLibStatus.totalCount > 0
                              ? `${localLibStatus.videoCount} video · ${localLibStatus.imageCount} resim hazır (${localLibStatus.landscapeCount} yatay 16:9 uyumlu)`
                              : 'Henüz indekslenmiş arşiv yok — media-library\\arsiv_tasnif_baslat.bat ile arşivini tek tıkla tarayabilirsin.'}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={refreshLocalLibraryStatus}
                      disabled={loadingLocalStatus}
                      title="Yerel kütüphane durumunu yenile"
                      className="rounded border border-white/[0.1] bg-[#0B0F17] p-1.5 text-[#94A3B8] transition-colors hover:border-[#D99B26]/50 hover:text-[#FDE68A] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loadingLocalStatus ? 'animate-spin text-[#D99B26]' : ''}`}
                      />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                    <p className="text-[11px] text-[#CBD5E1]">
                      Otomatik doldurmada önce kendi arşivimi kullan
                    </p>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preferLocalLibrary}
                      onClick={() => setPreferLocalLibrary((v) => !v)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        preferLocalLibrary
                          ? 'border-[#D99B26]/60 bg-[#D99B26]/20 text-[#FDE68A]'
                          : 'border-white/[0.1] bg-[#131924] text-[#94A3B8]'
                      }`}
                    >
                      {preferLocalLibrary ? '1. Öncelik Açık' : 'Kapalı'}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/[0.08] px-3.5 py-2 text-xs font-medium text-[#94A3B8] transition-colors hover:bg-white/[0.04] hover:text-[#F1F5F9]"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              className="flex items-center gap-1.5 rounded-md bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Kaydet</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
