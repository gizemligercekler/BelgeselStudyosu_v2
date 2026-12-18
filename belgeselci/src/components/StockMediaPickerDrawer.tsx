import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  Bot,
  Check,
  Download,
  ExternalLink,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ArchiveCleanNameSuggestion,
  ArchiveListStats,
  ArchiveManagedItem,
  ArchiveQualityFlag,
  EditorSettings,
  StockMediaCandidate,
  StockMediaKind,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  autoClassifyMediaIntake,
  cleanArchiveNamesApi,
  deduplicateArchiveItemsApi,
  deepAuditArchiveItemsApi,
  deleteArchiveItemsApi,
  dismissVisualPairApi,
  downloadStockMedia,
  exportAllProjectsMediaToArchiveApi,
  exportNon169ArchivePackApi,
  fetchArchiveItemsApi,
  fetchPendingMediaIntake,
  renameArchiveItemApi,
  replaceArchiveItemFileApi,
  scanVisualDuplicatesApi,
  searchStockMedia,
  StockDownloadResponse,
  StockDuplicateMediaError,
  uploadSceneMediaFile,
} from '../services/editorApi';
import {
  forceMuteVideoElement,
  handleForceMuteVideoEvent,
} from '../utils/videoMute';

export type MediaArchiveTab = 'pick' | 'manage';
type ArchiveFilterChip =
  | 'all'
  | 'image'
  | 'video'
  | 'problematic'
  | 'non_16_9'
  | 'visual_similar'
  | 'bad_name';

const ARCHIVE_INITIAL_PAGE_SIZE = 60;
const ARCHIVE_PAGE_STEP = 60;

const ARCHIVE_CLOSED_CATEGORIES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'Antik_Mimari', label: 'Antik Mimari (Antik_Mimari)' },
  { id: 'Bilim_ve_Astronomi', label: 'Bilim ve Astronomi (Bilim_ve_Astronomi)' },
  { id: 'Col_ve_Doga', label: 'Çöl ve Doğa (Col_ve_Doga)' },
  { id: 'Deniz_ve_Sehir', label: 'Deniz ve Şehir (Deniz_ve_Sehir)' },
  { id: 'Dinler_Tarihi', label: 'Dinler Tarihi (Dinler_Tarihi)' },
  { id: 'El_Yazmalari_ve_Metinler', label: 'El Yazmaları ve Metinler (El_Yazmalari_ve_Metinler)' },
  { id: 'Harita_ve_Arsiv', label: 'Harita ve Arşiv (Harita_ve_Arsiv)' },
  { id: 'Insan_ve_Portre', label: 'İnsan ve Portre (Insan_ve_Portre)' },
  { id: 'Savas_ve_Tarih', label: 'Savaş ve Tarih (Savas_ve_Tarih)' },
  { id: 'Soyut_ve_Atmosfer', label: 'Soyut ve Atmosfer (Soyut_ve_Atmosfer)' },
];

const ARCHIVE_CLOSED_ERAS: readonly string[] = [
  'Tarih Öncesi',
  'Neolitik Çağ',
  'Tunç Çağı',
  'Demir Çağı',
  'Antik Çağ',
  'Orta Çağ',
  'Yakın Çağ',
  'Modern Çağ',
  'Doğa / Zamansız',
];

interface StockMediaPickerDrawerProps {
  scene?: TimelineScene;
  mediaKind?: StockMediaKind;
  projectSlug: string;
  studioFlow?: StudioFlowSettings;
  editorSettings?: EditorSettings;
  initialQueryOverride?: string;
  projectUsedMediaKeys?: string[];
  initialTab?: MediaArchiveTab;
  standaloneModal?: boolean;
  pageMode?: boolean;
  isActivePage?: boolean;
  onBackgroundBusyChange?: (
    status: { active: boolean; label?: string; percent?: number } | null
  ) => void;
  onEnsureProjectSlug?: () => Promise<string>;
  onSelectDownloaded?: (
    downloaded: StockDownloadResponse,
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ) => void | Promise<void>;
  onArchiveUpdated?: () => void;
  onClose?: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  local: '⭐ Kendi Arşivim',
  pexels: 'Pexels (API-siz)',
  pixabay: 'Pixabay',
  wikimedia: 'Wikimedia',
};

const QUALITY_FLAG_META: Record<
  ArchiveQualityFlag,
  { label: string; className: string }
