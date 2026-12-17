import React, { useRef, useState } from 'react';
import {
  FileAudio,
  Upload,
  FileText,
  ListOrdered,
  X,
  ArrowRight,
  Loader2,
  AlertCircle,
  MessageSquareQuote,
  Bookmark,
  ChevronRight,
  ChevronDown,
  CheckCircle2,
} from 'lucide-react';
import {
  CULTURAL_MOTIFS,
  CULTURAL_MOTIF_IDS,
  DEFAULT_CULTURAL_MOTIF_ID,
  resolveCulturalMotif,
  type CulturalMotifId,
  EditorSettings,
  TimingPlanEntry,
  TranscriptSegment,
  UploadedImage,
  VisualMoodPreset,
} from '../types/editor';
import {
  DEFAULT_VISUAL_MOOD_PRESET,
  resolveVisualMoodPreset,
  VISUAL_MOOD_PRESETS,
  VISUAL_MOOD_PRESET_IDS,
} from '../utils/visualMood';
import { formatMMSS } from '../utils/timelineMath';
import { RetryNotice, TranscribeProgress } from '../services/editorApi';
import { ScriptArchitectModal } from './ScriptArchitectModal';

interface Step1UploadProps {
  settings: EditorSettings;
  audioFile: File | null;
  audioFileName: string;
  hasServerAudio?: boolean;
  totalAudioDuration: number;
  images?: UploadedImage[];
  srtFileName: string;
  srtSegments: TranscriptSegment[];
  timingPlanFileName: string;
  timingPlanEntries: TimingPlanEntry[];
  selectiveSrtFileName: string;
  selectiveSubtitlesCount: number;
  chapterTitlesFileName: string;
  chapterTitlesCount: number;
  isProcessing: boolean;
  progress: TranscribeProgress | null;
  retryNotice: RetryNotice | null;
  errorMessage: string | null;
  hasExistingTimeline: boolean;
  onSelectAudio: (file: File) => void;
  onClearAudio: () => void;
  onAddImages?: (files: File[]) => void;
  onRemoveImage?: (id: string) => void;
  onClearImages?: () => void;
  onUploadSrt: (file: File) => void;
  onClearSrt: () => void;
  onUploadTimingPlan: (file: File) => void;
  onClearTimingPlan: () => void;
  onUploadSelectiveSrt: (file: File) => void;
  onClearSelectiveSrt: () => void;
  onUploadChapterTitles: (file: File) => void;
  onClearChapterTitles: () => void;
  onStartProcess: () => void;
  onCancelProcess: () => void;
  onGoToExistingTimeline: () => void;
  onOpenTranscribeView?: () => void;
  onOpenScriptArchitect?: () => void;
  visualMoodPreset?: VisualMoodPreset;
  onChangeVisualMoodPreset?: (next: VisualMoodPreset) => void;
  culturalMotif?: CulturalMotifId;
  onChangeCulturalMotif?: (next: CulturalMotifId) => void;
}

