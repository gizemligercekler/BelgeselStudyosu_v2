import type {
  EraAnchorSheet,
  QualityAuditCategory,
  QualityAuditReport,
} from '../types/editor';

export type QualityAuditStatusKind = 'none' | 'incomplete' | 'critical' | 'partial' | 'clean';

export interface QualityAuditStatusSummary {
  kind: QualityAuditStatusKind;
  label: string;
  detail: string;
  auditedScenes: number;
  skippedScenes: number;
  criticalCount: number;
  warningCount: number;
}

const CATEGORY_LABEL_TR: Record<QualityAuditCategory, string> = {
  anachronism: 'Anakronizm',
  iconography: 'İkonografi',
  turkish_text: 'Türkçe/Metin',
  visual_defect: 'Görsel Kusur',
  weak_match: 'Zayıf Eşleşme',
  low_relevance: 'Düşük Alaka',
  stale_animation: 'Bayat Animasyon',
  missing_media: 'Eksik Medya',
  duplicate_media: 'Duble Medya',
};

/**
 * Computes an honest status badge & summary for a QA audit report.
 * NEVER reports "Temiz" when 0 scenes were audited and scenes were skipped!
 */
export function getQualityAuditStatusSummary(
  report: QualityAuditReport | null
): QualityAuditStatusSummary {
  if (!report) {
    return {
      kind: 'none',
      label: '🕵️ Final öncesi YZ Son Kontrol yapılmadı',
      detail: 'Henüz adli denetim çalıştırılmadı.',
      auditedScenes: 0,
      skippedScenes: 0,
      criticalCount: 0,
      warningCount: 0,
    };
  }

  const auditedScenes = Math.max(0, report.stats?.auditedScenes ?? 0);
  const skippedScenes = Math.max(
    0,
    report.stats?.skippedScenes ?? 0,
    Array.isArray(report.skippedScenes) ? report.skippedScenes.length : 0
  );
  const criticalCount = Math.max(0, report.stats?.criticalCount ?? 0);
  const warningCount = Math.max(0, report.stats?.warningCount ?? 0);

  if (auditedScenes === 0 && skippedScenes > 0) {
    return {
      kind: 'incomplete',
      label: `⚠️ Denetim Tamamlanamadı (${skippedScenes} sahne atlandı)`,
      detail:
        report.stoppedReason ||
        'Hiçbir sahne YZ Vision ile taranamadı; model/kota durumunu kontrol edip tekrar çalıştırın.',
      auditedScenes,
      skippedScenes,
      criticalCount,
      warningCount,
    };
  }

  if (criticalCount > 0) {
    return {
      kind: 'critical',
      label: `⚠️ Son Kontrol: ${criticalCount} kritik uyarı var`,
      detail:
        skippedScenes > 0
          ? `${auditedScenes} sahne tarandı, ${skippedScenes} sahne atlandı, ${criticalCount} kritik ve ${warningCount} uyarı bulundu.`
          : `${auditedScenes} sahne tarandı, ${criticalCount} kritik ve ${warningCount} uyarı bulundu.`,
      auditedScenes,
      skippedScenes,
      criticalCount,
      warningCount,
    };
  }

  if (auditedScenes > 0 && skippedScenes > 0 && criticalCount === 0) {
    return {
      kind: 'partial',
      label: `⚠️ Kısmi Denetim (${auditedScenes} tarandı · ${skippedScenes} atlandı)`,
      detail:
        warningCount > 0
          ? `Taranan ${auditedScenes} sahnede kritik kusur yok (${warningCount} uyarı), ancak ${skippedScenes} sahne atlandı.`
          : `Taranan ${auditedScenes} sahnede kritik kusur bulunmadı, ancak ${skippedScenes} sahne atlandığı için tam temiz sayılamaz.`,
      auditedScenes,
      skippedScenes,
      criticalCount,
      warningCount,
    };
  }

  return {
    kind: 'clean',
    label: `✅ YZ Son Kontrol Temiz${warningCount > 0 ? ` (${warningCount} uyarı)` : ''}`,
    detail:
      warningCount > 0
        ? `Taranan ${auditedScenes} sahnede kritik kusur bulunmadı (${warningCount} uyarı mevcut).`
        : 'Taranan sahnelerde anakronizm, ikonografi, metin veya kare kusuru tespit edilmedi.',
    auditedScenes,
    skippedScenes,
    criticalCount,
    warningCount,
  };
}

