import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Clock,
  Code2,
  ExternalLink,
  Eye,
  Image as ImageIcon,
  Loader2,
  Palette,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { TimelineScene } from '../types/editor';
import { formatMMSS, resolveSceneMediaType } from '../utils/timelineMath';
import {
  buildProjectMediaUrl,
  getMotionBackdropImagePath,
  MOTION_TEMPLATE_LABELS,
} from '../utils/sceneMediaMeta';
import { VisionAuditResponse } from '../services/editorApi';

export type RetouchModalTab = 'ai_images' | 'custom_html';

interface VisualTextRetouchModalProps {
  open: boolean;
  initialTab?: RetouchModalTab;
  projectSlug: string;
  scenes: TimelineScene[];
  imageUrlByFilename: Map<string, string>;
  imageUrlByOrderNumber: Map<number, string>;
  mediaCacheBust: number;
  readyNaturalScenesCount: number;
  isRunningVisionAudit: boolean;
  visionAuditReport: VisionAuditResponse | null;
  onClose: () => void;
  onOpenVisionAudit: () => void;
  onRunVisionAudit: () => void;
  onJumpToScene: (scene: TimelineScene) => void;
  onEditMotionSceneText: (scene: TimelineScene) => void;
  onOpenAiBotTools: () => void;
  onReattachLocalImages: () => void;
}

function isCustomHtmlScene(scene: TimelineScene): boolean {
  if (resolveSceneMediaType(scene) !== 'motion_graphic') return false;
  const spec = scene.motionSpec;
  return Boolean(
    spec?.template === 'custom_html' || spec?.customHtmlPath || spec?.inlineHtml
  );
}