> = {
  corrupt: {
    label: 'Bozuk Görsel',
    className: 'border-rose-500/60 bg-rose-600/25 text-rose-100',
  },
  ok: {
    label: 'Temiz',
    className: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200',
  },
  low_res: {
    label: 'Düşük Çözünürlük',
    className: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  },
  non_16_9: {
    label: '16:9 Dışı',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  duplicate: {
    label: '%100 Birebir Kopya',
    className: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
  },
  bad_name: {
    label: 'Bozuk İsim',
    className: 'border-orange-500/45 bg-orange-500/20 text-orange-200',
  },
  untagged: {
    label: 'Etiketsiz',
    className: 'border-sky-500/35 bg-sky-500/15 text-sky-200',
  },
};

function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const CandidateCard: React.FC<{
  candidate: StockMediaCandidate;
  mediaKind: StockMediaKind;
  isDownloading: boolean;
  canAppendClip: boolean;
  onPick: (mode: 'replace' | 'append_clip') => void;
}> = ({ candidate, mediaKind, isDownloading, canAppendClip, onPick }) => {
  const [hovering, setHovering] = useState(false);
  const [imgError, setImgError] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isLocal = candidate.source === 'local';
  const renderVideoElement =
    mediaKind === 'video' && Boolean(candidate.previewUrl) && (isLocal || hovering);

  useEffect(() => {
    setImgError(false);
  }, [candidate.thumbnailUrl, candidate.id]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    forceMuteVideoElement(el);
    if (hovering) {
      el.currentTime = 0;
      void el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  }, [hovering]);

  return (
    <div
      data-testid="stock-candidate-card"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      className={`group min-w-0 flex flex-col overflow-hidden rounded-md border transition-colors ${
        isLocal
          ? 'border-[#D99B26]/55 bg-[#151822] hover:border-[#F59E0B]'
          : 'border-white/[0.08] bg-[#0B0F17] hover:border-[#D99B26]/50'
      }`}
    >
      <div className="relative shrink-0 aspect-video w-full overflow-hidden bg-black">
        {renderVideoElement ? (
          <video
            ref={videoRef}
            src={candidate.previewUrl}
            poster={!isLocal && candidate.thumbnailUrl ? candidate.thumbnailUrl : undefined}
            muted={true}
            loop
            playsInline
            preload="metadata"
            onLoadedMetadata={handleForceMuteVideoEvent}
            onPlay={handleForceMuteVideoEvent}
            className="h-full w-full object-cover"
          />
        ) : candidate.thumbnailUrl && !imgError ? (
          <img
            src={candidate.thumbnailUrl}
            alt={candidate.title}
            loading="lazy"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : imgError ? (
          <div
            data-testid="broken-media-placeholder"
            className="flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden bg-[#131924] px-3 text-center text-[#94A3B8]"
          >
            <AlertCircle className="h-5 w-5 shrink-0 text-rose-400/90" />
            <span className="max-w-full truncate text-[11px] font-medium text-rose-200">
              ⚠️ Görüntülenemeyen / Bozuk Dosya
            </span>
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[#475569]">
            {mediaKind === 'video' ? (
              <Film className="h-6 w-6" />
            ) : (
              <ImageIcon className="h-6 w-6" />
            )}
          </div>
        )}

        {/* Source & Resolution Badges */}
        <div className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1">
          <span
            className={
              isLocal
                ? 'rounded border border-[#D99B26]/60 bg-[#D99B26]/90 px-1.5 py-0.5 text-[10px] font-bold text-[#0B0F17] shadow-sm'
                : 'rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#E2E8F0]'
            }
          >
            {SOURCE_LABELS[candidate.source] || candidate.source}
          </span>
          <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#94A3B8]">
            {candidate.width}×{candidate.height}
          </span>
        </div>

        {mediaKind === 'video' && typeof candidate.durationSec === 'number' && (
          <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#FDE68A]">
            {Math.round(candidate.durationSec)} sn
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <div>
          <p className="line-clamp-1 text-xs font-medium text-[#E2E8F0]" title={candidate.title}>
            {candidate.title}
          </p>
          <p
            className="mt-0.5 truncate text-[10px] text-[#64748B]"
            title={`${candidate.author} · ${candidate.license}`}
          >
            {candidate.author} · {candidate.license}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isDownloading}
            onClick={() => onPick('replace')}
            className="flex flex-1 items-center justify-center gap-1 rounded bg-[#D99B26] px-2 py-1 text-[11px] font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38] disabled:opacity-50"
          >
            {isDownloading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Download className="h-3 w-3" />
            )}
            <span>{isLocal ? 'Arşivden Ata' : 'İndir & Ata'}</span>
          </button>

          {mediaKind === 'video' && canAppendClip && (
            <button
              type="button"
              disabled={isDownloading}
              onClick={() => onPick('append_clip')}
              title="Mevcut klibin arkasına 2. alt-klip olarak ekle"
              className="flex items-center gap-1 rounded border border-white/[0.12] bg-[#131924] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9] disabled:opacity-50"
            >
              <Plus className="h-3 w-3 text-[#D99B26]" />
              <span>+Klip</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const ArchiveManagerCard: React.FC<{
  item: ArchiveManagedItem;
  selected: boolean;
  isDeleting: boolean;
  isSavingEdit: boolean;
  isReplacingFile?: boolean;
  visualTwinMode?: boolean;
  forceContainPreview?: boolean;
  onToggleSelect: () => void;
  onSuggestCleanName: () => Promise<ArchiveCleanNameSuggestion | null>;
  onSaveEdit: (patch: {
    titleTr: string;
    category: string;
    era: string;
    tagsTr: string[];
    qualityNote: string;
    renameDiskFile: boolean;
  }) => Promise<void>;
  onReplaceFile?: (file: File) => Promise<void>;
  onDeleteSingle: () => Promise<void>;
}> = ({
  item,
  selected,
  isDeleting,
  isSavingEdit,
  isReplacingFile = false,
  visualTwinMode = false,
  forceContainPreview = false,
  onToggleSelect,
  onSuggestCleanName,
  onSaveEdit,
  onReplaceFile,
  onDeleteSingle,
}) => {
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [titleInput, setTitleInput] = useState(item.titleTr || item.filename || '');
  const [categoryInput, setCategoryInput] = useState(
    item.suggestedCategory || item.category || 'Antik_Mimari'
  );
  const [eraInput, setEraInput] = useState(item.era || '');
  const [tagsInput, setTagsInput] = useState((item.tagsTr || []).join(', '));
  const [noteInput, setNoteInput] = useState(item.qualityNote || '');
  const [renameDiskFile, setRenameDiskFile] = useState(
    Boolean(item.hasBadName || item.hasNonOfficialCategory)
  );
  const [isSuggestingName, setIsSuggestingName] = useState(false);
  const [suggestedFilenamePreview, setSuggestedFilenamePreview] = useState('');
  const [mediaLoadError, setMediaLoadError] = useState(false);
  const isNon169 = item.qualityFlags.includes('non_16_9');
  const useContainPreview = Boolean(forceContainPreview || isNon169);

  useEffect(() => {
    setMediaLoadError(false);
  }, [item.previewUrl, item.id]);

  useEffect(() => {
    setTitleInput(item.titleTr || item.filename || '');
    setCategoryInput(item.suggestedCategory || item.category || 'Antik_Mimari');
    setEraInput(item.era || '');
    setTagsInput((item.tagsTr || []).join(', '));
    setNoteInput(item.qualityNote || '');
    setRenameDiskFile(Boolean(item.hasBadName || item.hasNonOfficialCategory));
    setSuggestedFilenamePreview('');
  }, [
    item.titleTr,
    item.filename,
    item.category,
    item.suggestedCategory,
    item.hasNonOfficialCategory,
    item.era,
    item.tagsTr,
    item.qualityNote,
    item.hasBadName,
  ]);

  const handleSuggestClick = async () => {
    setIsSuggestingName(true);
    try {
      const sug = await onSuggestCleanName();
      if (sug) {
        setTitleInput(sug.titleTr);
        setCategoryInput(sug.category);
        setEraInput(sug.era);
        if (Array.isArray(sug.tagsTr) && sug.tagsTr.length > 0) {
          setTagsInput(sug.tagsTr.join(', '));
        }
        setSuggestedFilenamePreview(sug.suggestedFilename || '');
        setRenameDiskFile(true);
      }
    } finally {
      setIsSuggestingName(false);
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const tags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    await onSaveEdit({
      titleTr: titleInput.trim() || item.titleTr || item.filename,
      category: categoryInput.trim() || 'Antik_Mimari',
      era: eraInput.trim(),
      tagsTr: tags,
      qualityNote: noteInput.trim(),
      renameDiskFile,
    });
    setEditing(false);
  };

  const categoryHasOption = ARCHIVE_CLOSED_CATEGORIES.some((c) => c.id === categoryInput);
  const eraHasOption = ARCHIVE_CLOSED_ERAS.includes(eraInput);

  return (
    <div
      data-testid="archive-item-card"
      className={`min-w-0 flex flex-col overflow-hidden rounded-md border transition-colors ${
        selected
          ? 'border-[#D99B26]/70 bg-[#171C28]'
          : item.hasProblem
            ? 'border-amber-500/30 bg-[#101520] hover:border-amber-400/50'
            : item.hasBadName
              ? 'border-orange-500/35 bg-[#101520] hover:border-orange-400/55'
              : 'border-white/[0.08] bg-[#0B0F17] hover:border-white/[0.2]'
      }`}
    >
      {/* Media Preview */}
      <div className="relative shrink-0 aspect-video w-full overflow-hidden bg-black">
        {mediaLoadError ? (
          <div
            data-testid="broken-media-placeholder"
            className="flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden bg-[#131924] px-3 text-center text-[#94A3B8]"
          >
            <AlertCircle className="h-5 w-5 shrink-0 text-rose-400/90" />
            <span className="max-w-full truncate text-[11px] font-medium text-rose-200">
              ⚠️ Görüntülenemeyen / Bozuk Dosya
            </span>
          </div>
        ) : item.mediaKind === 'video' ? (
          <video
            src={item.previewUrl}
            muted={true}
            loop
            playsInline
            preload="metadata"
            onError={() => setMediaLoadError(true)}
            onLoadedMetadata={handleForceMuteVideoEvent}
            onPlay={handleForceMuteVideoEvent}
            onMouseEnter={(e) => {
              forceMuteVideoElement(e.currentTarget);
              void e.currentTarget.play().catch(() => undefined);
            }}
            onMouseLeave={(e) => {
              e.currentTarget.pause();
            }}
            className={`h-full w-full ${useContainPreview ? 'object-contain bg-black' : 'object-cover'}`}
          />
        ) : (
          <img
            src={item.previewUrl}
            alt={item.titleTr || item.filename}
            loading="lazy"
            onError={() => setMediaLoadError(true)}
            className={`h-full w-full ${useContainPreview ? 'object-contain bg-black' : 'object-cover'}`}
          />
        )}

        {/* Selection Checkbox */}
        <label className="absolute left-1.5 top-1.5 flex cursor-pointer items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-[#E2E8F0]">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            className="h-3 w-3 accent-[#D99B26]"
          />
          <span className="font-mono uppercase">{item.mediaKind === 'video' ? 'VID' : 'IMG'}</span>
        </label>

        {/* Dimensions, Aspect Ratio, Duration & Size */}
        <div className="pointer-events-none absolute right-1.5 top-1.5 flex flex-wrap items-center justify-end gap-1">
          {item.width > 0 && item.height > 0 && (
            <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#E2E8F0]">
              {item.width}×{item.height}
            </span>
          )}
          {visualTwinMode && item.width > 0 && item.height > 0 && (
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                item.qualityFlags.includes('non_16_9')
                  ? 'border-amber-400/50 bg-amber-500/25 text-amber-100'
                  : 'border-emerald-400/50 bg-emerald-500/25 text-emerald-100'
              }`}
            >
              {item.qualityFlags.includes('non_16_9') ? '16:9 Dışı' : '16:9'}
            </span>
          )}
          {item.mediaKind === 'video' && typeof item.durationSec === 'number' && item.durationSec > 0 && (
            <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#FDE68A]">
              {item.durationSec.toFixed(1)} sn
            </span>
          )}
          <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#94A3B8]">
            {formatFileSizeShort(item.sizeBytes)}
          </span>
        </div>

        {/* Quality Flags */}
        <div className="pointer-events-none absolute bottom-1.5 left-1.5 right-1.5 flex flex-wrap gap-1">
          {typeof item.visualSimilarityPct === 'number' && (
            <span className="rounded border border-cyan-400/50 bg-cyan-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-100 backdrop-blur-sm">
              🪞 %{item.visualSimilarityPct}
            </span>
          )}
          {item.qualityFlags.map((flag) => {
            const meta = QUALITY_FLAG_META[flag];
            return (
              <span
                key={flag}
                className={`rounded border px-1.5 py-0.5 text-[10px] font-medium backdrop-blur-sm ${meta.className}`}
              >
                {meta.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* Info & Actions */}
      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <div className="min-w-0">
          <p
            className="truncate text-xs font-medium text-[#E2E8F0]"
            title={item.titleTr || item.filename}
          >
            {item.titleTr || item.filename}
          </p>
          <p className="mt-0.5 truncate text-[10px] text-[#94A3B8]" title={item.relPath}>
            {item.category || 'genel'}
            {item.era ? ` · ${item.era}` : ''}
          </p>
          {item.tagsTr.length > 0 && (
            <p className="mt-1 line-clamp-1 text-[10px] text-[#64748B]">
              {item.tagsTr.slice(0, 5).join(', ')}
            </p>
          )}
          {item.qualityNote && (
            <p className="mt-1 line-clamp-1 text-[10px] italic text-amber-200/80">
              {item.qualityNote}
            </p>
          )}
        </div>

        {editing ? (
          <form onSubmit={(e) => void handleSubmitEdit(e)} className="space-y-1.5 border-t border-white/[0.08] pt-2">
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                placeholder="Temiz Türkçe ad (örn. Antik Taş Sunak)"
                className="min-w-0 flex-1 rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={isSuggestingName || isSavingEdit}
                onClick={() => void handleSuggestClick()}
                title="Kapalı Türkçe taksonomi ile temiz başlık, kategori ve dönem öner"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[#D99B26]/55 bg-[#D99B26]/15 px-2 py-1 text-[10px] font-semibold text-[#FDE68A] transition-all hover:border-[#D99B26]/80 hover:bg-[#D99B26]/25 active:scale-[0.98] disabled:opacity-50"
              >
                {isSuggestingName ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#D99B26]" />
                ) : (
                  <Sparkles className="h-3 w-3 text-[#D99B26]" />
                )}
                <span>✨ Temiz Türkçe Öner</span>
              </button>
            </div>
            {suggestedFilenamePreview && (
              <p className="truncate font-mono text-[10px] text-emerald-300/90">
                → {suggestedFilenamePreview}
              </p>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value)}
                aria-label="Kategori seçimi"
                className="rounded border border-white/[0.12] bg-[#0B0F17] px-1.5 py-1 text-[11px] text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
              >
                {!categoryHasOption && categoryInput && (
                  <option value={categoryInput}>{categoryInput}</option>
                )}
                {ARCHIVE_CLOSED_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <select
                value={eraInput}
                onChange={(e) => setEraInput(e.target.value)}
                aria-label="Dönem seçimi"
                className="rounded border border-white/[0.12] bg-[#0B0F17] px-1.5 py-1 text-[11px] text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
              >
                <option value="">Dönem Seç...</option>
                {!eraHasOption && eraInput && <option value={eraInput}>{eraInput}</option>}
                {ARCHIVE_CLOSED_ERAS.map((eraOpt) => (
                  <option key={eraOpt} value={eraOpt}>
                    {eraOpt}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="Etiketler (virgülle: tapınak, gece, fırtına)"
              className="w-full rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
            />
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Kalite notu (isteğe bağlı)"
              className="w-full rounded border border-white/[0.12] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#F1F5F9] focus:border-[#D99B26]/60 focus:outline-none"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[#94A3B8]">
              <input
                type="checkbox"
                checked={renameDiskFile}
                onChange={(e) => setRenameDiskFile(e.target.checked)}
                className="h-3 w-3 accent-[#D99B26]"
              />
              <span>Disk dosya adını da temizle (yalnızca media-library/)</span>
            </label>
            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded border border-white/[0.1] px-2 py-1 text-[10px] text-[#94A3B8] hover:text-[#F1F5F9]"
              >
                Vazgeç
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="flex items-center gap-1 rounded bg-[#D99B26] px-2.5 py-1 text-[10px] font-semibold text-[#0B0F17] hover:bg-[#E5AA38] disabled:opacity-50"
              >
                {isSavingEdit && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>Kaydet</span>
              </button>
            </div>
          </form>
        ) : confirmDelete ? (
          <div className="flex items-center justify-between gap-1.5 rounded border border-rose-500/40 bg-rose-950/30 px-2 py-1.5">
            <span className="text-[10px] text-rose-200">Yalnızca arşivden silinsin mi?</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded border border-white/[0.12] px-1.5 py-0.5 text-[10px] text-[#CBD5E1] hover:bg-white/[0.06]"
              >
                İptal
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  void onDeleteSingle().finally(() => setConfirmDelete(false));
                }}
                className="flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {isDeleting && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                <span>Sil</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.06] pt-2">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-[#F1F5F9]"
            >
              <Pencil className="h-3 w-3 text-[#D99B26]" />
              <span>Tasnif Et</span>
            </button>
            {item.mediaKind === 'image' && onReplaceFile && (isNon169 || forceContainPreview) && (
              <>
                <input
                  ref={replaceFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const selectedFile = e.target.files?.[0];
                    e.currentTarget.value = '';
                    if (selectedFile) {
                      void onReplaceFile(selectedFile);
                    }
                  }}
                />
                <button
                  type="button"
                  data-testid="archive-replace-16-9-btn"
                  disabled={isReplacingFile || isDeleting}
                  onClick={() => replaceFileInputRef.current?.click()}
                  title="Bu arşiv görselini yeni 16:9 dosya ile yerinde değiştir (başlık, kategori ve etiketler korunur; projeler etkilenmez)"
                  className="flex items-center justify-center gap-1 rounded border border-[#D99B26]/45 bg-[#D99B26]/15 px-2 py-1 text-[11px] font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/75 hover:bg-[#D99B26]/25 disabled:opacity-50"
                >
                  {isReplacingFile ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <span>🖼️ 16:9 Değiştir</span>
                  )}
                </button>
              </>
            )}
            <button
              type="button"
              disabled={isDeleting || isReplacingFile}
              onClick={() => setConfirmDelete(true)}
              title="Yalnızca media-library/ arşivinden sil (projeler etkilenmez)"
              className="flex items-center justify-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-200 transition-colors hover:border-rose-400/60 hover:bg-rose-500/20 disabled:opacity-50"
            >
              <span>🗑️ Bunu Sil</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const StockMediaPickerDrawer: React.FC<StockMediaPickerDrawerProps> = ({
  scene,
  mediaKind = 'image',
  projectSlug,
  studioFlow,
  editorSettings,
  initialQueryOverride,
  projectUsedMediaKeys,
  initialTab,
  standaloneModal = false,
  pageMode = false,
  isActivePage = true,
  onBackgroundBusyChange,
  onEnsureProjectSlug,
  onSelectDownloaded,
  onArchiveUpdated,
  onClose,
}) => {
  const isFullLayout = Boolean(pageMode || standaloneModal);
  const canPickForScene = Boolean(scene && onSelectDownloaded && !standaloneModal && !pageMode);
  const [activeTab, setActiveTab] = useState<MediaArchiveTab>(
    initialTab || (canPickForScene ? 'pick' : 'manage')
  );

  // --- Picker tab state ---
  const initialQuery =
    (initialQueryOverride && initialQueryOverride.trim()) ||
    (scene?.stockQueries && scene.stockQueries[0]) ||
    scene?.cleanTitle ||
    'ancient history';
  const [query, setQuery] = useState(initialQuery);
  const [activeSearchQuery, setActiveSearchQuery] = useState(initialQuery);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [filteredUsedCount, setFilteredUsedCount] = useState(0);
  const [candidates, setCandidates] = useState<StockMediaCandidate[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [isUploadingLocal, setIsUploadingLocal] = useState(false);
  const [lastSuccessMsg, setLastSuccessMsg] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // --- Archive Manager tab state ---
  const [archiveItems, setArchiveItems] = useState<ArchiveManagedItem[]>([]);
  const [archiveStats, setArchiveStats] = useState<ArchiveListStats | null>(null);
  const [archiveCategories, setArchiveCategories] = useState<string[]>([]);
  const [archiveEras, setArchiveEras] = useState<string[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [archiveFilterChip, setArchiveFilterChip] = useState<ArchiveFilterChip>('all');
  const [archiveCategoryFilter, setArchiveCategoryFilter] = useState('');
  const [archiveEraFilter, setArchiveEraFilter] = useState('');
  const [archiveSearch, setArchiveSearch] = useState('');
  const [archiveVisibleCount, setArchiveVisibleCount] = useState<number>(ARCHIVE_INITIAL_PAGE_SIZE);
  const archiveScrollRef = useRef<HTMLDivElement | null>(null);
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [isDeletingArchive, setIsDeletingArchive] = useState(false);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [replacingItemId, setReplacingItemId] = useState<string | null>(null);
  const [isExportingProject, setIsExportingProject] = useState(false);
  const [isCopyingNon169Pack, setIsCopyingNon169Pack] = useState(false);

  // v5.2.7 / v5.2.8: One-screen bulk operations (0-quota dedupe, batched live-progress intake classify, batched clean-names)
  const [pendingIntakeCount, setPendingIntakeCount] = useState<number>(0);
  const [manualReviewIntakeCount, setManualReviewIntakeCount] = useState<number>(0);
  const [confirmDeduplicateAll, setConfirmDeduplicateAll] = useState(false);
  const [isDeduplicatingAll, setIsDeduplicatingAll] = useState(false);
  const [isClassifyingIntake, setIsClassifyingIntake] = useState(false);
  const [intakeProgress, setIntakeProgress] = useState<{
    done: number;
    total: number;
    remaining: number;
    percent: number;
  } | null>(null);
  const [bulkCleanProgress, setBulkCleanProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  // v5.2.11: 0-quota perceptual dHash twin scan + optional resumable Deep Archive Audit
  const [visualScanProgress, setVisualScanProgress] = useState<{
    done: number;
    total: number;
    percent: number;
    groupsFound: number;
  } | null>(null);
  const [deepAuditProgress, setDeepAuditProgress] = useState<{
    done: number;
    total: number;
    percent: number;
    verified: number;
    fixed: number;
  } | null>(null);
  const [dismissingGroupId, setDismissingGroupId] = useState<string | null>(null);
  const hasLoadedArchiveRef = useRef<boolean>(false);
  const archiveLoadAbortRef = useRef<AbortController | null>(null);
  const archiveLoadSeqRef = useRef<number>(0);
  const bulkCleanAbortRef = useRef<AbortController | null>(null);
  const intakeAbortRef = useRef<AbortController | null>(null);
  const visualScanAbortRef = useRef<AbortController | null>(null);
  const deepAuditAbortRef = useRef<AbortController | null>(null);

  const activeBackgroundStatus = useMemo<{
    active: boolean;
    label?: string;
    percent?: number;
  } | null>(() => {
    if (intakeProgress !== null) {
      return {
        active: true,
        percent: intakeProgress.percent,
        label: `%${intakeProgress.percent}`,
      };
    }
    if (isClassifyingIntake) {
      return { active: true, label: 'Tasnif...' };
    }
    if (bulkCleanProgress !== null) {
      const pct =
        bulkCleanProgress.total > 0
          ? Math.min(100, Math.round((bulkCleanProgress.done / bulkCleanProgress.total) * 100))
          : 0;
      return { active: true, percent: pct, label: `%${pct}` };
    }
    if (visualScanProgress !== null) {
      return {
        active: true,
        percent: visualScanProgress.percent,
        label: `%${visualScanProgress.percent}`,
      };
    }
    if (deepAuditProgress !== null) {
      return {
        active: true,
        percent: deepAuditProgress.percent,
        label: `%${deepAuditProgress.percent}`,
      };
    }
    if (isExportingProject) {
      return { active: true, label: 'Aktarım...' };
    }
    if (isDeduplicatingAll) {
      return { active: true, label: 'Temizlik...' };
    }
    return null;
  }, [
    intakeProgress,
    isClassifyingIntake,
    bulkCleanProgress,
    visualScanProgress,
    deepAuditProgress,
    isExportingProject,
    isDeduplicatingAll,
  ]);

  const hasActiveArchiveTask = Boolean(activeBackgroundStatus?.active);

  useEffect(() => {
    if (!onBackgroundBusyChange) return;
    onBackgroundBusyChange(activeBackgroundStatus);
  }, [activeBackgroundStatus, onBackgroundBusyChange]);

  useEffect(() => {
    return () => {
      onBackgroundBusyChange?.(null);
      archiveLoadAbortRef.current?.abort();
      bulkCleanAbortRef.current?.abort();
      intakeAbortRef.current?.abort();
      visualScanAbortRef.current?.abort();
      deepAuditAbortRef.current?.abort();
    };
  }, [onBackgroundBusyChange]);

  const loadArchiveItems = useCallback(
    async (options?: { silent?: boolean; forceSpinner?: boolean }) => {
      archiveLoadAbortRef.current?.abort();
      const loadController = new AbortController();
      archiveLoadAbortRef.current = loadController;
      const loadSeq = ++archiveLoadSeqRef.current;

      const shouldShowSpinner =
        !options?.silent && (options?.forceSpinner === true || !hasLoadedArchiveRef.current);
      if (shouldShowSpinner) {
        setArchiveLoading(true);
      }
      setArchiveError(null);
      try {
        const kind =
          archiveFilterChip === 'image' || archiveFilterChip === 'video'
            ? archiveFilterChip
            : 'all';
        const quality =
          archiveFilterChip === 'problematic' ||
          archiveFilterChip === 'non_16_9' ||
          archiveFilterChip === 'visual_similar' ||
          archiveFilterChip === 'bad_name'
            ? archiveFilterChip
            : 'all';
        const [res, intakeRes] = await Promise.all([
          fetchArchiveItemsApi(
            {
              kind,
              quality,
              category: archiveCategoryFilter || undefined,
              era: archiveEraFilter || undefined,
              search: archiveSearch.trim() || undefined,
            },
            loadController.signal
          ),
          fetchPendingMediaIntake(loadController.signal).catch(() => null),
        ]);
        if (loadController.signal.aborted || loadSeq !== archiveLoadSeqRef.current) {
          return;
        }
        hasLoadedArchiveRef.current = true;
        setArchiveItems(res.items || []);
        setArchiveStats(res.stats || null);
        setArchiveCategories(res.categories || []);
        setArchiveEras(res.eras || []);
        if (intakeRes && typeof intakeRes.pendingCount === 'number') {
          setPendingIntakeCount(intakeRes.pendingCount);
          setManualReviewIntakeCount(
            typeof intakeRes.manualReviewCount === 'number' ? intakeRes.manualReviewCount : 0
          );
        }
        setSelectedArchiveIds((prev) => {
          const valid = new Set((res.items || []).map((it) => it.id));
          const next = new Set<string>();
          for (const id of prev) {
            if (valid.has(id)) next.add(id);
          }
          return next;
        });
      } catch (err) {
        if (
          loadController.signal.aborted ||
          loadSeq !== archiveLoadSeqRef.current ||
          (err as { name?: string })?.name === 'AbortError'
        ) {
          return;
        }
        setArchiveError(
          err instanceof Error ? err.message : 'Medya arşivi yüklenemedi.'
        );
      } finally {
        if (loadSeq === archiveLoadSeqRef.current) {
          if (archiveLoadAbortRef.current === loadController) {
            archiveLoadAbortRef.current = null;
          }
          if (shouldShowSpinner) {
            setArchiveLoading(false);
          }
        }
      }
    },
    [archiveFilterChip, archiveCategoryFilter, archiveEraFilter, archiveSearch]
  );

  useEffect(() => {
    setArchiveVisibleCount(ARCHIVE_INITIAL_PAGE_SIZE);
    if (archiveScrollRef.current) {
      archiveScrollRef.current.scrollTop = 0;
    }
  }, [archiveFilterChip, archiveCategoryFilter, archiveEraFilter, archiveSearch]);

  useEffect(() => {
    if (activeTab === 'manage') {
      void loadArchiveItems({ silent: hasLoadedArchiveRef.current });
    }
  }, [activeTab, loadArchiveItems]);

  const prevIsActivePageRef = useRef<boolean>(isActivePage);
  useEffect(() => {
    if (pageMode && isActivePage && !prevIsActivePageRef.current && activeTab === 'manage' && !hasActiveArchiveTask) {
      void loadArchiveItems({ silent: hasLoadedArchiveRef.current });
    }
    prevIsActivePageRef.current = isActivePage;
  }, [pageMode, isActivePage, activeTab, hasActiveArchiveTask, loadArchiveItems]);

  const handleToggleArchiveSelect = (id: string) => {
    setSelectedArchiveIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllProblematic = () => {
    const ids = archiveItems.filter((it) => it.hasProblem).map((it) => it.id);
    setSelectedArchiveIds(new Set(ids));
  };

  const handleSuggestArchiveCleanName = async (
    itemId: string
  ): Promise<ArchiveCleanNameSuggestion | null> => {
    setArchiveError(null);
    try {
      const res = await cleanArchiveNamesApi(
        {
          ids: [itemId],
          onlySuggest: true,
          renameDiskFile: true,
        },
        editorSettings
      );
      return res.suggestions?.[0] || null;
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Temiz Türkçe ad önerilemedi.');
      return null;
    }
  };

  const handleDeduplicateAll = async () => {
    if (isDeduplicatingAll) return;
    setIsDeduplicatingAll(true);
    setArchiveError(null);
    setArchiveNotice(null);
    try {
      const res = await deduplicateArchiveItemsApi({ dryRun: false });
      setConfirmDeduplicateAll(false);
      setArchiveNotice(`✓ ${res.summaryTr}`);
      await loadArchiveItems();
      onArchiveUpdated?.();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Duble temizliği sırasında hata oluştu.'
      );
    } finally {
      setIsDeduplicatingAll(false);
    }
  };

  const totalPendingIntakeCount = pendingIntakeCount + manualReviewIntakeCount;

  const handleStopClassifyIntake = () => {
    intakeAbortRef.current?.abort();
    intakeAbortRef.current = null;
    setIntakeProgress(null);
    setIsClassifyingIntake(false);
    setArchiveLoading(false);
    setArchiveNotice('⏹️ Tasnif anında durduruldu (mevcut liste korundu).');
  };

  const handleClassifyPendingIntake = async () => {
    if (isClassifyingIntake) return;
    setIsClassifyingIntake(true);
    setArchiveError(null);
    setArchiveNotice(null);

    const controller = new AbortController();
    intakeAbortRef.current = controller;

    let initialNormal = pendingIntakeCount;
    let initialManual = manualReviewIntakeCount;
    try {
      const fresh = await fetchPendingMediaIntake();
      initialNormal = fresh.pendingCount ?? 0;
      initialManual = fresh.manualReviewCount ?? 0;
      setPendingIntakeCount(initialNormal);
      setManualReviewIntakeCount(initialManual);
    } catch {
      // Fall back to current UI counts
    }

    const initialTotal = initialNormal + initialManual;
    if (initialTotal === 0) {
      setArchiveNotice('✓ Tasnif bekleyen yeni medya bulunamadı.');
      intakeAbortRef.current = null;
      setIsClassifyingIntake(false);
      return;
    }

    const INTAKE_BATCH_SIZE = 6;
    let totalMoved = 0;
    let totalDeduplicated = 0;
    let totalManualReview = 0;
    let totalDone = 0;
    let currentNormal = initialNormal;
    let currentManual = initialManual;
    let lastRemaining = initialTotal;
    const seenManualRelPaths = new Set<string>();
    let stoppedWithWarning: string | null = null;

    setIntakeProgress({
      done: 0,
      total: initialTotal,
      remaining: initialTotal,
      percent: 0,
    });

    try {
      while (!controller.signal.aborted) {
        const useManualReviewMode = currentNormal === 0 && currentManual > 0;
        const res = await autoClassifyMediaIntake(editorSettings, controller.signal, {
          maxItems: INTAKE_BATCH_SIZE,
          includeManualReview: useManualReviewMode,
          ...(useManualReviewMode && seenManualRelPaths.size > 0
            ? { excludeRelPaths: Array.from(seenManualRelPaths) }
            : {}),
        });

        totalMoved += res.moved || 0;
        totalDeduplicated += res.deduplicated || 0;
        totalManualReview += res.manualReviewNeeded || 0;

        if (useManualReviewMode && Array.isArray(res.attemptedRelPaths)) {
          for (const rel of res.attemptedRelPaths) {
            if (rel) seenManualRelPaths.add(rel);
          }
        }

        const batchProcessed =
          typeof res.processed === 'number'
            ? res.processed
            : (res.moved || 0) + (res.deduplicated || 0) + (res.manualReviewNeeded || 0);

        if (res.deferredLlmOffline) {
          stoppedWithWarning =
            res.warningMessage ||
            'Hydrogen ve Colab şu an çevrimdışı (izinsiz Flash kullanılmadı). Dosyalar güvenle beklemede bırakıldı.';
          break;
        }

        // Infinite-loop guard: if a batch makes zero progress, stop safely with a clear notice
        if (batchProcessed === 0) {
          if (res.status !== 'nothing_pending') {
            stoppedWithWarning =
              res.warningMessage ||
              'Kalan dosyalar bu pakette işlenemedi veya ertelendi; döngü güvenle durduruldu.';
          }
          break;
        }

        totalDone = Math.min(initialTotal, totalDone + batchProcessed);

        if (useManualReviewMode) {
          currentNormal = 0;
          currentManual =
            typeof res.remainingPendingCount === 'number'
              ? res.remainingPendingCount
              : Math.max(0, currentManual - batchProcessed);
          lastRemaining = currentManual;
        } else {
          currentNormal =
            typeof res.remainingPendingCount === 'number'
              ? res.remainingPendingCount
              : res.pendingCount ?? Math.max(0, currentNormal - batchProcessed);
          currentManual =
            typeof res.manualReviewCount === 'number' ? res.manualReviewCount : currentManual;
          lastRemaining = currentNormal + currentManual;
        }

        setPendingIntakeCount(currentNormal);
        setManualReviewIntakeCount(currentManual);

        const nextPercent =
          initialTotal > 0 ? Math.min(100, Math.round((totalDone / initialTotal) * 100)) : 100;
        setIntakeProgress({
          done: totalDone,
          total: initialTotal,
          remaining: Math.max(0, lastRemaining),
          percent: nextPercent,
        });

        if (lastRemaining <= 0) {
          break;
        }
      }

      if (controller.signal.aborted) {
        setArchiveNotice(
          `⏹️ Tasnif durduruldu (${totalDone}/${initialTotal} işlendi · ${totalMoved} taşındı${
            totalDeduplicated > 0 ? ` · ${totalDeduplicated} duble` : ''
          } · kalan ${lastRemaining}).`
        );
      } else if (stoppedWithWarning) {
        setArchiveError(stoppedWithWarning);
      } else {
        const parts: string[] = [];
        if (totalMoved > 0) parts.push(`${totalMoved} medya resmi kategoriye taşındı`);
        if (totalDeduplicated > 0) parts.push(`${totalDeduplicated} duble temizlendi`);
        if (totalManualReview > 0) {
          parts.push(`${totalManualReview} dosya _manuel_inceleme/ klasöründe kaldı`);
        }
        if (lastRemaining > 0) parts.push(`${lastRemaining} dosya beklemede`);
        setArchiveNotice(
          parts.length > 0
            ? `✓ Tasnif tamamlandı: ${parts.join(' · ')}.`
            : '✓ Tasnif bekleyen yeni medya bulunamadı.'
        );
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        setArchiveNotice(
          `⏹️ Tasnif durduruldu (${totalDone}/${initialTotal} işlendi · ${totalMoved} taşındı · kalan ${lastRemaining}).`
        );
      } else {
        setArchiveError(
          err instanceof Error ? err.message : 'Tasnif bekleyen dosyalar kategorize edilemedi.'
        );
      }
    } finally {
      if (intakeAbortRef.current === controller) {
        intakeAbortRef.current = null;
      }
      setIntakeProgress(null);
      setIsClassifyingIntake(false);
      if (!controller.signal.aborted) {
        await loadArchiveItems({ silent: true });
        onArchiveUpdated?.();
      }
    }
  };

  const handleBulkCleanBadNames = async () => {
    if (bulkCleanProgress !== null) return;
    setArchiveError(null);
    setArchiveNotice(null);

    let targetIds: string[] = [];
    try {
      const badList = await fetchArchiveItemsApi({ quality: 'bad_name' });
      targetIds = (badList.items || []).map((it) => it.id);
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Bozuk isimli dosyalar listelenemedi.'
      );
      return;
    }

    if (targetIds.length === 0) {
      setArchiveNotice('✓ Temizlenecek bozuk isimli dosya bulunamadı.');
      return;
    }

    const controller = new AbortController();
    bulkCleanAbortRef.current = controller;
    setBulkCleanProgress({ done: 0, total: targetIds.length });

    const BATCH_SIZE = 10;
    let cleanedTotal = 0;
    let errorTotal = 0;
    const errorDetails: string[] = [];

    try {
      for (let offset = 0; offset < targetIds.length; offset += BATCH_SIZE) {
        if (controller.signal.aborted) break;
        const batchIds = targetIds.slice(offset, offset + BATCH_SIZE);
        const res = await cleanArchiveNamesApi(
          {
            ids: batchIds,
            onlySuggest: false,
            renameDiskFile: true,
            useLlm: true,
          },
          editorSettings,
          controller.signal
        );
        if (controller.signal.aborted) break;
        cleanedTotal += res.cleanedCount || 0;
        const batchErrors = Array.isArray(res.errors) ? res.errors : [];
        errorTotal += batchErrors.length;
        for (const errItem of batchErrors) {
          const detail = String(errItem.errorDetail || errItem.reason || '').trim();
          if (detail) {
            errorDetails.push(`${errItem.id}: ${detail}`);
          }
        }
        const nextDone = Math.min(targetIds.length, offset + batchIds.length);
        setBulkCleanProgress({ done: nextDone, total: targetIds.length });
      }

      if (controller.signal.aborted) {
        setArchiveNotice(
          `⏹️ Toplu isim temizliği durduruldu (${cleanedTotal}/${targetIds.length} öğe güncellendi).`
        );
      } else {
        setArchiveNotice(
          `✓ ${cleanedTotal} bozuk arşiv ismi temiz Türkçe ad ve dosya adına dönüştürüldü${
            errorTotal > 0 ? ` (${errorTotal} hata)` : ''
          }.`
        );
        if (errorDetails.length > 0) {
          const preview = errorDetails.slice(0, 3).join(' · ');
          const extra = errorDetails.length > 3 ? ` (+${errorDetails.length - 3} daha)` : '';
          setArchiveError(`İsim temizliği hata detayı: ${preview}${extra}`);
        }
        await loadArchiveItems({ silent: true });
        onArchiveUpdated?.();
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        setArchiveNotice(
          `⏹️ Toplu isim temizliği durduruldu (${cleanedTotal}/${targetIds.length} öğe güncellendi).`
        );
      } else {
        setArchiveError(
          err instanceof Error ? err.message : 'Toplu isim temizliği sırasında hata oluştu.'
        );
      }
    } finally {
      if (bulkCleanAbortRef.current === controller) {
        bulkCleanAbortRef.current = null;
      }
      setBulkCleanProgress(null);
    }
  };

  const handleStopBulkClean = () => {
    bulkCleanAbortRef.current?.abort();
    bulkCleanAbortRef.current = null;
    setBulkCleanProgress(null);
    setArchiveLoading(false);
    setArchiveNotice('⏹️ Toplu isim temizliği anında durduruldu (mevcut liste korundu).');
  };

  const handleStopVisualScan = () => {
    visualScanAbortRef.current?.abort();
    visualScanAbortRef.current = null;
    setVisualScanProgress(null);
    setArchiveLoading(false);
    setArchiveNotice('⏹️ Görsel/Video ikiz taraması anında durduruldu (mevcut liste korundu).');
  };

  const handleScanVisualDuplicates = async () => {
    if (visualScanProgress !== null) return;
    setArchiveError(null);
    setArchiveNotice(null);

    const controller = new AbortController();
    visualScanAbortRef.current = controller;
    const totalHint = archiveStats?.total || archiveItems.length || 1;
    setVisualScanProgress({ done: 0, total: totalHint, percent: 0, groupsFound: 0 });

    const SCAN_BATCH_SIZE = 20;
    let lastGroupsCount = 0;
    let lastSimilarCount = 0;
    let lastTotal = totalHint;
    let lastCached = 0;

    try {
      while (!controller.signal.aborted) {
        const res = await scanVisualDuplicatesApi({ maxItems: SCAN_BATCH_SIZE }, controller.signal);
        lastTotal = res.totalMediaCount;
        lastCached = res.cachedCount;
        lastGroupsCount = res.groups.length;
        lastSimilarCount = res.similarItemCount;
        const pct =
          lastTotal > 0 ? Math.min(100, Math.round((lastCached / lastTotal) * 100)) : 100;
        setVisualScanProgress({
          done: lastCached,
          total: lastTotal,
          percent: pct,
          groupsFound: lastGroupsCount,
        });

        if (res.done || res.aborted || res.remainingToCompute === 0) {
          break;
        }
        if (res.computedNow === 0 && res.failedCount === 0) {
          break;
        }
      }

      if (controller.signal.aborted) {
        setArchiveNotice(
          `⏹️ Görsel/Video ikiz taraması durduruldu (${lastCached}/${lastTotal} önbellekte · ${lastGroupsCount} ikiz grubu).`
        );
      } else if (lastGroupsCount > 0) {
        setArchiveNotice(
          `✓ ${lastTotal} medya tarandı · ${lastGroupsCount} algısal ikiz grubunda ${lastSimilarCount} benzer öğe bulundu (hiçbir dosya otomatik silinmedi).`
        );
        setArchiveFilterChip('visual_similar');
        await loadArchiveItems({ silent: true });
      } else {
        setArchiveNotice(
          `✓ ${lastTotal} medya tarandı · algısal görsel/video ikizi bulunamadı (0 Kota).`
        );
        await loadArchiveItems({ silent: true });
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        setArchiveNotice(
          `⏹️ Görsel/Video ikiz taraması durduruldu (${lastCached}/${lastTotal} önbellekte).`
        );
      } else {
        setArchiveError(
          err instanceof Error ? err.message : 'Görsel/Video ikiz taraması başarısız oldu.'
        );
      }
    } finally {
      if (visualScanAbortRef.current === controller) {
        visualScanAbortRef.current = null;
      }
      setVisualScanProgress(null);
    }
  };

  const handleStopDeepAudit = () => {
    deepAuditAbortRef.current?.abort();
    deepAuditAbortRef.current = null;
    setDeepAuditProgress(null);
    setArchiveLoading(false);
    setArchiveNotice('⏹️ Derin İsim Denetimi anında durduruldu (mevcut liste korundu).');
  };

  const handleRunDeepArchiveAudit = async (options?: { restartFromScratch?: boolean }) => {
    if (deepAuditProgress !== null) return;
    setArchiveError(null);
    setArchiveNotice(null);

    const controller = new AbortController();
    deepAuditAbortRef.current = controller;

    const restartScope = Boolean(options?.restartFromScratch);
    const targetCategory = archiveCategoryFilter || undefined;
    const AUDIT_BATCH_SIZE = 6;

    let totalDone = 0;
    let totalVerified = 0;
    let totalFixed = 0;
    let totalScope = restartScope
      ? (archiveStats?.total ?? archiveItems.length)
      : (archiveStats?.unauditedDeepCount ??
        archiveStats?.deepUnauditedCount ??
        archiveStats?.total ??
        archiveItems.length);
    let lastRemaining = totalScope;
    let stoppedWarning: string | null = null;
    let firstPass = true;

    setDeepAuditProgress({
      done: 0,
      total: Math.max(1, totalScope),
      percent: 0,
      verified: 0,
      fixed: 0,
    });

    try {
      while (!controller.signal.aborted) {
        const res = await deepAuditArchiveItemsApi(
          {
            category: targetCategory,
            onlyUnaudited: true,
            maxItems: AUDIT_BATCH_SIZE,
            resetAuditMarks: firstPass && restartScope,
          },
          editorSettings,
          controller.signal
        );
        firstPass = false;

        totalVerified += res.verifiedCount || 0;
        totalFixed += res.fixedCount || 0;
        totalDone += res.processed || 0;
        totalScope = res.totalScopeCount || totalScope;
        lastRemaining = res.remainingCount ?? 0;

        const targetTotal = Math.max(1, totalDone + lastRemaining);
        const pct = Math.min(100, Math.round((totalDone / targetTotal) * 100));
        setDeepAuditProgress({
          done: totalDone,
          total: targetTotal,
          percent: pct,
          verified: totalVerified,
          fixed: totalFixed,
        });

        if (res.deferredLlmOffline) {
          stoppedWarning =
            res.warningMessage ||
            'Vision modeli şu an erişilemiyor. Kalan öğeler denetlenmeden güvenle korundu.';
          break;
        }

        if (res.processed === 0 || lastRemaining <= 0) {
          break;
        }
      }

      if (controller.signal.aborted) {
        setArchiveNotice(
          `⏹️ Derin İsim Denetimi durduruldu (${totalDone} işlendi · ✓ ${totalVerified} Doğrulandı · ✨ ${totalFixed} Düzeltildi · kalan ${lastRemaining} — kaldığı yerden devam edilebilir).`
        );
      } else if (stoppedWarning) {
        setArchiveError(stoppedWarning);
        await loadArchiveItems({ silent: true });
        onArchiveUpdated?.();
      } else if (totalDone === 0 && lastRemaining === 0) {
        setArchiveNotice(
          targetCategory
            ? `✓ "${targetCategory}" kategorisindeki tüm öğeler zaten denetlenmiş. Baştan taramak için "🔍 Derin İsim Denetimi (Baştan)" düğmesine tıklayabilirsiniz.`
            : '✓ Arşivdeki tüm öğeler zaten denetlenmiş. Baştan taramak için "🔍 Derin İsim Denetimi (Baştan)" düğmesine tıklayabilirsiniz.'
        );
        await loadArchiveItems({ silent: true });
      } else {
        setArchiveNotice(
          `✓ Derin İsim Denetimi tamamlandı: ${totalDone} öğe incelendi · ✓ ${totalVerified} Doğrulandı · ✨ ${totalFixed} Düzeltildi${
            lastRemaining > 0 ? ` · kalan ${lastRemaining}` : ''
          }.`
        );
        await loadArchiveItems({ silent: true });
        onArchiveUpdated?.();
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        setArchiveNotice(
          `⏹️ Derin İsim Denetimi durduruldu (${totalDone} işlendi · ✓ ${totalVerified} Doğrulandı · ✨ ${totalFixed} Düzeltildi · kalan ${lastRemaining}).`
        );
      } else {
        setArchiveError(
          err instanceof Error ? err.message : 'Derin İsim Denetimi sırasında hata oluştu.'
        );
      }
    } finally {
      if (deepAuditAbortRef.current === controller) {
        deepAuditAbortRef.current = null;
      }
      setDeepAuditProgress(null);
    }
  };

  const handleSaveArchiveEdit = async (
    itemId: string,
    patch: {
      titleTr: string;
      category: string;
      era: string;
      tagsTr: string[];
      qualityNote: string;
      renameDiskFile: boolean;
    }
  ) => {
    setSavingItemId(itemId);
    setArchiveError(null);
    try {
      const res = await renameArchiveItemApi(itemId, {
        titleTr: patch.titleTr,
        category: patch.category,
        era: patch.era,
        tagsTr: patch.tagsTr,
        qualityNote: patch.qualityNote,
        renameDiskFile: patch.renameDiskFile,
      });
      setArchiveItems((prev) => prev.map((it) => (it.id === itemId ? res.item : it)));
      setArchiveNotice(
        res.renamedOnDisk
          ? `✓ Temiz Türkçe ad kaydedildi: ${res.item.titleTr} (${res.newFilename})`
          : `✓ Arşiv tasnifi güncellendi: ${res.item.titleTr}`
      );
      void loadArchiveItems({ silent: true });
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Tasnif güncellenemedi.');
    } finally {
      setSavingItemId(null);
    }
  };

  const handleDismissVisualTwinGroup = async (groupId: string, items: ArchiveManagedItem[]) => {
    if (items.length < 2 || dismissingGroupId !== null) return;
    setDismissingGroupId(groupId);
    setArchiveError(null);
    setArchiveNotice(null);

    const memberIds = new Set(items.map((it) => it.id));
    const memberRelPaths = items.map((it) => it.relPath);
    const nonExactDroppedCount = items.filter((it) => !it.isDuplicate).length;

    // v5.2.14 Optimistic UI: clear twin badges & remove group immediately (0 spinner, 0 scroll loss)
    setArchiveItems((prev) => {
      const updated: ArchiveManagedItem[] = prev.map((it): ArchiveManagedItem => {
        if (!memberIds.has(it.id) && it.visualSimilarGroupId !== groupId) return it;
        return {
          ...it,
          visualSimilarGroupId: undefined,
          visualSimilarityPct: undefined,
          visualMatchReason: undefined,
        };
      });
      if (archiveFilterChip === 'visual_similar') {
        return updated.filter((it) => it.isDuplicate || Boolean(it.visualSimilarGroupId));
      }
      return updated;
    });

    setArchiveStats((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        visualSimilarCount: Math.max(0, (prev.visualSimilarCount ?? 0) - items.length),
        visualSimilarGroups: Math.max(0, (prev.visualSimilarGroups ?? 0) - 1),
        unifiedSimilarCount: Math.max(0, (prev.unifiedSimilarCount ?? 0) - nonExactDroppedCount),
        unifiedSimilarGroups: Math.max(0, (prev.unifiedSimilarGroups ?? 0) - 1),
      };
    });

    try {
      await dismissVisualPairApi({
        itemIds: Array.from(memberIds),
        relPaths: memberRelPaths,
      });
      setArchiveNotice(
        `✓ İkiz grubu kalıcı olarak ayrıldı (${items.length} dosya korundu; bir daha ikiz olarak gösterilmeyecek).`
      );
      void loadArchiveItems({ silent: true });
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'İkiz çifti ayrı tutulamadı.');
      void loadArchiveItems({ silent: true });
    } finally {
      setDismissingGroupId(null);
    }
  };

  const handleDeleteArchiveIds = async (ids: string[]) => {
    if (ids.length === 0) return;
    setIsDeletingArchive(true);
    setArchiveError(null);
    setArchiveNotice(null);
    try {
      const res = await deleteArchiveItemsApi(ids);
      const deletedIdSet = new Set(res.deletedIds && res.deletedIds.length > 0 ? res.deletedIds : ids);

      setSelectedArchiveIds((prev) => {
        const next = new Set(prev);
        for (const id of deletedIdSet) next.delete(id);
        return next;
      });
      setConfirmBulkDelete(false);

      // v5.2.14 Optimistic UI: remove deleted cards immediately & clean singleton twin/dup groups
      let removedVisualTotal = 0;
      let removedDupTotal = 0;
      let removedUnifiedTotal = 0;
      let removedImageCount = 0;
      let removedVideoCount = 0;

      setArchiveItems((prev) => {
        const deletedItems = prev.filter((it) => deletedIdSet.has(it.id));
        removedImageCount = deletedItems.filter((it) => it.mediaKind === 'image').length;
        removedVideoCount = deletedItems.filter((it) => it.mediaKind === 'video').length;

        const remaining = prev.filter((it) => !deletedIdSet.has(it.id));

        const visualCounts = new Map<string, number>();
        const dupCounts = new Map<string, number>();
        for (const it of remaining) {
          if (it.visualSimilarGroupId) {
            visualCounts.set(
              it.visualSimilarGroupId,
              (visualCounts.get(it.visualSimilarGroupId) || 0) + 1
            );
          }
          if (it.isDuplicate) {
            const dk = it.duplicateGroupHash || it.sha256 || it.id;
            dupCounts.set(dk, (dupCounts.get(dk) || 0) + 1);
          }
        }

        const prevVisualCount = prev.filter((it) => Boolean(it.visualSimilarGroupId)).length;
        const prevDupCount = prev.filter((it) => it.isDuplicate).length;
        const prevUnifiedCount = prev.filter(
          (it) => it.isDuplicate || Boolean(it.visualSimilarGroupId)
        ).length;

        const cleaned = remaining.map((it) => {
          let nextItem = it;
          if (
            nextItem.visualSimilarGroupId &&
            (visualCounts.get(nextItem.visualSimilarGroupId) || 0) < 2
          ) {
            const {
              visualSimilarGroupId: _gid,
              visualSimilarityPct: _pct,
              visualMatchReason: _reason,
              ...rest
            } = nextItem;
            nextItem = rest;
          }
          if (nextItem.isDuplicate) {
            const dk = nextItem.duplicateGroupHash || nextItem.sha256 || nextItem.id;
            if ((dupCounts.get(dk) || 0) < 2) {
              const { duplicateGroupHash: _dgh, ...rest } = nextItem;
              nextItem = {
                ...rest,
                isDuplicate: false,
                qualityFlags: rest.qualityFlags.filter((f) => f !== 'duplicate'),
              };
            }
          }
          return nextItem;
        });

        const nextVisualCount = cleaned.filter((it) => Boolean(it.visualSimilarGroupId)).length;
        const nextDupCount = cleaned.filter((it) => it.isDuplicate).length;
        const nextUnifiedCount = cleaned.filter(
          (it) => it.isDuplicate || Boolean(it.visualSimilarGroupId)
        ).length;
        removedVisualTotal = Math.max(0, prevVisualCount - nextVisualCount);
        removedDupTotal = Math.max(0, prevDupCount - nextDupCount);
        removedUnifiedTotal = Math.max(0, prevUnifiedCount - nextUnifiedCount);

        if (archiveFilterChip === 'visual_similar') {
          return cleaned.filter((it) => it.isDuplicate || Boolean(it.visualSimilarGroupId));
        }
        return cleaned;
      });

      setArchiveStats((prev) => {
        if (!prev) return prev;
        const delCount = res.deletedCount || deletedIdSet.size;
        return {
          ...prev,
          total: Math.max(0, prev.total - delCount),
          images: Math.max(0, prev.images - removedImageCount),
          videos: Math.max(0, prev.videos - removedVideoCount),
          duplicates: Math.max(0, prev.duplicates - removedDupTotal),
          visualSimilarCount: Math.max(0, (prev.visualSimilarCount ?? 0) - removedVisualTotal),
          unifiedSimilarCount: Math.max(0, (prev.unifiedSimilarCount ?? 0) - removedUnifiedTotal),
        };
      });

      const recycledCount = res.movedToRecycleBinCount ?? 0;
      setArchiveNotice(
        recycledCount > 0
          ? `✓ ${recycledCount} dosya Windows Geri Dönüşüm Kutusu'na gönderildi (projeleriniz etkilenmedi).`
          : `✓ ${res.deletedCount} dosya yalnızca media-library/ arşivinden silindi (projeleriniz etkilenmedi).`
      );
      void loadArchiveItems({ silent: true });
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Arşiv dosyası silinemedi.');
    } finally {
      setIsDeletingArchive(false);
    }
  };

  const handleExportAllProjectsToArchive = async () => {
    if (isExportingProject) return;
    setIsExportingProject(true);
    setArchiveError(null);
    setArchiveNotice(null);
    try {
      const res = await exportAllProjectsMediaToArchiveApi();
      setArchiveNotice(`✓ ${res.summaryTr}`);
      await loadArchiveItems();
      onArchiveUpdated?.();
    } catch (err) {
      setArchiveError(
        err instanceof Error
          ? err.message
          : 'Tüm projelerdeki medyalar kütüphaneye aktarılamadı.'
      );
    } finally {
      setIsExportingProject(false);
    }
  };

  const handleReplaceArchiveFile = async (itemId: string, file: File) => {
    setReplacingItemId(itemId);
    setArchiveError(null);
    setArchiveNotice(null);
    try {
      const prevWasNon169 =
        archiveItems.find((it) => it.id === itemId)?.qualityFlags.includes('non_16_9') ?? false;
      const res = await replaceArchiveItemFileApi(itemId, file);
      setArchiveItems((prev) => {
        const mapped = prev.map((it) => (it.id === itemId ? res.item : it));
        if (archiveFilterChip === 'non_16_9' && res.is16By9) {
          return mapped.filter((it) => it.id !== itemId);
        }
        return mapped;
      });
      if (prevWasNon169 && res.is16By9) {
        setArchiveStats((prev) => {
          if (!prev) return prev;
          const nextNon169 = Math.max(0, (prev.non16By9Count ?? prev.non169 ?? 0) - 1);
          return {
            ...prev,
            non169: nextNon169,
            non16By9Count: nextNon169,
          };
        });
        setSelectedArchiveIds((prev) => {
          if (!prev.has(itemId)) return prev;
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
      }
      setArchiveNotice(
        `✓ Görsel yerinde güncellendi: ${res.item.titleTr} (${res.width}×${res.height}${
          res.is16By9 ? ' · 16:9 ✓' : ' · hâlâ 16:9 Dışı'
        })`
      );
      void loadArchiveItems({ silent: true });
      onArchiveUpdated?.();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Arşiv görseli yeni dosya ile değiştirilemedi.'
      );
    } finally {
      setReplacingItemId(null);
    }
  };

  const handleCopyNon169Pack = async () => {
    if (isCopyingNon169Pack) return;
    setIsCopyingNon169Pack(true);
    setArchiveError(null);
    setArchiveNotice(null);
    try {
      const non169IdSet = new Set(
        archiveItems.filter((it) => it.qualityFlags.includes('non_16_9')).map((it) => it.id)
      );
      const selectedNon169 = Array.from(selectedArchiveIds).filter((id) => non169IdSet.has(id));
      const res = await exportNon169ArchivePackApi(
        selectedNon169.length > 0 ? { ids: selectedNon169 } : undefined
      );
      setArchiveNotice(
        res.copiedCount > 0
          ? `✓ ${res.copiedCount} adet 16:9 dışı görsel yalnızca KOPYA olarak çıkarıldı: ${res.targetFolderAbsPath}`
          : res.summaryTr
      );
    } catch (err) {
      setArchiveError(
        err instanceof Error
          ? err.message
          : 'Nano Banana 16:9 kopya paketi oluşturulamadı.'
      );
    } finally {
      setIsCopyingNon169Pack(false);
    }
  };

  // --- Picker handlers (unchanged behavior when scene is provided) ---
  const handleOpenPexelsBrowser = () => {
    const searchTerm = (query || initialQuery || 'nature landscape').trim();
    const pathPrefix = mediaKind === 'video' ? 'videos/' : '';
    const url = `https://www.pexels.com/search/${pathPrefix}${encodeURIComponent(searchTerm)}/?orientation=landscape`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleUploadLocalFile = async (file: File) => {
    if (!scene || !onSelectDownloaded) return;
    setIsUploadingLocal(true);
    setError(null);
    setLastSuccessMsg(null);
    try {
      const activeSlug =
        projectSlug || (onEnsureProjectSlug ? await onEnsureProjectSlug() : '');
      const suffix = mediaKind === 'video' ? 'a' : undefined;
      const uploaded = await uploadSceneMediaFile({
        projectSlug: activeSlug,
        file,
        mediaKind,
        sceneOrderNumber: scene.orderNumber,
        suffix,
      });
      const syntheticCandidate: StockMediaCandidate = {
        id: `local_upload_${Date.now()}`,
        source: 'local',
        mediaKind,
        title: file.name,
        thumbnailUrl: uploaded.previewUrl,
        previewUrl: uploaded.previewUrl,
        downloadUrl: uploaded.previewUrl,
        width: 1920,
        height: 1080,
        durationSec:
          typeof uploaded.durationSec === 'number' && uploaded.durationSec > 0
            ? uploaded.durationSec
            : undefined,
        author: 'Yerel Yükleme',
        license: 'Kişisel Dosya',
      };
      await onSelectDownloaded(uploaded, syntheticCandidate, 'replace');
      setLastSuccessMsg(`✓ Kaydedildi ve sahneye atandı: ${uploaded.relativePath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Yerel medya yüklenemedi.');
    } finally {
      setIsUploadingLocal(false);
    }
  };

  const runSearch = async (searchText: string, nextPage = 1, append = false) => {
    if (!scene || !studioFlow) return;
    const trimmed = searchText.trim();
    if (!trimmed) return;
    if (append) {
      setIsLoadingMore(true);
    } else {
      setIsSearching(true);
      setWarnings([]);
      setLastSuccessMsg(null);
      setActiveSearchQuery(trimmed);
    }
    setError(null);
    setDuplicateWarning(null);
    try {
      const existingIds = append ? candidates.map((c) => c.id) : undefined;
      const res = await searchStockMedia(
        {
          mediaKind,
          query: trimmed,
          page: nextPage,
          limit: 36,
          includeLocalLibrary: true,
          projectSlug: projectSlug || undefined,
          sceneId: scene.id,
          excludeSceneId: scene.id,
          sceneOrderNumber: scene.orderNumber,
          ...(projectUsedMediaKeys && projectUsedMediaKeys.length > 0
            ? { usedMediaKeys: projectUsedMediaKeys }
            : {}),
          ...(existingIds && existingIds.length > 0 ? { excludeCandidateIds: existingIds } : {}),
        },
        studioFlow
      );
      const incoming = res.results ?? res.candidates ?? [];
      if (append) {
        setCandidates((prev) => {
          const seen = new Set(prev.map((c) => c.id.toLowerCase()));
          const fresh = incoming.filter((c) => !seen.has(c.id.toLowerCase()));
          return [...prev, ...fresh];
        });
        setFilteredUsedCount((prev) => Math.max(prev, Number(res.filteredUsedCount) || 0));
      } else {
        setCandidates(incoming);
        setFilteredUsedCount(Number(res.filteredUsedCount) || 0);
        setWarnings(res.warnings || []);
      }
      setPage(Number(res.page) || nextPage);
      setHasMore(Boolean(res.hasMore));
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stok medya araması başarısız oldu.');
      if (!append) {
        setCandidates([]);
        setHasMore(false);
        setFilteredUsedCount(0);
      }
    } finally {
      if (append) {
        setIsLoadingMore(false);
      } else {
        setIsSearching(false);
      }
    }
  };

  useEffect(() => {
    if (canPickForScene && activeTab === 'pick') {
      void runSearch(initialQuery, 1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene?.id, mediaKind, canPickForScene]);

  const handleDownloadCandidate = async (
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ) => {
    if (!scene || !onSelectDownloaded) return;
    setDownloadingId(candidate.id);
    setError(null);
    setDuplicateWarning(null);
    setLastSuccessMsg(null);
    try {
      const activeSlug =
        projectSlug || (onEnsureProjectSlug ? await onEnsureProjectSlug() : '');
      const existingClipCount = scene.videoClips?.length || 0;
      const suffix =
        mediaKind === 'video'
          ? mode === 'append_clip'
            ? String.fromCharCode(97 + Math.min(25, existingClipCount))
            : 'a'
          : undefined;
      const downloaded = await downloadStockMedia({
        projectSlug: activeSlug,
        downloadUrl: candidate.downloadUrl,
        mediaKind,
        sceneOrderNumber: scene.orderNumber,
        sceneId: scene.id,
        excludeSceneId: scene.id,
        candidateId: candidate.id,
        filename: candidate.filename,
        source: candidate.source,
        suffix,
        ...(projectUsedMediaKeys && projectUsedMediaKeys.length > 0
          ? { usedMediaKeys: projectUsedMediaKeys }
          : {}),
      });
      await onSelectDownloaded(downloaded, candidate, mode);
      setLastSuccessMsg(`✓ Kaydedildi: ${downloaded.relativePath}`);
    } catch (err) {
      if (err instanceof StockDuplicateMediaError) {
        setDuplicateWarning(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Medya indirilemedi.');
      }
    } finally {
      setDownloadingId(null);
    }
  };

  const canAppendClip = Boolean(
    mediaKind === 'video' && scene?.videoClips && scene.videoClips.length > 0
  );

  const selectedCount = selectedArchiveIds.size;
  const problematicInViewCount = useMemo(
    () => archiveItems.filter((it) => it.hasProblem).length,
    [archiveItems]
  );
  const extraDuplicateCount = useMemo(() => {
    if (typeof archiveStats?.extraDuplicates === 'number') {
      return archiveStats.extraDuplicates;
    }
    if ((archiveStats?.duplicates ?? 0) > 1) {
      return archiveStats!.duplicates - 1;
    }
    return 0;
  }, [archiveStats]);
  const badNamesTotalCount = archiveStats?.badNames ?? 0;
  const unifiedSimilarTotalCount = useMemo(() => {
    if (typeof archiveStats?.unifiedSimilarCount === 'number') {
      return archiveStats.unifiedSimilarCount;
    }
    return (archiveStats?.duplicates ?? 0) + (archiveStats?.visualSimilarCount ?? 0);
  }, [archiveStats]);
  const unscannedVisualCount =
    typeof archiveStats?.unscannedVisualCount === 'number'
      ? archiveStats.unscannedVisualCount
      : Math.max(
          0,
          (archiveStats?.total ?? archiveItems.length) -
            (archiveStats?.visualFingerprintsCached ?? 0)
        );
  const deepAuditedCount = archiveStats?.deepAuditedCount ?? 0;
  const unauditedDeepCount =
    archiveStats?.unauditedDeepCount ??
    archiveStats?.deepUnauditedCount ??
    archiveStats?.total ??
    0;
  const unifiedTwinGroups = useMemo(() => {
    if (archiveFilterChip !== 'visual_similar') return [];
    interface UnifiedTwinGroup {
      groupId: string;
      kind: 'exact' | 'perceptual';
      similarityPct: number;
      matchReason: string;
      items: ArchiveManagedItem[];
    }
    const exactMap = new Map<string, UnifiedTwinGroup>();
    const perceptualMap = new Map<string, UnifiedTwinGroup>();

    for (const it of archiveItems) {
      if (it.isDuplicate) {
        const key = it.duplicateGroupHash || it.sha256 || it.id;
        const groupId = `exact_${key}`;
        const existing = exactMap.get(groupId);
        if (existing) {
          existing.items.push(it);
        } else {
          exactMap.set(groupId, {
            groupId,
            kind: 'exact',
            similarityPct: 100,
            matchReason: '%100 Birebir Kopya',
            items: [it],
          });
        }
      }
      if (it.visualSimilarGroupId) {
        const existing = perceptualMap.get(it.visualSimilarGroupId);
        if (existing) {
          existing.items.push(it);
          if ((it.visualSimilarityPct ?? 0) > existing.similarityPct) {
            existing.similarityPct = it.visualSimilarityPct ?? existing.similarityPct;
          }
        } else {
          perceptualMap.set(it.visualSimilarGroupId, {
            groupId: it.visualSimilarGroupId,
            kind: 'perceptual',
            similarityPct: it.visualSimilarityPct ?? 0,
            matchReason: it.visualMatchReason || 'Görsel İkiz (Format/Boyut)',
            items: [it],
          });
        }
      }
    }

    const exactGroups = Array.from(exactMap.values()).filter((g) => g.items.length >= 2);
    for (const g of exactGroups) {
      g.items.sort((a, b) => {
        const aOfficial = a.hasNonOfficialCategory ? 0 : 1;
        const bOfficial = b.hasNonOfficialCategory ? 0 : 1;
        if (bOfficial !== aOfficial) return bOfficial - aOfficial;
        const aClean = a.hasBadName ? 0 : 1;
        const bClean = b.hasBadName ? 0 : 1;
        if (bClean !== aClean) return bClean - aClean;
        return b.mtimeMs - a.mtimeMs;
      });
    }
    exactGroups.sort((a, b) => b.items.length - a.items.length || a.groupId.localeCompare(b.groupId));

    const perceptualGroups = Array.from(perceptualMap.values()).filter((g) => g.items.length >= 2);
    for (const g of perceptualGroups) {
      g.items.sort((a, b) => {
        const a169 = a.qualityFlags.includes('non_16_9') ? 0 : 1;
        const b169 = b.qualityFlags.includes('non_16_9') ? 0 : 1;
        if (b169 !== a169) return b169 - a169;
        const aArea = (a.width || 0) * (a.height || 0);
        const bArea = (b.width || 0) * (b.height || 0);
        if (bArea !== aArea) return bArea - aArea;
        return b.sizeBytes - a.sizeBytes;
      });
    }
    perceptualGroups.sort(
      (a, b) => b.similarityPct - a.similarityPct || a.groupId.localeCompare(b.groupId)
    );

    return [...exactGroups, ...perceptualGroups];
  }, [archiveFilterChip, archiveItems]);
  const displayedArchiveItems = useMemo(() => {
    if (archiveFilterChip === 'non_16_9') {
      return archiveItems.filter((it) => it.qualityFlags.includes('non_16_9'));
    }
    if (archiveFilterChip === 'image') {
      return archiveItems.filter((it) => it.mediaKind === 'image');
    }
    if (archiveFilterChip === 'video') {
      return archiveItems.filter((it) => it.mediaKind === 'video');
    }
    if (archiveFilterChip === 'problematic') {
      return archiveItems.filter((it) => it.hasProblem);
    }
    if (archiveFilterChip === 'bad_name') {
      return archiveItems.filter((it) => it.hasBadName);
    }
    return archiveItems;
  }, [archiveFilterChip, archiveItems]);

  const non16By9Count =
    archiveStats?.non16By9Count ??
    archiveStats?.non169 ??
    archiveItems.filter((it) => it.qualityFlags.includes('non_16_9')).length;
  const selectedNon169Count = useMemo(() => {
    if (selectedArchiveIds.size === 0) return 0;
    let c = 0;
    for (const it of displayedArchiveItems) {
      if (it.qualityFlags.includes('non_16_9') && selectedArchiveIds.has(it.id)) c += 1;
    }
    return c;
  }, [displayedArchiveItems, selectedArchiveIds]);

  const visibleArchiveItems = useMemo(
    () => displayedArchiveItems.slice(0, archiveVisibleCount),
    [displayedArchiveItems, archiveVisibleCount]
  );
  const remainingArchiveCount = Math.max(0, displayedArchiveItems.length - visibleArchiveItems.length);

  const content = (
    <div
      data-testid={pageMode ? 'archive-full-page-root' : undefined}
      onClick={pageMode ? undefined : (e) => e.stopPropagation()}
      className={
        pageMode
          ? 'mx-auto flex w-full max-w-[1680px] min-h-[calc(100vh-4.5rem)] flex-col px-4 py-4 xl:px-6'
          : standaloneModal
            ? 'flex h-[90vh] max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#D99B26]/35 bg-[#0F1520] p-4 shadow-2xl shadow-black/70'
            : 'mt-3 flex flex-col rounded-md border border-[#D99B26]/30 bg-[#0F1520] p-3.5'
      }
    >
      <div
        className={
          pageMode
            ? 'flex min-h-0 flex-1 flex-col rounded-xl border border-[#D99B26]/25 bg-[#0F1520] p-4 shadow-xl shadow-black/40'
            : 'flex min-h-0 flex-1 flex-col'
        }
      >
      {/* Header + Unified 2-Tab Switcher */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {canPickForScene ? (
            <div className="flex items-center rounded-md border border-white/[0.08] bg-[#0B0F17] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('pick')}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  activeTab === 'pick'
                    ? 'bg-[#D99B26] text-[#0B0F17]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
                <span>🔍 Sahneye Seç (Sahne #{scene?.orderNumber})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('manage')}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  activeTab === 'manage'
                    ? 'bg-[#D99B26] text-[#0B0F17]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                <FolderArchive className="h-3.5 w-3.5" />
                <span>🗂️ Arşivi Yönet &amp; Analiz Et</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <FolderArchive className="h-4 w-4 text-[#D99B26]" />
              <span className="text-sm font-semibold text-[#F1F5F9]">
                🗂️ Medya Arşivi Yönetim Merkezi
              </span>
              {archiveStats && (
                <span className="rounded border border-white/[0.08] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#94A3B8]">
                  {archiveStats.total} öğe · {formatFileSizeShort(archiveStats.totalSizeBytes)}
                </span>
              )}
            </div>
          )}

          {canPickForScene && activeTab === 'pick' && (
            <span className="text-[11px] text-[#94A3B8]">
              {mediaKind === 'video'
                ? '⭐ Kendi Arşivim → Pexels → Pixabay'
                : '⭐ Kendi Arşivim → Pexels → Pixabay → Wikimedia'}
            </span>
          )}
        </div>

        {!pageMode && onClose && (
          <button
            type="button"
            disabled={hasActiveArchiveTask}
            onClick={() => {
              if (!hasActiveArchiveTask) onClose();
            }}
            title={
              hasActiveArchiveTask
                ? 'Aktif arşiv işlemi devam ediyor — kapatmak için önce Durdur düğmesine basın'
                : 'Medya Arşivini kapat'
            }
            className="inline-flex cursor-pointer items-center justify-center rounded-md border border-white/[0.14] bg-white/[0.06] p-1 text-[#94A3B8] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Medya Arşivini kapat"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* TAB 1: PICK FOR SCENE */}
      {activeTab === 'pick' && canPickForScene && scene && (
        <div className="mt-3 flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 space-y-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept={
                mediaKind === 'video'
                  ? '.mp4,.mov,.webm,video/mp4,video/quicktime,video/webm'
                  : '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'
              }
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleUploadLocalFile(file);
                e.target.value = '';
              }}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch(query);
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="İngilizce arama sorgusu (örn. ancient roman ruins aerial)..."
                  className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-1.5 pl-8 pr-3 text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={isSearching || !query.trim()}
                className="flex items-center gap-1.5 rounded-md border border-[#D99B26]/50 bg-[#D99B26]/15 px-3 py-1.5 text-xs font-medium text-[#F1F5F9] transition-colors hover:bg-[#D99B26]/25 disabled:opacity-50"
              >
                {isSearching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
                ) : (
                  <Search className="h-3.5 w-3.5 text-[#D99B26]" />
                )}
                <span>Ara</span>
              </button>
              <button
                type="button"
                onClick={handleOpenPexelsBrowser}
                title="Bu sorguyu Pexels.com'da yatay (16:9) filtreli olarak tarayıcıda aç"
                className="flex items-center gap-1.5 rounded-md border border-emerald-400/35 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20"
              >
                <ExternalLink className="h-3.5 w-3.5 text-emerald-300" />
                <span>🌐 Pexels&apos;te Ara</span>
              </button>
              <button
                type="button"
                disabled={isUploadingLocal}
                onClick={() => uploadInputRef.current?.click()}
                title={
                  mediaKind === 'video'
                    ? 'Bilgisayarınızdan .mp4/.mov/.webm klip seçip tek tıkla bu sahneye ata'
                    : 'Bilgisayarınızdan .jpg/.png/.webp görsel seçip tek tıkla bu sahneye ata'
                }
                className="flex items-center gap-1.5 rounded-md border border-sky-400/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:border-sky-400/65 hover:bg-sky-500/25 disabled:opacity-50"
              >
                {isUploadingLocal ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
                ) : (
                  <Upload className="h-3.5 w-3.5 text-sky-300" />
                )}
                <span>📁 Bilgisayardan Yükle</span>
              </button>
            </form>

            {scene.stockQueries && scene.stockQueries.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] text-[#64748B]">Önerilen sorgular:</span>
                {scene.stockQueries.map((sq) => (
                  <button
                    key={sq}
                    type="button"
                    onClick={() => {
                      setQuery(sq);
                      void runSearch(sq);
                    }}
                    className={`rounded border px-2 py-0.5 text-[11px] transition-colors ${
                      query.trim().toLowerCase() === sq.trim().toLowerCase()
                        ? 'border-[#D99B26]/60 bg-[#D99B26]/15 text-[#FDE68A]'
                        : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {sq}
                  </button>
                ))}
              </div>
            )}
          </div>

          {lastSuccessMsg && (
            <div className="mt-2.5 shrink-0 flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-xs text-emerald-200">
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{lastSuccessMsg}</span>
            </div>
          )}

          {duplicateWarning && (
            <div className="mt-2.5 shrink-0 flex items-start gap-2 rounded border border-amber-400/50 bg-rose-950/35 px-3 py-2 text-xs font-medium text-amber-100">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{duplicateWarning}</span>
            </div>
          )}

          {error && (
            <div className="mt-2.5 shrink-0 flex items-start gap-2 rounded border border-rose-500/30 bg-rose-950/25 px-3 py-1.5 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="mt-2.5 shrink-0 space-y-1 rounded border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200">
              {warnings.map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
            </div>
          )}

          <div className="mt-3 flex min-h-0 flex-1 flex-col">
            {!isSearching && hasSearched && (
              <div className="mb-2 shrink-0 text-[11px] text-[#94A3B8]">
                <span className="font-medium text-[#E2E8F0]">{candidates.length} aday bulundu</span>
                {filteredUsedCount > 0 && (
                  <span className="text-amber-300/90">
                    {' '}
                    · Bu projede zaten kullanılan {filteredUsedCount} medya gizlendi (duble koruması aktif)
                  </span>
                )}
              </div>
            )}

            {isSearching ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#94A3B8]">
                <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
                <span>Yatay HD adaylar aranıyor...</span>
              </div>
            ) : candidates.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#64748B]">
                Bu sorgu için yatay HD aday bulunamadı. Farklı İngilizce anahtar kelimelerle tekrar deneyin.
              </div>
            ) : (
              <div
                data-testid="stock-grid-scroll-container"
                className={
                  standaloneModal
                    ? 'flex-1 min-h-0 overflow-y-auto pr-1'
                    : 'max-h-[460px] flex-1 min-h-0 overflow-y-auto pr-1'
                }
              >
                <div className="grid grid-cols-1 gap-3 auto-rows-max content-start sm:grid-cols-2 lg:grid-cols-3">
                  {candidates.map((cand) => (
                    <CandidateCard
                      key={cand.id}
                      candidate={cand}
                      mediaKind={mediaKind}
                      isDownloading={downloadingId === cand.id}
                      canAppendClip={canAppendClip}
                      onPick={(mode) => void handleDownloadCandidate(cand, mode)}
                    />
                  ))}
                </div>

                {hasMore && (
                  <div className="mt-3 flex justify-center pb-1">
                    <button
                      type="button"
                      disabled={isLoadingMore}
                      onClick={() => void runSearch(activeSearchQuery || query, page + 1, true)}
                      className="flex items-center gap-1.5 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/12 px-4 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/70 hover:bg-[#D99B26]/20 disabled:opacity-50"
                    >
                      {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />}
                      <span>{isLoadingMore ? 'Yükleniyor...' : '+ Daha Fazla Aday Yükle'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ARCHIVE MANAGEMENT & ANALYSIS CENTER */}
      {activeTab === 'manage' && (
        <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2.5">
          {/* 1-Line Reassurance Guarantee */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-emerald-950/20 px-3 py-1.5 text-[11px] text-emerald-200">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                Proje dosyalarınız kendi klasörlerinde güvenle kalır; arşivden silme mevcut projelerinizi etkilemez.
              </span>
            </div>

            <button
              type="button"
              data-testid="archive-export-all-projects-btn"
              disabled={
                isExportingProject ||
                isClassifyingIntake ||
                bulkCleanProgress !== null ||
                isDeduplicatingAll ||
                visualScanProgress !== null ||
                deepAuditProgress !== null
              }
              onClick={() => void handleExportAllProjectsToArchive()}
              title="Copy-Only: projects/ içindeki tüm projelerin images, ai_video ve stock klasörlerini tarar; kütüphanede henüz olmayan yeni medyaları yalnızca KOPYA olarak yeni_kategoriler/ tasnif kutusuna aktarır (projelere ASLA dokunmaz)"
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#D99B26]/55 bg-[#D99B26]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25 disabled:opacity-50"
            >
              {isExportingProject ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B26]" />
              ) : (
                <ArrowUpCircle className="h-3.5 w-3.5 text-[#D99B26]" />
              )}
              <span>
                {isExportingProject
                  ? 'Tüm Projeler Taranıyor...'
                  : '📦 Tüm Projelerdeki Medyaları Kütüphaneye Aktar'}
              </span>
            </button>
          </div>

          {/* v5.2.7: Single-Screen 3 Bulk Actions Bar (Deduplicate / Categorize Pending / Bulk Clean Names) */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-[#0B0F17] px-3 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              {/* 1. Categorize Pending Intake (Images + Videos) with live % + N/M + Stop */}
              {intakeProgress !== null ? (
                <div
                  data-testid="intake-classify-progress"
                  className="flex items-center gap-1.5 rounded-md border border-sky-400/50 bg-sky-500/15 px-2.5 py-1 text-sky-100"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
                  <span className="font-mono tabular-nums">
                    %{intakeProgress.percent} · {intakeProgress.done}/{intakeProgress.total} (kalan{' '}
                    {intakeProgress.remaining})
                  </span>
                  <button
                    type="button"
                    onClick={handleStopClassifyIntake}
                    className="ml-1 inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/35"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Durdur</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={
                    totalPendingIntakeCount === 0 ||
                    isClassifyingIntake ||
                    bulkCleanProgress !== null ||
                    isDeduplicatingAll
                  }
                  onClick={() => void handleClassifyPendingIntake()}
                  title={
                    manualReviewIntakeCount > 0
                      ? `yeni_kategoriler/ (${pendingIntakeCount} yeni + ${manualReviewIntakeCount} manuel inceleme) ve arşiv kökündeki medyaları 10 kapalı resmi kategoriye ve 20 maddelik ikonografi sözlüğüne göre otomatik tasnif et`
                      : 'yeni_kategoriler/ veya arşiv kökündeki bekleyen görsel ve videoları 10 kapalı resmi kategoriye ve 20 maddelik ikonografi sözlüğüne göre otomatik tasnif et'
                  }
                  className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors disabled:opacity-45 ${
                    totalPendingIntakeCount > 0
                      ? 'border-sky-400/50 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25'
                      : 'border-white/[0.08] bg-[#131924] text-[#94A3B8]'
                  }`}
                >
                  {isClassifyingIntake ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
                  ) : (
                    <Bot className="h-3.5 w-3.5 text-sky-300" />
                  )}
                  <span>
                    {isClassifyingIntake
                      ? 'Tasnif ediliyor...'
                      : `🤖 Tasnif Bekleyenleri Kategorize Et (${totalPendingIntakeCount})`}
                  </span>
                </button>
              )}

              {/* 2. Bulk Clean Broken Names + 0-Quota Mojibake Repair */}
              {bulkCleanProgress !== null ? (
                <div className="flex items-center gap-1.5 rounded-md border border-orange-400/45 bg-orange-500/15 px-2.5 py-1 text-orange-100">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-300" />
                  <span className="font-mono tabular-nums">
                    {bulkCleanProgress.done}/{bulkCleanProgress.total} işlendi...
                  </span>
                  <button
                    type="button"
                    onClick={handleStopBulkClean}
                    className="ml-1 inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/35"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Durdur</span>
                  </button>
                </div>
              ) : (
                badNamesTotalCount > 0 && (
                  <button
                    type="button"
                    disabled={isClassifyingIntake || isDeduplicatingAll}
                    onClick={() => void handleBulkCleanBadNames()}
                    title="Bozuk/mojibake/karışık arşiv isimlerini 10'arlı paketler halinde temiz Türkçeye ve disk dosya adına dönüştür"
                    className="flex items-center gap-1.5 rounded-md border border-orange-400/45 bg-orange-500/15 px-2.5 py-1 font-medium text-orange-100 transition-colors hover:bg-orange-500/25 disabled:opacity-45"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-orange-300" />
                    <span>✨ Bozuk İsimleri Toplu Temizle ({badNamesTotalCount})</span>
                  </button>
                )
              )}

              {/* 3. Smart 0-Quota Exact SHA-256 Deduplicate All (NEVER touches perceptual dHash twins) */}
              {extraDuplicateCount > 0 &&
                (confirmDeduplicateAll ? (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-950/35 px-2.5 py-1">
                    <span className="text-[11px] text-violet-100">
                      Yalnızca %100 SHA-256 birebir kopyalar temizlenir (algısal ikizlere dokunulmaz):{' '}
                      {extraDuplicateCount} fazla kopya arşivden silinsin mi?
                    </span>
                    <button
                      type="button"
                      disabled={isDeduplicatingAll}
                      onClick={() => setConfirmDeduplicateAll(false)}
                      className="rounded border border-white/[0.14] px-2 py-0.5 text-[10px] text-[#CBD5E1] hover:bg-white/[0.08]"
                    >
                      Vazgeç
                    </button>
                    <button
                      type="button"
                      disabled={isDeduplicatingAll}
                      onClick={() => void handleDeduplicateAll()}
                      className="flex items-center gap-1 rounded bg-violet-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                    >
                      {isDeduplicatingAll && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Evet, Birebir Kopyaları Sil</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="archive-dedupe-exact-btn"
                    disabled={
                      isDeduplicatingAll ||
                      isClassifyingIntake ||
                      bulkCleanProgress !== null ||
                      visualScanProgress !== null ||
                      deepAuditProgress !== null ||
                      isExportingProject
                    }
                    onClick={() => setConfirmDeduplicateAll(true)}
                    title="0 Kota: Yalnızca %100 birebir SHA-256 kopyalarda 1 ana kopyayı koruyup fazlaları güvenle siler (algısal dHash ikizlerine ASLA dokunmaz)"
                    className="flex items-center gap-1.5 rounded-md border border-violet-400/45 bg-violet-500/15 px-2.5 py-1 font-medium text-violet-100 transition-colors hover:bg-violet-500/25 disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-violet-300" />
                    <span>🧹 Birebir Kopyaları Temizle ({extraDuplicateCount})</span>
                  </button>
                ))}

              {/* 4. v5.2.11 — 0-Quota Perceptual Image & Trimmed-Video Twin Finder (`dHash`) */}
              {visualScanProgress !== null ? (
                <div
                  data-testid="visual-dhash-scan-progress"
                  className="flex items-center gap-1.5 rounded-md border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-cyan-100"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                  <span className="font-mono tabular-nums">
                    %{visualScanProgress.percent} · {visualScanProgress.done}/
                    {visualScanProgress.total}
                  </span>
                  <button
                    type="button"
                    onClick={handleStopVisualScan}
                    className="ml-1 inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/35"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Durdur</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="visual-twin-scan-btn"
                  disabled={
                    isClassifyingIntake ||
                    bulkCleanProgress !== null ||
                    isDeduplicatingAll ||
                    deepAuditProgress !== null ||
                    (archiveStats?.total ?? archiveItems.length) < 2
                  }
                  onClick={() => void handleScanVisualDuplicates()}
                  title="0 Kota (Çift-Eksen dHash + 8×8 RGB): Format/boyut değişmiş resimleri, 4:3→16:9 genişletilmiş kopyaları ve başı-sonu kesilmiş video ikizlerini 0 yanlış pozitif ile bulur (ASLA otomatik silmez)"
                  className="flex items-center gap-1.5 rounded-md border border-cyan-400/45 bg-cyan-500/15 px-2.5 py-1 font-medium text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:opacity-45"
                >
                  <span>
                    🪞 Görsel/Video İkiz Tara
                    {unscannedVisualCount > 0 ? ` (Kalan ${unscannedVisualCount})` : ''}
                  </span>
                </button>
              )}

              {/* 5. v5.2.11 / v5.2.13 — Optional Resumable Deep Archive Audit (Clean Button-Inline Counter, No Dropdown) */}
              {deepAuditProgress !== null ? (
                <div
                  data-testid="deep-archive-audit-progress"
                  className="flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1 text-emerald-100"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                  <span className="font-mono tabular-nums">
                    %{deepAuditProgress.percent} · {deepAuditProgress.done}/
                    {deepAuditProgress.total} · ✓ {deepAuditProgress.verified} Doğrulandı · ✨{' '}
                    {deepAuditProgress.fixed} Düzeltildi
                  </span>
                  <button
                    type="button"
                    onClick={handleStopDeepAudit}
                    className="ml-1 inline-flex items-center gap-1 rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/35"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Durdur</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="deep-audit-run-btn"
                    disabled={
                      isClassifyingIntake ||
                      bulkCleanProgress !== null ||
                      isDeduplicatingAll ||
                      visualScanProgress !== null ||
                      (archiveStats?.total ?? archiveItems.length) === 0
                    }
                    onClick={() =>
                      void handleRunDeepArchiveAudit({
                        restartFromScratch: unauditedDeepCount === 0,
                      })
                    }
                    title={
                      unauditedDeepCount > 0
                        ? `Kaldığı yerden devam eder (${unauditedDeepCount} denetlenmemiş öğe): Gerçek görsel/video karesini Vision + 22 maddelik İkonografi Sözlüğü ile denetler`
                        : 'Tüm arşiv denetlenmiş — tıklandığında seçili kapsamı baştan denetler'
                    }
                    className="flex items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:opacity-45"
                  >
                    <span>
                      🔍 Derin İsim Denetimi
                      {unauditedDeepCount > 0 ? ` (Kalan ${unauditedDeepCount})` : ' (Baştan)'}
                    </span>
                  </button>
                  {deepAuditedCount > 0 && unauditedDeepCount > 0 && (
                    <button
                      type="button"
                      data-testid="deep-audit-reset-btn"
                      disabled={
                        isClassifyingIntake ||
                        bulkCleanProgress !== null ||
                        isDeduplicatingAll ||
                        visualScanProgress !== null ||
                        (archiveStats?.total ?? archiveItems.length) === 0
                      }
                      onClick={() => void handleRunDeepArchiveAudit({ restartFromScratch: true })}
                      title={
                        archiveCategoryFilter
                          ? `Baştan Sıfırla: "${archiveCategoryFilter}" kategorisini baştan tara`
                          : 'Baştan Sıfırla: Tüm arşivi baştan tara'
                      }
                      aria-label="Derin İsim Denetimini Baştan Sıfırla"
                      className="flex items-center justify-center rounded-md border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-1 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-45"
                    >
                      ↺
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Filter Strip: Type / Quality / Category / Era / Search */}
          <div className="shrink-0 flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: `Tümü (${archiveStats?.total ?? archiveItems.length})` },
                  { id: 'image', label: `Görsel (${archiveStats?.images ?? 0})` },
                  { id: 'video', label: `Video (${archiveStats?.videos ?? 0})` },
                  {
                    id: 'non_16_9',
                    label: `📐 16:9 Dışı (${archiveStats?.non169 ?? archiveStats?.non16By9Count ?? 0})`,
                  },
                  {
                    id: 'problematic',
                    label: `Sorunlu/Düşük Kalite (${archiveStats?.problematic ?? 0})`,
                  },
                  {
                    id: 'visual_similar',
                    label: `🪞 Benzer / İkiz (${unifiedSimilarTotalCount})`,
                  },
                  { id: 'bad_name', label: `🏷️ Bozuk İsim (${archiveStats?.badNames ?? 0})` },
                ] as Array<{ id: ArchiveFilterChip; label: string }>
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setArchiveFilterChip(chip.id)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                    archiveFilterChip === chip.id
                      ? 'border-[#D99B26]/70 bg-[#D99B26]/20 text-[#FDE68A]'
                      : 'border-white/[0.08] bg-[#0B0F17] text-[#94A3B8] hover:border-white/[0.2] hover:text-[#F1F5F9]'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {archiveCategories.length > 0 && (
              <select
                value={archiveCategoryFilter}
                onChange={(e) => setArchiveCategoryFilter(e.target.value)}
                aria-label="Kategori filtresi"
                className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#E2E8F0] focus:border-[#D99B26]/60 focus:outline-none"
              >
                <option value="">Tüm Kategoriler</option>
                {archiveCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}

            {archiveEras.length > 0 && (
              <select
                value={archiveEraFilter}
                onChange={(e) => setArchiveEraFilter(e.target.value)}
                aria-label="Dönem filtresi"
                className="rounded-md border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] text-[#E2E8F0] focus:border-[#D99B26]/60 focus:outline-none"
              >
                <option value="">Tüm Dönemler</option>
                {archiveEras.map((era) => (
                  <option key={era} value={era}>
                    {era}
                  </option>
                ))}
              </select>
            )}

            <div className="relative min-w-[160px] flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                value={archiveSearch}
                onChange={(e) => setArchiveSearch(e.target.value)}
                placeholder="Arşivde ara (etiket, dosya, kategori)..."
                className="w-full rounded-md border border-white/[0.1] bg-[#0B0F17] py-1 pl-7 pr-2.5 text-[11px] text-[#F1F5F9] placeholder-[#475569] focus:border-[#D99B26]/60 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={archiveLoading}
              onClick={() => void loadArchiveItems({ forceSpinner: true })}
              title="Arşivi yeniden tara"
              className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#131924] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-white/[0.2] hover:text-[#F1F5F9] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${archiveLoading ? 'animate-spin' : ''}`} />
              <span>Yenile</span>
            </button>

            {archiveFilterChip === 'non_16_9' && (
              <button
                type="button"
                disabled={
                  isCopyingNon169Pack ||
                  archiveLoading ||
                  (selectedNon169Count > 0 ? false : non16By9Count === 0)
                }
                onClick={() => void handleCopyNon169Pack()}
                title="Orijinal dosyalara dokunmadan seçili veya tüm gerçek 16:9 dışı görselleri yalnızca KOPYA olarak media-library/_nano_banana_16_9_paket/ klasörüne çıkar"
                className="flex items-center gap-1.5 rounded-md border border-[#D99B26]/55 bg-[#D99B26]/18 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/30 disabled:opacity-45"
              >
                {isCopyingNon169Pack ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FDE68A]" />
                ) : (
                  <Package className="h-3.5 w-3.5 text-[#FDE68A]" />
                )}
                <span>
                  {isCopyingNon169Pack
                    ? 'Kopyalanıyor...'
                    : `📦 Nano Banana 16:9 Klasörüne Kopyala (${
                        selectedNon169Count > 0 ? selectedNon169Count : non16By9Count
                      })`}
                </span>
              </button>
            )}
          </div>

          {/* Bulk Selection Bar (appears cleanly only when items selected or problematic exist) */}
          {(selectedCount > 0 || problematicInViewCount > 0) && (
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-[#0B0F17] px-3 py-1.5 text-[11px]">
              <div className="flex items-center gap-2 text-[#94A3B8]">
                {selectedCount > 0 ? (
                  <span className="font-medium text-[#FDE68A]">{selectedCount} öğe seçili</span>
                ) : (
                  <span>{problematicInViewCount} sorunlu/tekrar öğe tespit edildi</span>
                )}
                {problematicInViewCount > 0 && selectedCount === 0 && (
                  <button
                    type="button"
                    onClick={handleSelectAllProblematic}
                    className="rounded border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20"
                  >
                    Sorunluları Seç ({problematicInViewCount})
                  </button>
                )}
                {selectedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedArchiveIds(new Set());
                      setConfirmBulkDelete(false);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] transition-all hover:border-white/25 hover:bg-white/[0.12] hover:text-[#F1F5F9] active:scale-[0.98]"
                  >
                    Seçimi Temizle
                  </button>
                )}
              </div>

              {selectedCount > 0 &&
                (confirmBulkDelete ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-rose-200">
                      {selectedCount} dosya yalnızca arşivden silinsin mi?
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDelete(false)}
                      className="rounded border border-white/[0.12] px-2 py-0.5 text-[10px] text-[#CBD5E1]"
                    >
                      İptal
                    </button>
                    <button
                      type="button"
                      disabled={isDeletingArchive}
                      onClick={() => void handleDeleteArchiveIds(Array.from(selectedArchiveIds))}
                      className="flex items-center gap-1 rounded bg-rose-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {isDeletingArchive && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Evet, Arşivden Sil</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmBulkDelete(true)}
                    className="flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Seçilenleri Arşivden Sil ({selectedCount})</span>
                  </button>
                ))}
            </div>
          )}

          {archiveNotice && (
            <div className="shrink-0 flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-xs text-emerald-200">
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{archiveNotice}</span>
            </div>
          )}

          {archiveError && (
            <div className="shrink-0 flex items-start gap-2 rounded border border-rose-500/30 bg-rose-950/25 px-3 py-1.5 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{archiveError}</span>
            </div>
          )}

          {/* Archive Cards Grid */}
          {archiveLoading ? (
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 py-10 text-xs text-[#94A3B8]">
              <Loader2 className="h-4 w-4 animate-spin text-[#D99B26]" />
              <span>Medya arşivi analiz ediliyor...</span>
            </div>
          ) : displayedArchiveItems.length === 0 ? (
            <div className="flex min-h-0 flex-1 items-center justify-center py-10 text-center text-xs text-[#64748B]">
              Bu filtreye uyan arşiv medyası bulunamadı.
            </div>
          ) : archiveFilterChip === 'visual_similar' ? (
            <div
              ref={archiveScrollRef}
              data-testid="archive-visual-twins-container"
              className={
                pageMode
                  ? 'flex-1 min-h-0 space-y-3 pr-0.5'
                  : standaloneModal
                    ? 'flex-1 min-h-0 overflow-y-auto pr-1 space-y-3'
                    : 'max-h-[460px] flex-1 min-h-0 overflow-y-auto pr-1 space-y-3'
              }
            >
              <div className="rounded-md border border-cyan-500/30 bg-cyan-950/20 px-3 py-1.5 text-[11px] text-cyan-100">
                🛡️ <strong>Birleşik Benzer / İkiz Karşılaştırması:</strong> Hem{' '}
                <strong className="text-violet-200">%100 Birebir Kopyalar (SHA-256)</strong> hem de
                algısal (<code className="text-cyan-200">dHash</code>) görsel/video ikizleri burada yan
                yana listelenir. Algısal ikizler asla otomatik silinmez; çözünürlük,{' '}
                <code>16:9</code> oranı, süre ve boyutuna göre inceleyip istemediğinize{' '}
                <strong>🗑️ Bunu Sil</strong> ya da ikisini de korumak için{' '}
                <strong>🤝 İkiz Değil (İkisini de Koru)</strong> diyebilirsiniz.
              </div>
              {unifiedTwinGroups.map((group, gIdx) => {
                const isExact = group.kind === 'exact';
                return (
                  <div
                    key={group.groupId}
                    data-testid={isExact ? 'exact-duplicate-group' : 'visual-twin-group'}
                    className={`rounded-lg border bg-[#0B0F17]/90 p-3 ${
                      isExact ? 'border-violet-500/35' : 'border-cyan-500/25'
                    }`}
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-[#F1F5F9]">
                          {isExact
                            ? `🪞 Birebir Kopya Grubu #${gIdx + 1}`
                            : `🪞 İkiz Grubu #${gIdx + 1}`}{' '}
                          ({group.items.length} öğe)
                        </span>
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            isExact
                              ? 'border-violet-400/50 bg-violet-500/20 text-violet-100'
                              : 'border-cyan-400/45 bg-cyan-500/20 text-cyan-100'
                          }`}
                        >
                          {isExact ? '%100 Birebir Kopya' : `%${group.similarityPct} Benzer`}
                        </span>
                        {!isExact && (
                          <span className="rounded border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                            {group.matchReason}
                          </span>
                        )}
                      </div>
                      {!isExact && (
                        <button
                          type="button"
                          data-testid="dismiss-visual-pair-btn"
                          disabled={dismissingGroupId === group.groupId}
                          onClick={() =>
                            void handleDismissVisualTwinGroup(group.groupId, group.items)
                          }
                          title="Bu gruptaki öğeleri ikiz olarak eşleştirme; kalıcı olarak ayrı tut (dosyalar silinmez)"
                          className="flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <span>🤝 İkiz Değil (İkisini de Koru)</span>
                        </button>
                      )}
                    </div>
                    <div
                      className={`grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 ${
                        pageMode ? 'xl:grid-cols-4 ' : ''
                      }auto-rows-max content-start`}
                    >
                      {group.items.map((item) => (
                        <ArchiveManagerCard
                          key={`${group.groupId}_${item.id}`}
                          item={item}
                          selected={selectedArchiveIds.has(item.id)}
                          isDeleting={isDeletingArchive}
                          isSavingEdit={savingItemId === item.id}
                          visualTwinMode={true}
                          onToggleSelect={() => handleToggleArchiveSelect(item.id)}
                          onSuggestCleanName={() => handleSuggestArchiveCleanName(item.id)}
                          onSaveEdit={(patch) => handleSaveArchiveEdit(item.id, patch)}
                          onDeleteSingle={() => handleDeleteArchiveIds([item.id])}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              ref={archiveScrollRef}
              data-testid="archive-grid-scroll-container"
              className={
                pageMode
                  ? 'flex-1 min-h-0 pr-0.5'
                  : standaloneModal
                    ? 'flex-1 min-h-0 overflow-y-auto pr-1'
                    : 'max-h-[460px] flex-1 min-h-0 overflow-y-auto pr-1'
              }
            >
              <div
                data-testid="archive-cards-grid"
                className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 ${
                  pageMode ? 'xl:grid-cols-4 2xl:grid-cols-5 ' : isFullLayout ? 'xl:grid-cols-4 ' : ''
                }gap-3 auto-rows-max content-start`}
              >
                {visibleArchiveItems.map((item) => (
                  <ArchiveManagerCard
                    key={item.id}
                    item={item}
                    selected={selectedArchiveIds.has(item.id)}
                    isDeleting={isDeletingArchive}
                    isSavingEdit={savingItemId === item.id}
                    isReplacingFile={replacingItemId === item.id}
                    forceContainPreview={archiveFilterChip === 'non_16_9'}
                    onToggleSelect={() => handleToggleArchiveSelect(item.id)}
                    onSuggestCleanName={() => handleSuggestArchiveCleanName(item.id)}
                    onSaveEdit={(patch) => handleSaveArchiveEdit(item.id, patch)}
                    onReplaceFile={(file) => handleReplaceArchiveFile(item.id, file)}
                    onDeleteSingle={() => handleDeleteArchiveIds([item.id])}
                  />
                ))}
              </div>

              {remainingArchiveCount > 0 && (
                <div
                  data-testid="archive-pagination-controls"
                  className="mt-4 flex flex-wrap items-center justify-center gap-2 border-t border-white/[0.07] py-3"
                >
                  <span className="text-[11px] text-[#94A3B8]">
                    Gösterilen:{' '}
                    <strong className="font-mono text-[#E2E8F0]">{visibleArchiveItems.length}</strong>{' '}
                    / <span className="font-mono">{displayedArchiveItems.length}</span> öğe
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setArchiveVisibleCount((prev) =>
                        Math.min(displayedArchiveItems.length, prev + ARCHIVE_PAGE_STEP)
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#D99B26]/50 bg-[#D99B26]/15 px-3.5 py-1.5 text-xs font-medium text-[#FDE68A] transition-colors hover:border-[#D99B26]/80 hover:bg-[#D99B26]/25"
                  >
                    <span>
                      Daha Fazla Göster (+{Math.min(ARCHIVE_PAGE_STEP, remainingArchiveCount)} ·
                      Kalan {remainingArchiveCount})
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setArchiveVisibleCount(displayedArchiveItems.length)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.14] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/25 hover:bg-white/[0.1] hover:text-[#F1F5F9]"
                  >
                    <span>Tümünü Göster ({displayedArchiveItems.length})</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );

  if (standaloneModal && !pageMode) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Medya Arşivi Yönetim Merkezi"
        onClick={() => {
          if (!hasActiveArchiveTask) onClose?.();
        }}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4 backdrop-blur-sm"
      >
        {content}
      </div>
    );
  }

  return content;
};
