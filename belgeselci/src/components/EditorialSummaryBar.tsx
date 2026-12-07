import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  EditorialValidationReport,
} from '../types/editor';
import { SCENE_MEDIA_TYPE_META } from '../utils/sceneMediaMeta';
import type { QualityAuditResult, QualityIssue } from '../utils/workflowGuide';

interface EditorialSummaryBarProps {
  report: EditorialValidationReport;
  compact?: boolean;
  hideZeroAiVideo?: boolean;
  qualityAudit?: QualityAuditResult;
  onJumpToScene?: (issue: QualityIssue) => void;
  onOpenWorkflowGuide?: () => void;
}

export const EditorialSummaryBar: React.FC<EditorialSummaryBarProps> = ({
  report,
  compact = false,
  hideZeroAiVideo = false,
  qualityAudit,
  onJumpToScene,
  onOpenWorkflowGuide,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [showIgnoreDetails, setShowIgnoreDetails] = useState(false);

  if (report.totalScenes === 0) return null;

  const hasQualityAudit = Boolean(qualityAudit);
  const criticalCount = qualityAudit
    ? qualityAudit.counts.critical
    : report.warnings.filter((w) => w.severity === 'error').length;
  const optionalCount = qualityAudit ? qualityAudit.counts.optional : 0;
  const ignoreCount = qualityAudit ? qualityAudit.counts.ignore : 0;
  const hasCritical = criticalCount > 0;
  const hasOptional = optionalCount > 0;
  const isAllClean = hasQualityAudit ? !hasCritical && !hasOptional : report.isValid;
  const hasExpandableDetails = hasQualityAudit
    ? criticalCount > 0 || optionalCount > 0 || ignoreCount > 0
    : !report.isValid;

  return (
    <div
      className={`rounded-md border ${
        isAllClean
          ? 'border-emerald-500/25 bg-emerald-950/15'
          : hasCritical
            ? 'border-rose-500/40 bg-rose-950/20'
            : 'border-amber-500/30 bg-amber-950/15'
      } ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {hasQualityAudit && qualityAudit ? (
            <button
              type="button"
              onClick={() => hasExpandableDetails && setExpanded((v) => !v)}
              className="inline-flex flex-wrap items-center gap-1.5 text-xs font-medium text-[#E2E8F0] hover:text-white"
              title="3 seviyeli kalite ve kayma özetini aç/kapat"
            >
              {isAllClean ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle
                  className={`h-3.5 w-3.5 shrink-0 ${hasCritical ? 'text-rose-400' : 'text-amber-400'}`}
                />
              )}
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  criticalCount > 0
                    ? 'border-rose-500/45 bg-rose-500/20 font-semibold text-rose-200'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                🔴 {criticalCount} Kritik
              </span>
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  optionalCount > 0
                    ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-[#94A3B8]'
                }`}
              >
                🟡 {optionalCount} İsteğe Bağlı
              </span>
              <span className="rounded border border-emerald-500/25 bg-emerald-500/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-emerald-300/85">
                🟢 {ignoreCount} Önemsiz (Normal)
              </span>
              {hasExpandableDetails &&
                (expanded ? (
                  <ChevronUp className="h-3.5 w-3.5 text-[#94A3B8]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" />
                ))}
            </button>
          ) : report.isValid ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>Editoryal kurallar uyumlu</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                hasCritical ? 'text-rose-200 hover:text-rose-100' : 'text-amber-200 hover:text-amber-100'
              }`}
            >
              <AlertTriangle
                className={`h-3.5 w-3.5 shrink-0 ${hasCritical ? 'text-rose-400' : 'text-amber-400'}`}
              />
              <span>
                {report.warnings.length} editoryal uyarı
                {hasCritical ? ` (${criticalCount} kritik)` : ''}
              </span>
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          <span aria-hidden="true" className="hidden text-white/15 sm:inline">
            |
          </span>

          <div className="flex flex-wrap items-center gap-1.5">
            {ALL_SCENE_MEDIA_TYPES.filter(
              (mt) => !(hideZeroAiVideo && mt === 'ai_video' && report.countsByMediaType[mt] === 0)
            ).map((mt) => {
              const count = report.countsByMediaType[mt];
              const pct = Math.round(report.actualRatiosByCount[mt]);
              const meta = SCENE_MEDIA_TYPE_META[mt];
              return (
                <span
                  key={mt}
                  title={`${meta.label}: ${count} sahne (%${report.actualRatiosByCount[mt]} adet · %${report.actualRatiosByDuration[mt]} süre)`}
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                    count > 0
                      ? meta.badgeClass
                      : 'border-white/[0.06] bg-white/[0.02] text-[#64748B]'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${count > 0 ? meta.dotClass : 'bg-[#475569]'}`} />
                  <span>{meta.shortLabel}</span>
                  <span className="opacity-80">
                    {count} ({pct}%)
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {onOpenWorkflowGuide && (
          <button
            type="button"
            onClick={onOpenWorkflowGuide}
            className="inline-flex items-center gap-1 rounded border border-[#D99B26]/30 bg-[#D99B26]/10 px-2 py-0.5 text-[11px] font-medium text-[#FDE68A] transition-colors hover:bg-[#D99B26]/20"
          >
            <span>🧭 Rehber</span>
          </button>
        )}
      </div>

      {/* Expanded 3-Level Quality Breakdown */}
      {hasQualityAudit && qualityAudit && expanded && (
        <div className="mt-2.5 space-y-2 border-t border-white/[0.07] pt-2.5 text-[11px]">
          {qualityAudit.critical.length > 0 && (
            <div className="space-y-1">
              <p className="font-semibold text-rose-200">
                🔴 Kritik — Render öncesi düzeltilmeli ({qualityAudit.critical.length})
              </p>
              <ul className="max-h-36 space-y-1 overflow-y-auto pr-1">
                {qualityAudit.critical.map((issue) => (
                  <li
                    key={issue.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/20 bg-[#0B0F17]/75 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-rose-200">{issue.title}:</span>{' '}
                      <span className="text-[#CBD5E1]">{issue.explanation}</span>
                    </div>
                    {onJumpToScene && typeof issue.orderNumber === 'number' && (
                      <button
                        type="button"
                        onClick={() => onJumpToScene(issue)}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-400/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-100 hover:bg-rose-500/30"
                      >
                        <span>Sahneye Git (#{issue.orderNumber})</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {qualityAudit.optional.length > 0 && (
            <div className="space-y-1">
              <p className="font-semibold text-amber-200">
                🟡 İsteğe Bağlı — Geçilebilir, yapılırsa kalite artar ({qualityAudit.optional.length})
              </p>
              <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
                {qualityAudit.optional.map((issue) => (
                  <li
                    key={issue.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/20 bg-[#0B0F17]/75 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-amber-200">{issue.title}:</span>{' '}
                      <span className="text-[#CBD5E1]">{issue.explanation}</span>
                    </div>
                    {onJumpToScene && typeof issue.orderNumber === 'number' && (
                      <button
                        type="button"
                        onClick={() => onJumpToScene(issue)}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-100 hover:bg-amber-500/30"
                      >
                        <span>Sahneye Git (#{issue.orderNumber})</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {qualityAudit.ignore.length > 0 && (
            <div className="rounded border border-emerald-500/20 bg-emerald-950/15 px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => setShowIgnoreDetails((v) => !v)}
                className="flex w-full items-center justify-between text-left font-medium text-emerald-200/90"
              >
                <span>
                  🟢 Önemsiz / Normal — İşlem gerekmez ({qualityAudit.ignore.length} normal kayıt gizli)
                </span>
                <span className="text-[10px] text-emerald-300/80">
                  {showIgnoreDetails ? 'Gizle' : 'Göster'}
                </span>
              </button>
              {showIgnoreDetails && (
                <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto border-t border-emerald-500/15 pt-1.5 text-[#94A3B8]">
                  {qualityAudit.ignore.map((issue) => (
                    <li key={issue.id}>
                      <span className="text-emerald-200">{issue.title}</span> — {issue.explanation}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Legacy Editorial Warnings Fallback (when qualityAudit is not supplied) */}
      {!hasQualityAudit && !report.isValid && expanded && (
        <ul className="mt-2.5 max-h-40 space-y-1 overflow-y-auto border-t border-white/[0.06] pt-2 text-[11px]">
          {report.warnings.map((w, idx) => (
            <li
              key={`${w.code}_${w.sceneIndex}_${idx}`}
              className={`flex items-start gap-1.5 ${
                w.severity === 'error' ? 'text-rose-200' : 'text-amber-100/90'
              }`}
            >
              <span
                className={`mt-1 h-1 w-1 shrink-0 rounded-full ${
                  w.severity === 'error' ? 'bg-rose-400' : 'bg-amber-400'
                }`}
              />
              <span>{w.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
