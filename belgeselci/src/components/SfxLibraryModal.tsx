import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type {
  SfxLibraryCategoryStatus,
  SfxLibraryFileItem,
  SfxLibraryStatusResponse,
} from '../types/editor';
import {
  deleteRealSfxFile,
  fetchSfxLibraryStatus,
  uploadRealSfxFile,
} from '../services/editorApi';

interface SfxLibraryModalProps {
  open: boolean;
  status: SfxLibraryStatusResponse | null;
  onClose: () => void;
  onStatusChange: (next: SfxLibraryStatusResponse) => void;
}

type CategoryFilter = 'all' | 'ready' | 'empty';

function formatDurationSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '--';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const SfxLibraryModal: React.FC<SfxLibraryModalProps> = ({
  open,
  status,
  onClose,
  onStatusChange,
}) => {
  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [uploadingCategoryId, setUploadingCategoryId] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadCategoryRef = useRef<string | null>(null);

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlayingKey(null);
  };

  useEffect(() => {
    if (!open) {
      stopAudio();
      return;
    }
    let active = true;
    setIsRefreshing(true);
    setErrorMsg(null);
    void fetchSfxLibraryStatus()
      .then((res) => {
        if (active) onStatusChange(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'SFX kütüphanesi yüklenemedi.');
        }
      })
      .finally(() => {
        if (active) setIsRefreshing(false);
      });
    return () => {
      active = false;
      stopAudio();
    };
  }, [open]);

  const categories: SfxLibraryCategoryStatus[] = status?.categories || [];
  const totalCategories = status?.totalCategories || categories.length || 16;
  const readyCategories = status?.readyCategories || 0;
  const totalFiles = status?.totalFiles || 0;

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('tr-TR');
    return categories.filter((cat) => {
      if (filter === 'ready' && !cat.ready) return false;
      if (filter === 'empty' && cat.ready) return false;
      if (!q) return true;
      const haystack = `${cat.id} ${cat.labelTr} ${cat.descriptionTr} ${cat.keywordsTr.join(' ')} ${cat.keywordsEn.join(' ')}`.toLocaleLowerCase('tr-TR');
      return haystack.includes(q);
    });
  }, [categories, filter, searchQuery]);

  if (!open) return null;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setErrorMsg(null);
    try {
      const next = await fetchSfxLibraryStatus();
      onStatusChange(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Kütüphane yenilenemedi.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleTriggerUpload = (categoryId: string) => {
    pendingUploadCategoryRef.current = categoryId;
    fileInputRef.current?.click();
  };

  const handleFilesSelected = async (files: FileList | null) => {
    const categoryId = pendingUploadCategoryRef.current;
    pendingUploadCategoryRef.current = null;
    if (!categoryId || !files || files.length === 0) return;

    setErrorMsg(null);
    setUploadingCategoryId(categoryId);
    try {
      for (const file of Array.from(files)) {
        await uploadRealSfxFile(categoryId, file);
      }
      const next = await fetchSfxLibraryStatus();
      onStatusChange(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SFX dosyası yüklenemedi.');
    } finally {
      setUploadingCategoryId(null);
    }
  };

  const handleDeleteFile = async (categoryId: string, filename: string) => {
    const key = `${categoryId}/${filename}`;
    if (playingKey === key) stopAudio();
    setDeletingKey(key);
    setErrorMsg(null);
    try {
      await deleteRealSfxFile(categoryId, filename);
      const next = await fetchSfxLibraryStatus();
      onStatusChange(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SFX dosyası silinemedi.');
    } finally {
      setDeletingKey(null);
    }
  };

  const handleTogglePlay = (categoryId: string, file: SfxLibraryFileItem) => {
    const key = `${categoryId}/${file.name}`;
    if (playingKey === key) {
      stopAudio();
      return;
    }
    stopAudio();
    const url =
      file.url ||
      `/api/sfx-library/file/${encodeURIComponent(categoryId)}/${encodeURIComponent(file.name)}`;
    const audio = new Audio(url);
    audio.onended = () => setPlayingKey((prev) => (prev === key ? null : prev));
    audio.onerror = () => {
      setPlayingKey((prev) => (prev === key ? null : prev));
      setErrorMsg(`Önizleme oynatılamadı: ${file.name}`);
    };
    audioRef.current = audio;
    setPlayingKey(key);
    void audio.play().catch(() => {
      setPlayingKey(null);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Gerçek Sinematik SFX Kütüphanesi"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-amber-400/30 bg-[#0E1420] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp3,.wav,.ogg,.m4a,audio/*"
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-400/35 bg-amber-500/15 text-amber-300">
              <Volume2 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-[#F8FAFC]">
                  Gerçek Sinematik SFX Kütüphanesi
                </h2>
                <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-200">
                  {readyCategories}/{totalCategories} kategori hazır · {totalFiles} dosya
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Yalnızca yüklediğiniz gerçek <span className="font-mono text-[#CBD5E1]">.mp3/.wav/.ogg/.m4a</span> sesleri kullanılır; boş kategoriler sessizce atlanır (sıfır yapay ses).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => void handleRefresh()}
              className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.2] hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>Yenile</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Pencereyi kapat"
              className="rounded-md border border-white/[0.1] bg-[#0B0F17] p-1.5 text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.06] bg-[#0B0F17]/80 px-5 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Kategori veya anahtar kelime ara (örn. akbaba, ateş, adım, taş)..."
              className="w-full rounded-md border border-white/[0.1] bg-[#131924] py-1.5 pl-8 pr-3 text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#D99B26]/60 focus:outline-none"
            />
          </div>

          <div className="inline-flex items-center rounded-md border border-white/[0.1] bg-[#131924] p-0.5 text-xs">
            {(
              [
                { id: 'all', label: `Tümü (${totalCategories})` },
                { id: 'ready', label: `Hazır (${readyCategories})` },
                { id: 'empty', label: `Boş (${Math.max(0, totalCategories - readyCategories)})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  filter === tab.id
                    ? 'bg-[#D99B26]/20 text-[#FDE68A]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {errorMsg && (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-md border border-rose-500/35 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Categories Grid */}
        <div className="flex-1 overflow-y-auto p-5">
          {filteredCategories.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#131924]/50 p-8 text-center text-xs text-[#94A3B8]">
              Bu filtreyle eşleşen kategori bulunamadı.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredCategories.map((cat) => {
                const isUploadingThis = uploadingCategoryId === cat.id;
                return (
                  <div
                    key={cat.id}
                    className={`flex flex-col justify-between space-y-2.5 rounded-lg border p-3.5 transition-colors ${
                      cat.ready
                        ? 'border-emerald-500/30 bg-emerald-950/12'
                        : 'border-white/[0.07] bg-[#131924]/75'
                    }`}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="text-xs font-semibold text-[#F1F5F9]">{cat.labelTr}</h3>
                            {cat.ready ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                                <CheckCircle2 className="h-2.5 w-2.5" />
                                Hazır ({cat.files.length})
                              </span>
                            ) : (
                              <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[#64748B]">
                                Boş
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#94A3B8]">
                            {cat.descriptionTr}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={isUploadingThis}
                          onClick={() => handleTriggerUpload(cat.id)}
                          className="flex shrink-0 items-center gap-1 rounded-md border border-[#D99B26]/45 bg-[#D99B26]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#D99B26]/25 disabled:opacity-50"
                        >
                          {isUploadingThis ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Upload className="h-3 w-3" />
                          )}
                          <span>Yükle</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#64748B]">
                        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1.5 py-0.5 text-[#94A3B8]">
                          <FolderOpen className="h-2.5 w-2.5" />
                          sfx-library/{cat.id}/
                        </span>
                        <span>{cat.defaultDb} dB</span>
                        <span>· max {cat.maxDurationSec}s</span>
                      </div>
                    </div>

                    {/* Files in this category */}
                    {cat.files.length > 0 ? (
                      <div className="space-y-1 border-t border-white/[0.06] pt-2">
                        {cat.files.map((file) => {
                          const key = `${cat.id}/${file.name}`;
                          const isPlaying = playingKey === key;
                          const isDeleting = deletingKey === key;
                          return (
                            <div
                              key={file.name}
                              className="flex items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0B0F17] px-2 py-1.5 text-[11px]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleTogglePlay(cat.id, file)}
                                  title={isPlaying ? 'Durdur' : 'Dinle'}
                                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors ${
                                    isPlaying
                                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                                      : 'border-white/[0.1] bg-[#131924] text-[#CBD5E1] hover:border-amber-400/50 hover:text-amber-200'
                                  }`}
                                >
                                  {isPlaying ? (
                                    <Square className="h-2.5 w-2.5 fill-current" />
                                  ) : (
                                    <Play className="h-2.5 w-2.5 fill-current" />
                                  )}
                                </button>
                                <span
                                  className="truncate font-mono text-[#E2E8F0]"
                                  title={file.name}
                                >
                                  {file.name}
                                </span>
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                <span className="font-mono text-[10px] tabular-nums text-[#94A3B8]">
                                  {formatDurationSec(file.durationSec)}
                                </span>
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => void handleDeleteFile(cat.id, file.name)}
                                  title="Dosyayı sil"
                                  className="rounded p-1 text-[#64748B] transition-colors hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-40"
                                >
                                  {isDeleting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="border-t border-white/[0.05] pt-2 text-[10.5px] text-[#64748B]">
                        Dosya yok — bu kategori otomatik atlanır. İsterseniz 1 veya birden fazla{' '}
                        <span className="font-mono text-[#94A3B8]">.mp3/.wav</span> yükleyin.
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#131924] px-5 py-3">
          <span className="text-[11px] text-[#94A3B8]">
            💡 Aynı kategoriye birden fazla dosya eklerseniz sahneler arasında otomatik çeşitlendirilir.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#D99B26] px-4 py-1.5 text-xs font-semibold text-[#0B0F17] transition-colors hover:bg-[#E5AA38]"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
};
