import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  StockMediaCandidate,
  StockMediaKind,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  downloadStockMedia,
  searchStockMedia,
  StockDownloadResponse,
  StockDuplicateMediaError,
  uploadSceneMediaFile,
} from '../services/editorApi';

interface StockMediaPickerDrawerProps {
  scene: TimelineScene;
  mediaKind: StockMediaKind;
  projectSlug: string;
  studioFlow: StudioFlowSettings;
  initialQueryOverride?: string;
  projectUsedMediaKeys?: string[];
  onEnsureProjectSlug: () => Promise<string>;
  onSelectDownloaded: (
    downloaded: StockDownloadResponse,
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ) => void | Promise<void>;
  onClose: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  local: '⭐ Kendi Arşivim',
  pexels: 'Pexels (API-siz)',
  pixabay: 'Pixabay',
  wikimedia: 'Wikimedia',
};

const CandidateCard: React.FC<{
  candidate: StockMediaCandidate;
  mediaKind: StockMediaKind;
  isDownloading: boolean;
  canAppendClip: boolean;
  onPick: (mode: 'replace' | 'append_clip') => void;
}> = ({ candidate, mediaKind, isDownloading, canAppendClip, onPick }) => {
  const [hovering, setHovering] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isLocal = candidate.source === 'local';
  const renderVideoElement =
    mediaKind === 'video' && Boolean(candidate.previewUrl) && (isLocal || hovering);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (hovering) {
      el.currentTime = 0;
      void el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  }, [hovering]);

  return (
    <div
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      className={`group flex flex-col overflow-hidden rounded-md border transition-colors ${
        isLocal
          ? 'border-[#D99B26]/55 bg-[#151822] hover:border-[#F59E0B]'
          : 'border-white/[0.08] bg-[#0B0F17] hover:border-[#D99B26]/50'
      }`}
    >
      <div className="relative aspect-video w-full overflow-hidden bg-black">
        {renderVideoElement ? (
          <video
            ref={videoRef}
            src={candidate.previewUrl}
            poster={!isLocal && candidate.thumbnailUrl ? candidate.thumbnailUrl : undefined}
            muted
            loop
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        ) : candidate.thumbnailUrl ? (
          <img
            src={candidate.thumbnailUrl}
            alt={candidate.title}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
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
          <p className="mt-0.5 truncate text-[10px] text-[#64748B]" title={`${candidate.author} · ${candidate.license}`}>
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

export const StockMediaPickerDrawer: React.FC<StockMediaPickerDrawerProps> = ({
  scene,
  mediaKind,
  projectSlug,
  studioFlow,
  initialQueryOverride,
  projectUsedMediaKeys,
  onEnsureProjectSlug,
  onSelectDownloaded,
  onClose,
}) => {
  const initialQuery =
    (initialQueryOverride && initialQueryOverride.trim()) ||
    (scene.stockQueries && scene.stockQueries[0]) ||
    scene.cleanTitle ||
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

  const handleOpenPexelsBrowser = () => {
    const searchTerm = (query || initialQuery || 'nature landscape').trim();
    const pathPrefix = mediaKind === 'video' ? 'videos/' : '';
    const url = `https://www.pexels.com/search/${pathPrefix}${encodeURIComponent(searchTerm)}/?orientation=landscape`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleUploadLocalFile = async (file: File) => {
    setIsUploadingLocal(true);
    setError(null);
    setLastSuccessMsg(null);
    try {
      const activeSlug = projectSlug || (await onEnsureProjectSlug());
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
    void runSearch(initialQuery, 1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.id, mediaKind]);

  const handleDownloadCandidate = async (
    candidate: StockMediaCandidate,
    mode: 'replace' | 'append_clip'
  ) => {
    setDownloadingId(candidate.id);
    setError(null);
    setDuplicateWarning(null);
    setLastSuccessMsg(null);
    try {
      const activeSlug = projectSlug || (await onEnsureProjectSlug());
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
    mediaKind === 'video' && scene.videoClips && scene.videoClips.length > 0
  );

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mt-3 rounded-md border border-[#D99B26]/30 bg-[#0F1520] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2.5">
        <div className="flex items-center gap-2">
          {mediaKind === 'video' ? (
            <Film className="h-4 w-4 text-emerald-400" />
          ) : (
            <ImageIcon className="h-4 w-4 text-indigo-400" />
          )}
          <span className="text-xs font-semibold text-[#F1F5F9]">
            Sahne #{scene.orderNumber} —{' '}
            {mediaKind === 'video'
              ? 'Doğal Video Adayları (⭐ Kendi Arşivim → Pexels API-siz → Pixabay · Üzerine gelerek önizle)'
              : 'Doğal Resim Adayları (⭐ Kendi Arşivim → Pexels API-siz → Pixabay → Wikimedia)'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-[#94A3B8] hover:bg-white/[0.06] hover:text-[#F1F5F9]"
          aria-label="Aday çekmecesini kapat"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Search Bar & Query Suggestions */}
      <div className="mt-3 space-y-2">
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

      {/* Notices */}
      {lastSuccessMsg && (
        <div className="mt-2.5 flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-xs text-emerald-200">
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>{lastSuccessMsg}</span>
        </div>
      )}

      {duplicateWarning && (
        <div className="mt-2.5 flex items-start gap-2 rounded border border-amber-400/50 bg-rose-950/35 px-3 py-2 text-xs font-medium text-amber-100">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{duplicateWarning}</span>
        </div>
      )}

      {error && (
        <div className="mt-2.5 flex items-start gap-2 rounded border border-rose-500/30 bg-rose-950/25 px-3 py-1.5 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="mt-2.5 space-y-1 rounded border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200">
          {warnings.map((w, idx) => (
            <p key={idx}>{w}</p>
          ))}
        </div>
      )}

      {/* Results Grid */}
      <div className="mt-3">
        {!isSearching && hasSearched && (
          <div className="mb-2 text-[11px] text-[#94A3B8]">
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
          <>
            <div className="grid max-h-[420px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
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
              <div className="mt-3 flex justify-center">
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
          </>
        )}
      </div>
    </div>
  );
};