export const VisualTextRetouchModal: React.FC<VisualTextRetouchModalProps> = ({
  open,
  initialTab = 'ai_images',
  projectSlug,
  scenes,
  imageUrlByFilename,
  imageUrlByOrderNumber,
  mediaCacheBust,
  readyNaturalScenesCount,
  isRunningVisionAudit,
  visionAuditReport,
  onClose,
  onOpenVisionAudit,
  onRunVisionAudit,
  onJumpToScene,
  onEditMotionSceneText,
  onOpenAiBotTools,
  onReattachLocalImages,
}) => {
  const [activeTab, setActiveTab] = useState<RetouchModalTab>(initialTab);
  const [showOtherMotionTemplates, setShowOtherMotionTemplates] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const customHtmlScenes = useMemo(
    () => scenes.filter((sc) => isCustomHtmlScene(sc)),
    [scenes]
  );

  const otherMotionScenes = useMemo(
    () =>
      scenes.filter(
        (sc) => resolveSceneMediaType(sc) === 'motion_graphic' && !isCustomHtmlScene(sc)
      ),
    [scenes]
  );

  const aiImageScenes = useMemo(
    () =>
      scenes.filter((sc) => {
        const mt = resolveSceneMediaType(sc);
        if (mt === 'ai_image') return true;
        if (mt === 'motion_graphic') {
          return Boolean(
            getMotionBackdropImagePath(sc.motionSpec) ||
              sc.motionSpec?.data?.needsAiBackdrop === true
          );
        }
        return false;
      }),
    [scenes]
  );

  if (!open) return null;

  const resolveThumbUrl = (scene: TimelineScene): string | null => {
    const mt = resolveSceneMediaType(scene);
    if (mt === 'motion_graphic') {
      const backdrop = getMotionBackdropImagePath(scene.motionSpec);
      if (backdrop && projectSlug) {
        const url = buildProjectMediaUrl(projectSlug, backdrop);
        if (url) return mediaCacheBust > 0 ? `${url}?v=${mediaCacheBust}` : url;
      }
      return null;
    }
    const directBlob = imageUrlByFilename.get(scene.filename);
    if (directBlob) return directBlob;
    const serverUrl = buildProjectMediaUrl(projectSlug, scene.filename);
    if (serverUrl) return mediaCacheBust > 0 ? `${serverUrl}?v=${mediaCacheBust}` : serverUrl;
    const orderBlob = imageUrlByOrderNumber.get(scene.orderNumber);
    return orderBlob || null;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Görsel ve Metin Rötuşları"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-fuchsia-400/35 bg-fuchsia-500/12 text-fuchsia-300">
              <Palette className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold text-[#F1F5F9]">
                🎨 Görsel &amp; Metin Rötuşları
              </h2>
              <p className="truncate text-xs text-[#94A3B8]">
                YZ görsellerini denetleyin ve custom_html animasyon metinlerini tek tıkla düzenleyin.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Pencereyi kapat"
            className="shrink-0 rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2 Clean Tabs */}
        <div className="flex items-center gap-2 border-b border-white/[0.08] bg-[#0B0F17]/70 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setActiveTab('ai_images')}
            className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'ai_images'
                ? 'border-fuchsia-400/50 bg-fuchsia-500/15 text-fuchsia-100'
                : 'border-white/[0.07] bg-[#131924] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>YZ Görselleri</span>
            <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px]">
              {aiImageScenes.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('custom_html')}
            className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'custom_html'
                ? 'border-violet-400/50 bg-violet-500/15 text-violet-100'
                : 'border-white/[0.07] bg-[#131924] text-[#94A3B8] hover:border-white/[0.16] hover:text-[#F1F5F9]'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>Animasyon Metinleri (custom_html)</span>
            <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px]">
              {customHtmlScenes.length}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === 'ai_images' ? (
            <div className="space-y-5">
              {/* Featured Card: 👁️ YZ Görsel Editörü (Vision Audit) */}
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-fuchsia-400/30 bg-gradient-to-br from-fuchsia-950/25 via-[#131924] to-[#0B0F17] p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#F1F5F9]">
                      <Eye className="h-4 w-4 text-fuchsia-300" />
                      👁️ YZ Görsel Editörü (Kalite &amp; Uyum Denetçisi)
                    </span>
                    {visionAuditReport && (
                      <span
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          visionAuditReport.flaggedCount > 0
                            ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                            : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                        }`}
                      >
                        {visionAuditReport.flaggedCount > 0
                          ? `${visionAuditReport.flaggedCount} uyarı`
                          : `${visionAuditReport.auditedCount} sahne uyumlu`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-[#94A3B8]">
                    Doğal video/fotoğraf sahnelerini Vision LLM ile dönemsel ve konusal uyum açısından puanlar;
                    uyumsuz kareleri tek tıkla yeniden aramanızı veya YZ Resim / Animasyon&apos;a çevirmenizi sağlar.
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {visionAuditReport && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenVisionAudit();
                      }}
                      className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3 py-2 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-fuchsia-400/50 hover:text-white"
                    >
                      Raporu Aç
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isRunningVisionAudit || readyNaturalScenesCount === 0}
                    onClick={() => {
                      onClose();
                      onRunVisionAudit();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-fuchsia-500/90 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-fuchsia-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isRunningVisionAudit ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {isRunningVisionAudit
                        ? 'Denetleniyor...'
                        : `YZ Görsel Editörünü Çalıştır (${readyNaturalScenesCount})`}
                    </span>
                  </button>
                </div>
              </div>

              {/* AI Image Scenes Overview */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#CBD5E1]">
                      Projedeki YZ Görsel Sahneleri ({aiImageScenes.length})
                    </h3>
                    <p className="text-[11px] text-[#64748B]">
                      Mevcut YZ resimlerini önizleyin, yerel görsel bağlayın veya sahneye atlayıp düzenleyin.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onReattachLocalImages();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#131924] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-white"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#D99B26]" />
                      <span>Yerel YZ Görseli Bağla</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAiBotTools();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-cyan-400/35 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20"
                    >
                      <Bot className="h-3.5 w-3.5" />
                      <span>YZ Görsel Botu</span>
                    </button>
                  </div>
                </div>

                {aiImageScenes.length === 0 ? (
                  <div className="rounded-lg border border-white/[0.07] bg-[#131924]/70 p-6 text-center text-xs text-[#94A3B8]">
                    Bu projede YZ Resim veya YZ Arka Plan tipinde sahne bulunmuyor.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {aiImageScenes.map((scene) => {
                      const thumb = resolveThumbUrl(scene);
                      const isBackdrop = resolveSceneMediaType(scene) === 'motion_graphic';
                      return (
                        <div
                          key={scene.id}
                          className="flex items-start gap-3 rounded-lg border border-white/[0.08] bg-[#131924] p-3 transition-colors hover:border-white/[0.16]"
                        >
                          <div className="relative h-16 w-28 shrink-0 overflow-hidden rounded border border-white/[0.08] bg-[#0B0F17]">
                            {thumb ? (
                              <img
                                src={thumb}
                                alt={scene.cleanTitle}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full flex-col items-center justify-center text-[10px] text-[#64748B]">
                                <ImageIcon className="mb-0.5 h-4 w-4 opacity-50" />
                                <span>Bekliyor</span>
                              </div>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-[#F1F5F9]">
                                #{scene.orderNumber} · {scene.cleanTitle || scene.filename}
                              </span>
                              <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                  thumb
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-amber-500/15 text-amber-300'
                                }`}
                              >
                                {thumb ? 'Hazır' : 'Eksik'}
                              </span>
                            </div>
                            <p className="font-mono text-[10px] text-[#64748B]">
                              {formatMMSS(scene.startSec)} – {formatMMSS(scene.endSec)}
                              {isBackdrop ? ' · Animasyon Arka Planı' : ' · YZ Resim'}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onJumpToScene(scene);
                                }}
                                className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#D99B26]/50 hover:text-white"
                              >
                                <span>Sahneye Git</span>
                                <ExternalLink className="h-3 w-3" />
                              </button>
                              {isBackdrop && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onEditMotionSceneText(scene);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-violet-400/35 bg-violet-500/10 px-2 py-1 text-[11px] font-medium text-violet-200 transition-colors hover:bg-violet-500/20"
                                >
                                  <Wand2 className="h-3 w-3" />
                                  <span>Düzenle</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Custom HTML Easy Text Editor Quick Access */}
              <div className="rounded-lg border border-violet-400/25 bg-violet-950/15 px-4 py-3 text-xs text-violet-100">
                <p className="font-medium">
                  ✍️ 0-AI Kolay Metin Düzenleyici — API harcamadan hızlı metin rötuşu
                </p>
                <p className="mt-0.5 text-[11px] text-violet-200/80">
                  Bir <code className="rounded bg-black/30 px-1 py-0.5 font-mono">custom_html</code> kartına
                  tıkladığınızda ilgili sahneye kaydırılır ve Kolay Metin Düzenleyici doğrudan açılır.
                </p>
              </div>

              {customHtmlScenes.length === 0 ? (
                <div className="rounded-xl border border-white/[0.08] bg-[#131924] p-7 text-center">
                  <Code2 className="mx-auto mb-2 h-6 w-6 text-[#64748B]" />
                  <p className="text-sm font-medium text-[#E2E8F0]">
                    Henüz custom_html animasyon sahnesi yok
                  </p>
                  <p className="mt-1 text-xs text-[#94A3B8]">
                    Herhangi bir Animasyon sahnesinde &ldquo;Animasyonu Düzenle / Render Et&rdquo; diyerek
                    AI Özel İnteraktif (HTML) şablonunu seçebilirsiniz.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {customHtmlScenes.map((scene) => {
                    const isRendered = Boolean(
                      scene.motionSpec?.renderedPath &&
                        scene.motionSpec.renderedPath.startsWith('media/') &&
                        scene.status === 'ready'
                    );
                    return (
                      <div
                        key={scene.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-violet-400/25 bg-[#131924] p-4 transition-colors hover:border-violet-400/50"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="shrink-0 font-mono text-xs font-bold text-[#D99B26]">
                                #{scene.orderNumber}
                              </span>
                              <h4 className="truncate text-sm font-semibold text-[#F1F5F9]">
                                {scene.cleanTitle || scene.filename}
                              </h4>
                            </div>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                isRendered
                                  ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                                  : 'border border-amber-400/35 bg-amber-500/15 text-amber-200'
                              }`}
                            >
                              {isRendered ? (
                                <>
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>Hazır MP4</span>
                                </>
                              ) : (
                                <>
                                  <Clock className="h-3 w-3" />
                                  <span>Render Bekliyor</span>
                                </>
                              )}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 font-mono text-[11px] text-[#94A3B8]">
                            <span>
                              {formatMMSS(scene.startSec)} – {formatMMSS(scene.endSec)}
                            </span>
                            <span>·</span>
                            <span>{Math.round(scene.durationSec)} sn</span>
                            <span>·</span>
                            <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-200">
                              custom_html
                            </span>
                          </div>

                          {(scene.transcriptSnippet || scene.matchedExcerpt) && (
                            <p className="line-clamp-2 text-xs leading-relaxed text-[#94A3B8]">
                              &ldquo;{scene.transcriptSnippet || scene.matchedExcerpt}&rdquo;
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onJumpToScene(scene);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 text-[11px] font-medium text-[#94A3B8] transition-colors hover:border-white/[0.2] hover:text-white"
                          >
                            <span>Sahneye Git</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onEditMotionSceneText(scene);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md bg-violet-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-400"
                          >
                            <Wand2 className="h-3.5 w-3.5" />
                            <span>Metinleri Düzenle</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Optional secondary list of standard motion templates */}
              {otherMotionScenes.length > 0 && (
                <div className="rounded-xl border border-white/[0.08] bg-[#131924]/70">
                  <button
                    type="button"
                    onClick={() => setShowOtherMotionTemplates((v) => !v)}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-[#CBD5E1] hover:bg-white/[0.03]"
                  >
                    <span>
                      Diğer Şablon Animasyonlar ({otherMotionScenes.length} sahne)
                    </span>
                    <span className="text-[11px] text-[#64748B]">
                      {showOtherMotionTemplates ? 'Gizle' : 'Göster'}
                    </span>
                  </button>
                  {showOtherMotionTemplates && (
                    <div className="grid grid-cols-1 gap-2 border-t border-white/[0.07] p-3 sm:grid-cols-2">
                      {otherMotionScenes.map((scene) => {
                        const tplKey = scene.motionSpec?.template || 'highlighter_doc';
                        const tplLabel = MOTION_TEMPLATE_LABELS[tplKey] || tplKey;
                        return (
                          <div
                            key={scene.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0F17]/70 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#E2E8F0]">
                                #{scene.orderNumber} · {scene.cleanTitle || scene.filename}
                              </p>
                              <p className="font-mono text-[10px] text-[#64748B]">
                                {formatMMSS(scene.startSec)} · {tplLabel}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onEditMotionSceneText(scene);
                              }}
                              className="shrink-0 rounded border border-violet-400/35 bg-violet-500/12 px-2.5 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25"
                            >
                              Düzenle
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-white/[0.08] bg-[#131924] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-4 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.22] hover:text-white"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
};
