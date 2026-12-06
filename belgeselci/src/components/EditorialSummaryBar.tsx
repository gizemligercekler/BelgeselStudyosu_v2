import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react';
import {
  ALL_SCENE_MEDIA_TYPES,
  EditorialValidationReport,
} from '../types/editor';
import { SCENE_MEDIA_TYPE_META } from '../utils/sceneMediaMeta';

interface EditorialSummaryBarProps {
  report: EditorialValidationReport;
  compact?: boolean;
  hideZeroAiVideo?: boolean;
}

export const EditorialSummaryBar: React.FC<EditorialSummaryBarProps> = ({
  report,
  compact = false,
  hideZeroAiVideo = false,
}) => {
  const [expanded, setExpanded] = useState(false);

  if (report.totalScenes === 0) return null;

  const errorCount = report.warnings.filter((w) => w.severity === 'error').length;
  const hasErrors = errorCount > 0;

  return (
    <div
      className={`rounded-md border ${
        report.isValid
          ? 'border-emerald-500/25 bg-emerald-950/15'
          : hasErrors
            ? 'border-rose-500/40 bg-rose-950/20'
            : 'border-amber-500/30 bg-amber-950/15'
      } ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {report.isValid ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>Editoryal kurallar uyumlu</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                hasErrors ? 'text-rose-200 hover:text-rose-100' : 'text-amber-200 hover:text-amber-100'
              }`}
            >
              <AlertTriangle
                className={`h-3.5 w-3.5 shrink-0 ${hasErrors ? 'text-rose-400' : 'text-amber-400'}`}
              />
              <span>
                {report.warnings.length} editoryal uyarı
                {hasErrors ? ` (${errorCount} kritik)` : ''}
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
      </div>

      {!report.isValid && expanded && (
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