export function formatQualityAuditReportForClipboard(params: {
  projectName: string;
  report: QualityAuditReport;
  eraAnchor?: EraAnchorSheet | null;
  scenes?: Array<{ orderNumber?: number; cleanTitle?: string; title?: string }>;
}): string {
  const { projectName, report, scenes = [] } = params;
  const anchor = params.eraAnchor ?? report.eraAnchor ?? null;
  const status = getQualityAuditStatusSummary(report);

  let formattedDate = report.auditedAt;
  try {
    const dt = new Date(report.auditedAt);
    if (!Number.isNaN(dt.getTime())) {
      formattedDate = dt.toLocaleString('tr-TR');
    }
  } catch {
    // keep ISO string
  }

  const activeIssues = (report.issues || [])
    .filter((item) => !item.dismissed)
    .sort((a, b) => {
      const rank = (s: string) => (s === 'critical' ? 0 : s === 'high' ? 1 : 2);
      const sevDiff = rank(a.severity) - rank(b.severity);
      if (sevDiff !== 0) return sevDiff;
      return a.sceneIndex - b.sceneIndex;
    });

  const dismissedCount = report.stats?.dismissedCount ?? 0;

  const lines: string[] = [
    `# YZ Adli Son Kontrol Raporu — ${projectName || 'Belgesel Projesi'}`,
    `- **Tarih:** ${formattedDate}`,
    `- **Mod:** ${report.localOnly ? 'Hızlı Lokal Ön-Tarama (0 Kota)' : 'Tam YZ + Lokal Denetim'}${report.modelUsed ? ` · Model: ${report.modelUsed}` : ''}`,
    `- **Durum:** ${status.label}`,
    `- **Özet Sayaçlar:** Kritik: ${status.criticalCount} | Uyarı: ${status.warningCount} | Taranan: ${status.auditedScenes} | Atlanan: ${status.skippedScenes}${dismissedCount > 0 ? ` | Çözüldü: ${dismissedCount}` : ''}`,
  ];

  if (report.stoppedReason) {
    lines.push(`- **Durdurulma / Not:** ${report.stoppedReason}`);
  }

  if (anchor) {
    lines.push('', '## Dönem & Alan Çıpa Kartı');
    lines.push(`- **Tür / Dönem / Bölge:** ${anchor.genre} · ${anchor.era} · ${anchor.region}`);
    if (anchor.allowedGarments.length > 0) {
      lines.push(`- **İzinli Kıyafetler:** ${anchor.allowedGarments.join(', ')}`);
    }
    if (anchor.allowedArchitecture.length > 0) {
      lines.push(`- **İzinli Mimari:** ${anchor.allowedArchitecture.join(', ')}`);
    }
    if (anchor.forbiddenAnachronisms.length > 0) {
      lines.push(`- **Yasaklı Anakronizmler:** ${anchor.forbiddenAnachronisms.join(', ')}`);
    }
    if (anchor.iconographyRules.length > 0) {
      lines.push(`- **İkonografi Kuralları:** ${anchor.iconographyRules.join(' · ')}`);
    }
    if (Array.isArray(anchor.timelineEras) && anchor.timelineEras.length > 0) {
      const subEras = anchor.timelineEras
        .map((e) => `${e.label} (${e.era}${e.region ? `, ${e.region}` : ''})`)
        .join(' | ');
      lines.push(`- **Alt Dönemler (timelineEras):** ${subEras}`);
    }
  }

  lines.push('', `## Aktif Bulgular (${activeIssues.length})`);
  if (activeIssues.length === 0) {
    lines.push(status.detail);
  } else {
    for (const issue of activeIssues) {
      const scene = scenes[issue.sceneIndex];
      const orderNum = issue.orderNumber ?? scene?.orderNumber ?? issue.sceneIndex + 1;
      const title = issue.sceneTitle || scene?.cleanTitle || scene?.title || `Sahne #${orderNum}`;
      const sevLabel =
        issue.severity === 'critical'
          ? 'KRİTİK'
          : issue.severity === 'high'
            ? 'YÜKSEK'
            : 'UYARI';
      const catLabel = CATEGORY_LABEL_TR[issue.category] || issue.category;
      const srcLabel =
        issue.source === 'vision'
          ? 'YZ Vision'
          : issue.source === 'deterministic'
            ? 'Deterministik'
            : issue.source === 'local_html'
              ? 'Lokal HTML'
              : 'Lokal';
      lines.push('');
      lines.push(`### Sahne #${orderNum} — ${title} [${sevLabel} · ${catLabel} · ${srcLabel}]`);
      lines.push(`- **YZ Ne Gördü?** ${issue.visualObservation}`);
      lines.push(`- **Kanıt:** ${issue.evidence}`);
      lines.push(`- **Düzeltme Önerisi:** ${issue.fixHint}`);
    }
  }

  return lines.join('\n').trim();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand textarea copy
  }

  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}