export const Step1Upload: React.FC<Step1UploadProps> = ({
  settings,
  audioFile,
  audioFileName,
  hasServerAudio = false,
  totalAudioDuration,
  images = [],
  srtFileName,
  srtSegments,
  timingPlanFileName,
  timingPlanEntries,
  selectiveSrtFileName,
  selectiveSubtitlesCount,
  chapterTitlesFileName,
  chapterTitlesCount,
  isProcessing,
  progress,
  retryNotice,
  errorMessage,
  hasExistingTimeline,
  onSelectAudio,
  onClearAudio,
  onUploadSrt,
  onClearSrt,
  onUploadTimingPlan,
  onClearTimingPlan,
  onUploadSelectiveSrt,
  onClearSelectiveSrt,
  onUploadChapterTitles,
  onClearChapterTitles,
  onStartProcess,
  onCancelProcess,
  onGoToExistingTimeline,
  onOpenTranscribeView,
  onOpenScriptArchitect,
  visualMoodPreset = DEFAULT_VISUAL_MOOD_PRESET,
  onChangeVisualMoodPreset,
  culturalMotif = DEFAULT_CULTURAL_MOTIF_ID,
  onChangeCulturalMotif,
}) => {
  const audioInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);
  const txtInputRef = useRef<HTMLInputElement>(null);
  const selectiveSrtInputRef = useRef<HTMLInputElement>(null);
  const chaptersInputRef = useRef<HTMLInputElement>(null);

  const [audioDragOver, setAudioDragOver] = useState(false);
  const [scriptArchitectOpen, setScriptArchitectOpen] = useState(false);
  const [showAdvancedManualImport, setShowAdvancedManualImport] = useState(false);

  const planTotalSec = timingPlanEntries.reduce((max, e) => Math.max(max, e.endSec), 0);
  const hasUsableAudio = Boolean(audioFile || hasServerAudio);
  const needsAudioReattach = Boolean(
    audioFileName && !audioFile && !hasServerAudio && srtSegments.length === 0 && timingPlanEntries.length === 0
  );
  const hasSourceReady =
    (totalAudioDuration > 0 || hasServerAudio) &&
    Boolean(audioFile || hasServerAudio || srtSegments.length > 0 || timingPlanEntries.length > 0);
  const isAutonomousAudioOnlyMode =
    Boolean(audioFile || audioFileName || hasServerAudio) &&
    srtSegments.length === 0 &&
    timingPlanEntries.length === 0;
  const isReadyToProcess = isAutonomousAudioOnlyMode
    ? hasUsableAudio && (totalAudioDuration > 0 || hasServerAudio)
    : hasSourceReady;

  const manualAttachedParts: string[] = [];
  if (srtSegments.length > 0) manualAttachedParts.push(`.SRT (${srtSegments.length})`);
  if (timingPlanEntries.length > 0) manualAttachedParts.push(`.TXT (${timingPlanEntries.length})`);
  if (selectiveSubtitlesCount > 0) manualAttachedParts.push(`Seçme Altyazı (${selectiveSubtitlesCount})`);
  if (chapterTitlesCount > 0) manualAttachedParts.push(`Başlık (${chapterTitlesCount})`);
  const showActionFooter =
    isProcessing ||
    isAutonomousAudioOnlyMode ||
    showAdvancedManualImport ||
    srtSegments.length > 0 ||
    timingPlanEntries.length > 0 ||
    images.length > 0;

  const handleAudioOrSrtFile = (file: File) => {
    if (/\.txt$/i.test(file.name)) {
      onUploadTimingPlan(file);
    } else if (/\.srt$/i.test(file.name)) {
      onUploadSrt(file);
    } else {
      onSelectAudio(file);
    }
  };

  const handleAudioDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setAudioDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleAudioOrSrtFile(file);
  };

  const progressPercent =
    progress && progress.phase === 'transcribing' && progress.totalChunks > 0
      ? Math.round(((progress.currentChunk - 0.5) / progress.totalChunks) * 85)
      : progress?.phase === 'aligning'
        ? 92
        : progress?.phase === 'decoding'
          ? 10
          : 0;

  return (
    <div className="mx-auto w-full max-w-[1680px] space-y-6 px-4 py-8 xl:px-6">
      {/* Calm Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-6 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <p className="font-mono text-xs uppercase tracking-widest text-[#D99B26]">
            Adım 01 / 03
          </p>
          <h1 className="font-display text-2xl font-medium tracking-tight text-[#F1F5F9] sm:text-3xl">
            Belgesel Stüdyosunu Başlat
          </h1>
          <p className="max-w-2xl text-sm text-[#94A3B8]">
            Ses kaydınızı yükleyin, sıfırdan senaryo tasarlayın veya Transkript &amp; Plan Stüdyosu ile sahne akışınızı hazırlayın.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {!isProcessing && onChangeVisualMoodPreset && (() => {
            const safeVisualMood = resolveVisualMoodPreset(visualMoodPreset);
            return (
              <label
                title={`Proje Görsel Atmosferi: ${VISUAL_MOOD_PRESETS[safeVisualMood].hintTr}`}
                className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-white/[0.24]"
              >
                <span aria-hidden="true">🌓</span>
                <select
                  aria-label="Proje Görsel Atmosferi"
                  value={safeVisualMood}
                  onChange={(e) => onChangeVisualMoodPreset(e.target.value as VisualMoodPreset)}
                  className="cursor-pointer bg-transparent text-xs font-medium text-[#E2E8F0] focus:outline-none"
                >
                  {VISUAL_MOOD_PRESET_IDS.map((id) => (
                    <option key={id} value={id} className="bg-[#0F1522] text-[#F1F5F9]">
                      {VISUAL_MOOD_PRESETS[id].labelTr}
                    </option>
                  ))}
                </select>
              </label>
            );
          })()}
          {!isProcessing && onChangeCulturalMotif && (() => {
            const safeMotif = resolveCulturalMotif(culturalMotif);
            return (
              <label
                title={`Proje Kültürel Mimari Motifi: ${safeMotif.nameTr} — ${safeMotif.hintTr}`}
                className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#CBD5E1] transition-colors hover:border-white/[0.24]"
              >
                <span aria-hidden="true">🏛️</span>
                <select
                  aria-label="Proje Kültürel Mimari Motifi"
                  value={safeMotif.id}
                  onChange={(e) => onChangeCulturalMotif(e.target.value as CulturalMotifId)}
                  className="cursor-pointer bg-transparent text-xs font-medium text-[#E2E8F0] focus:outline-none"
                >
                  {CULTURAL_MOTIF_IDS.map((id) => (
                    <option key={id} value={id} className="bg-[#0F1522] text-[#F1F5F9]">
                      {CULTURAL_MOTIFS[id].nameTr}
                    </option>
                  ))}
                </select>
              </label>
            );
          })()}
          {!isProcessing && (
            <button
              type="button"
              onClick={() =>
                onOpenScriptArchitect ? onOpenScriptArchitect() : setScriptArchitectOpen(true)
              }
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/15 px-3.5 py-2 text-xs font-semibold text-[#FDE68A] transition-colors hover:border-[#D99B26]/70 hover:bg-[#D99B26]/25"
            >
              <span aria-hidden="true">✍️</span>
              <span>Senaryo Mimarı</span>
            </button>
          )}
          {onOpenTranscribeView && !isProcessing && (
            <button
              type="button"
              onClick={onOpenTranscribeView}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D99B26]/35 bg-[#D99B26]/10 px-3.5 py-2 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/60 hover:bg-[#D99B26]/20"
            >
              <FileText className="h-3.5 w-3.5 text-[#D99B26]" />
              <span>Transkript &amp; Plan Stüdyosu</span>
            </button>
          )}
          {hasExistingTimeline && !isProcessing && (
            <button
              type="button"
              onClick={onGoToExistingTimeline}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:bg-[#1A2230] hover:text-[#F1F5F9]"
            >
              <span>Kayıtlı Zaman Çizelgesine Dön</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Primary Card: Documentary Audio Upload */}
      <section className="rounded-lg border border-white/[0.08] bg-[#131924] p-6">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-[#F1F5F9]">
            <FileAudio className="h-4 w-4 text-[#D99B26]" />
            <span>Ses Dosyası</span>
          </div>
          <span className="font-mono text-[11px] text-[#64748B]">MP3 · WAV · M4A · AAC · FLAC</span>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setAudioDragOver(true);
          }}
          onDragLeave={() => setAudioDragOver(false)}
          onDrop={handleAudioDrop}
          onClick={() => !isProcessing && audioInputRef.current?.click()}
          className={`group flex min-h-[184px] cursor-pointer flex-col items-center justify-center rounded-md border border-dashed p-6 text-center transition-colors ${
            audioDragOver
              ? 'border-[#D99B26] bg-[#D99B26]/[0.06]'
              : audioFileName || hasServerAudio || srtSegments.length > 0 || timingPlanEntries.length > 0
                ? 'border-white/[0.14] bg-[#0B0F17]/70 hover:border-white/[0.24]'
                : 'border-white/[0.12] bg-[#0B0F17]/50 hover:border-[#D99B26]/50 hover:bg-[#0B0F17]'
          }`}
        >
          <input
            ref={audioInputRef}
            type="file"
            accept=".mp3,.wav,.m4a,.aac,.flac,.srt,.txt,audio/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleAudioOrSrtFile(file);
              e.target.value = '';
            }}
          />

          {audioFileName || hasServerAudio ? (
            <div className="w-full space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md border border-[#D99B26]/30 bg-[#D99B26]/10 text-[#D99B26]">
                <FileAudio className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <p
                  className="truncate px-2 text-sm font-medium text-[#F1F5F9]"
                  title={audioFileName || 'input.mp3'}
                >
                  {audioFileName || 'input.mp3'}
                </p>
                {totalAudioDuration > 0 && (
                  <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                    Toplam Süre: {formatMMSS(totalAudioDuration)} ({totalAudioDuration.toFixed(1)} sn)
                  </p>
                )}
                {!audioFile && hasServerAudio && (
                  <p className="mx-auto inline-flex items-center gap-1.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>✓ Proje sesi sunucuda hazır</span>
                  </p>
                )}
                {!audioFile && !hasServerAudio && (
                  <p className="mx-auto max-w-lg rounded border border-white/[0.12] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1]">
                    Ses dosyası bu projede diskte bulunamadı — tıklayıp bilgisayarınızdan seçebilirsiniz.
                  </p>
                )}
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <span className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] transition-all group-hover:border-white/25 group-hover:bg-white/[0.12]">
                  Dosyayı Değiştir
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClearAudio();
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-200 active:scale-[0.98]"
                >
                  Kaldır
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-md border border-white/[0.08] bg-[#1A2230] text-[#94A3B8] group-hover:text-[#D99B26]">
                <Upload className="h-4 w-4" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#E2E8F0]">
                  {srtSegments.length > 0 || timingPlanEntries.length > 0
                    ? 'İsteğe bağlı olarak belgesel ses dosyasını da ekleyebilirsiniz'
                    : 'Belgesel ses dosyasını buraya bırakın veya tıklayıp seçin'}
                </p>
                <p className="text-xs text-[#64748B]">
                  Görseller ve tüm medyalar Adım 02&apos;de YZ tarafından otonom üretilir
                </p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Collapsible Drawer: Advanced / Manual File Import (.SRT, .TXT) — closed by default */}
      <section className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#131924]">
        <button
          type="button"
          onClick={() => setShowAdvancedManualImport((prev) => !prev)}
          aria-expanded={showAdvancedManualImport}
          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.02]"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-[#CBD5E1]">
            {showAdvancedManualImport ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-[#D99B26]" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
            )}
            <span className="truncate">
              Gelişmiş / Manuel Dosya İçe Aktar (.SRT, .TXT)
            </span>
          </div>

          {manualAttachedParts.length > 0 && (
            <span className="shrink-0 rounded border border-[#D99B26]/30 bg-[#D99B26]/10 px-2 py-0.5 font-mono text-[10px] text-[#FDE68A]">
              {manualAttachedParts.join(' · ')}
            </span>
          )}
        </button>

        {showAdvancedManualImport && (
          <div className="grid grid-cols-1 gap-4 border-t border-white/[0.07] p-5 md:grid-cols-2">
            {/* Hidden Inputs */}
            <input
              ref={srtInputRef}
              type="file"
              accept=".srt,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadSrt(file);
                e.target.value = '';
              }}
            />
            <input
              ref={txtInputRef}
              type="file"
              accept=".txt,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadTimingPlan(file);
                e.target.value = '';
              }}
            />
            <input
              ref={selectiveSrtInputRef}
              type="file"
              accept=".srt,.json,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadSelectiveSrt(file);
                e.target.value = '';
              }}
            />
            <input
              ref={chaptersInputRef}
              type="file"
              accept=".txt,.ass,.srt,.json,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadChapterTitles(file);
                e.target.value = '';
              }}
            />

            {/* Column 1: .SRT & .TXT Timing Plan */}
            <div className="space-y-3">
              {srtSegments.length > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-[#0B0F17] px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-[#D99B26]" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#E2E8F0]">
                        {srtFileName || 'Hazır Transkript (.srt)'}
                      </p>
                      <p className="font-mono text-[11px] tabular-nums text-[#64748B]">
                        {srtSegments.length} zaman damgalı satır yüklendi
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onClearSrt}
                    title="SRT dosyasını kaldır"
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/50 px-3 py-2.5">
                  <span className="text-xs text-[#94A3B8]">Hazır transkript (.srt):</span>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => srtInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
                  >
                    <FileText className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>.SRT Yükle</span>
                  </button>
                </div>
              )}

              {timingPlanEntries.length > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-[#D99B26]/30 bg-[#0B0F17] px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <ListOrdered className="h-4 w-4 shrink-0 text-[#D99B26]" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#E2E8F0]">
                        {timingPlanFileName || 'Sahne Süre Planı (.txt)'}
                      </p>
                      <p className="font-mono text-[11px] tabular-nums text-[#D99B26]">
                        {timingPlanEntries.length} sahne süresi · toplam {formatMMSS(planTotalSec)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onClearTimingPlan}
                    title="Süre planı (.txt) dosyasını kaldır"
                    className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/50 px-3 py-2.5">
                  <span className="text-xs text-[#94A3B8]">Sahne süre planı (.txt):</span>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => txtInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
                  >
                    <ListOrdered className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>.TXT Yükle</span>
                  </button>
                </div>
              )}
            </div>

            {/* Column 2: Selective Dialogue .SRT & Chapter Titles */}
            <div className="space-y-3">
              {selectiveSubtitlesCount > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-[#D99B26]/30 bg-[#0B0F17] px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <MessageSquareQuote className="h-4 w-4 shrink-0 text-[#D99B26]" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#E2E8F0]">
                        {selectiveSrtFileName || 'Seçme Altyazı (Diyalog & Ayet)'}
                      </p>
                      <p className="font-mono text-[11px] tabular-nums text-[#D99B26]">
                        {selectiveSubtitlesCount} diyalog / ayet satırı yüklendi
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => selectiveSrtInputRef.current?.click()}
                      title="Başka bir seçme .SRT dosyası yükle"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
                    >
                      Değiştir
                    </button>
                    <button
                      type="button"
                      onClick={onClearSelectiveSrt}
                      title="Seçme altyazıyı kaldır"
                      className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/50 px-3 py-2.5">
                  <span className="text-xs text-[#94A3B8]">Seçme diyalog &amp; ayet (.srt):</span>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => selectiveSrtInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
                  >
                    <MessageSquareQuote className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Seçme .SRT Yükle</span>
                  </button>
                </div>
              )}

              {chapterTitlesCount > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-[#D99B26]/30 bg-[#0B0F17] px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Bookmark className="h-4 w-4 shrink-0 text-[#D99B26]" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#E2E8F0]">
                        {chapterTitlesFileName || 'Bölüm Başlıkları (Sol Alt Title)'}
                      </p>
                      <p className="font-mono text-[11px] tabular-nums text-[#D99B26]">
                        {chapterTitlesCount} bölüm başlığı yüklendi
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => chaptersInputRef.current?.click()}
                      title="Başka bir bölüm başlığı dosyası yükle"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] transition-all hover:border-white/25 hover:bg-white/[0.12] active:scale-[0.98]"
                    >
                      Değiştir
                    </button>
                    <button
                      type="button"
                      onClick={onClearChapterTitles}
                      title="Bölüm başlıklarını kaldır"
                      className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-300 active:scale-[0.98]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] bg-[#0B0F17]/50 px-3 py-2.5">
                  <span className="text-xs text-[#94A3B8]">Bölüm başlıkları (.txt / .ass):</span>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => chaptersInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
                  >
                    <Bookmark className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Başlık Yükle</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Error Message */}
      {errorMessage && (
        <div className="flex items-start gap-3 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <p className="leading-relaxed">{errorMessage}</p>
        </div>
      )}

      {/* Action Footer & Live Chunk Progress */}
      {showActionFooter && (
        <div className="rounded-lg border border-white/[0.08] bg-[#131924] p-5">
          {isProcessing ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
                  <span className="text-sm font-medium text-[#F1F5F9]">
                    {progress?.message || 'İşlem hazırlanıyor...'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCancelProcess}
                  className="rounded-md border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#94A3B8] transition-colors hover:border-rose-400/40 hover:text-rose-300"
                >
                  İptal Et
                </button>
              </div>

              {retryNotice !== null && (
                <p className="font-mono text-xs tabular-nums text-[#D99B26]">
                  {retryNotice.reason} — {retryNotice.secondsLeft} saniye sonra otomatik yeniden denenecek...
                </p>
              )}

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F17]">
                <div
                  className="h-full bg-[#D99B26] transition-all duration-300"
                  style={{ width: `${Math.max(6, progressPercent)}%` }}
                />
              </div>

              <p className="text-xs text-[#64748B]">
                Uzun belgesellerde zaman kaymasını önlemek için ses 5 dakikalık 16kHz mono WAV parçalarına
                bölünür ve Deepgram ile sırayla çözümlenir (parçalar arası 1 sn bekleme).
              </p>
            </div>
          ) : isAutonomousAudioOnlyMode ? (
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-0.5 text-xs text-[#94A3B8]">
                <p className="font-medium text-[#CBD5E1]">
                  {totalAudioDuration > 0
                    ? `Deepgram nova-3 ile otomatik Türkçe transkript ve YZ sahne planı · Ses: ${formatMMSS(totalAudioDuration)}`
                    : 'Deepgram nova-3 ile otomatik Türkçe transkript ve YZ sahne planı hazırlığı'}
                </p>
                <p className="font-mono text-[11px] tabular-nums text-[#64748B]">
                  {needsAudioReattach ? (
                    <span className="text-[#D99B26]">
                      Ses dosyasını seçin ({audioFileName})
                    </span>
                  ) : !audioFile && hasServerAudio ? (
                    <span className="text-emerald-300">
                      ✓ Proje sesi sunucuda hazır ({audioFileName || 'input.mp3'}) · Tek tıkla transkript çıkarabilirsiniz
                    </span>
                  ) : (
                    `Ses hazır (${audioFileName || 'input.mp3'}) · Görseller bir sonraki adımda YZ tarafından otomatik planlanır`
                  )}
                </p>
              </div>

              <button
                type="button"
                disabled={isProcessing}
                onClick={onStartProcess}
                className={`flex w-full items-center justify-center gap-2 rounded-md px-5 py-2.5 text-sm font-semibold transition-colors sm:w-auto ${
                  isReadyToProcess
                    ? 'cursor-pointer bg-[#D99B26] text-[#0B0F17] hover:bg-[#E5AA38]'
                    : 'cursor-pointer border border-white/[0.12] bg-[#1E293B] text-[#CBD5E1] hover:border-[#D99B26]/40 hover:text-[#F1F5F9]'
                }`}
              >
                <span>✨ Transkript Çıkar ve YZ Planına Geç</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-0.5 text-xs text-[#94A3B8]">
                <p className="font-medium text-[#CBD5E1]">
                  {timingPlanEntries.length > 0
                    ? 'Sahne Süre Planı (.TXT) yüklü — Transkript & Plan Stüdyosu üzerinden devam edebilirsiniz.'
                    : srtSegments.length > 0
                      ? 'Hazır .SRT yüklü — doğrudan YZ sahne planlamasına geçebilirsiniz.'
                      : 'Ses kaydınızla otomatik transkript ve YZ sahne planlamasına geçin.'}
                </p>
                <p className="font-mono text-[11px] tabular-nums text-[#64748B]">
                  {[
                    audioFileName ? `Ses: ${audioFileName}` : null,
                    srtSegments.length > 0 ? `.SRT: ${srtSegments.length} satır` : null,
                    timingPlanEntries.length > 0 ? `.TXT: ${timingPlanEntries.length} sahne` : null,
                    selectiveSubtitlesCount > 0 ? `Seçme Altyazı: ${selectiveSubtitlesCount}` : null,
                    chapterTitlesCount > 0 ? `Başlık: ${chapterTitlesCount}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>

              <button
                type="button"
                disabled={isProcessing}
                onClick={onStartProcess}
                className={`flex w-full items-center justify-center gap-2 rounded-md px-5 py-2.5 text-sm font-semibold transition-colors sm:w-auto ${
                  isReadyToProcess
                    ? 'cursor-pointer bg-[#D99B26] text-[#0B0F17] hover:bg-[#E5AA38]'
                    : 'cursor-pointer border border-white/[0.12] bg-[#1E293B] text-[#CBD5E1] hover:border-[#D99B26]/40 hover:text-[#F1F5F9]'
                }`}
              >
                <span>
                  {timingPlanEntries.length > 0
                    ? 'Süre Planı (.TXT) ile Devam Et'
                    : srtSegments.length > 0
                      ? 'Hazır .SRT ile YZ Planına Geç'
                      : '✨ Transkript Çıkar ve YZ Planına Geç'}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {!onOpenScriptArchitect && (
        <ScriptArchitectModal
          open={scriptArchitectOpen}
          settings={settings}
          onClose={() => setScriptArchitectOpen(false)}
        />
      )}
    </div>
  );
};
