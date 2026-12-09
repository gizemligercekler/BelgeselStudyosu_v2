/**
 * v4.3-D: 2026 YouTube Algoritması Görsel Ritim / Monotonluk Radarı (pacingRadar.ts)
 * ----------------------------------------------------------------------------------
 * %100 Salt-Okunur · 0 Kota · 0 LLM · %100 Evrensel (tarih, din, mitoloji, bilim, siyaset, haber, roman)
 *
 * Projenin sahne dizisini (`scenes[]`) analiz eder:
 *   1. İlk 30 sn Cold Open Kanca Hızı (`hook_slow`): ilk 30 sn içinde en az 2 görsel geçişi var mı?
 *   2. Statik Sahne Limiti (`long_static_scene`): tek bir statik görsel 35 sn'den uzun sürüyor mu?
 *   3. Format Monotonluğu (`monotone_streak`): art arda 4+ statik görsel toplam 65+ sn boyunca
 *      araya video veya `custom_html` / motion infografik girmeden akıyor mu?
 */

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

export interface PacingRadarSceneInput {
  id?: string;
  orderNumber?: number;
  startTime?: number;
  startSec?: number;
  endTime?: number;
  endSec?: number;
  durationSec?: number;
  mediaType?: string;
  media_type?: string;
  motionSpec?: {
    template?: string;
    customHtmlPath?: string;
    inlineHtml?: string;
    [key: string]: unknown;
  } | null;
  customHtmlPath?: string;
  inlineHtml?: string;
  motionTemplate?: string;
  videoClips?: unknown[];
  filename?: string;
  file?: string;
  [key: string]: unknown;
}

export const PACING_HOOK_WINDOW_SEC = 30.0;
export const PACING_HOOK_MIN_TRANSITIONS = 2;
export const PACING_STATIC_SCENE_MAX_SEC = 35.0;
export const PACING_MONOTONE_MIN_STREAK_SCENES = 4;
export const PACING_MONOTONE_MIN_STREAK_SEC = 65.0;

const VIDEO_FILE_RE = /\.(mp4|mov|webm|mkv|m4v)$/i;

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Determines whether a scene provides dynamic visual movement (video clip or
 * custom_html / motion graphic) versus a single static image.
 */
export function isDynamicPacingScene(scene: PacingRadarSceneInput): boolean {
  if (!scene || typeof scene !== 'object') return false;
  const mediaType = String(scene.mediaType || scene.media_type || '')
    .trim()
    .toLowerCase();

  if (mediaType === 'motion_graphic' || mediaType === 'ai_video' || mediaType === 'stock_video') {
    return true;
  }

  if (scene.motionSpec && typeof scene.motionSpec === 'object') {
    const tpl = String(scene.motionSpec.template || '').trim().toLowerCase();
    if (tpl === 'custom_html' || tpl.length > 0) return true;
    if (String(scene.motionSpec.customHtmlPath || '').trim()) return true;
    if (String(scene.motionSpec.inlineHtml || '').trim()) return true;
  }

  if (
    String(scene.customHtmlPath || '').trim() ||
    String(scene.inlineHtml || '').trim() ||
    String(scene.motionTemplate || '').trim()
  ) {
    return true;
  }

  if (Array.isArray(scene.videoClips) && scene.videoClips.length > 0) {
    return true;
  }

  const fname = String(scene.filename || scene.file || '').trim();
  if (fname && VIDEO_FILE_RE.test(fname)) {
    return true;
  }

  return false;
}

interface NormalizedScene {
  orderNumber: number;
  startSec: number;
  durationSec: number;
  endSec: number;
  isDynamic: boolean;
}

export function analyzePacingRadar(rawScenes: PacingRadarSceneInput[] | unknown): PacingRadarReport {
  const inputList = Array.isArray(rawScenes) ? (rawScenes as PacingRadarSceneInput[]) : [];
  const normalized: NormalizedScene[] = [];

  let cursor = 0;
  for (let i = 0; i < inputList.length; i++) {
    const sc = inputList[i];
    if (!sc || typeof sc !== 'object') continue;
    const orderNumRaw = toFiniteNumber(sc.orderNumber);
    const orderNumber =
      orderNumRaw !== null && orderNumRaw >= 1 ? Math.round(orderNumRaw) : i + 1;

    const rawStart = toFiniteNumber(sc.startTime) ?? toFiniteNumber(sc.startSec);
    const rawEnd = toFiniteNumber(sc.endTime) ?? toFiniteNumber(sc.endSec);
    const rawDur = toFiniteNumber(sc.durationSec);

    const startSec = rawStart !== null && rawStart >= 0 ? rawStart : cursor;
    let durationSec = 0;
    if (rawDur !== null && rawDur >= 0) {
      durationSec = rawDur;
    } else if (rawEnd !== null && rawEnd >= startSec) {
      durationSec = rawEnd - startSec;
    }
    const endSec = startSec + durationSec;
    cursor = Math.max(cursor, endSec);

    normalized.push({
      orderNumber,
      startSec,
      durationSec,
      endSec,
      isDynamic: isDynamicPacingScene(sc),
    });
  }

  const totalScenes = normalized.length;
  if (totalScenes === 0) {
    return {
      score: 100,
      status: 'optimal',
      summaryTr: 'Analiz edilecek sahne bulunamadı.',
      metrics: {
        totalScenes: 0,
        hookTransitions: 0,
        maxStaticSec: 0,
        formatVarietyRatio: 0,
      },
      alerts: [],
    };
  }

  normalized.sort((a, b) => a.startSec - b.startSec || a.orderNumber - b.orderNumber);

  const totalDurationSec = normalized.reduce((maxEnd, s) => Math.max(maxEnd, s.endSec), 0);
  const dynamicCount = normalized.filter((s) => s.isDynamic).length;
  const formatVarietyRatio = round2(dynamicCount / totalScenes);

  let maxStaticSec = 0;
  for (const s of normalized) {
    if (!s.isDynamic && s.durationSec > maxStaticSec) {
      maxStaticSec = s.durationSec;
    }
  }

  const alerts: PacingRadarAlert[] = [];

  // 1) İlk 30 sn Cold Open Kanca Hızı: ilk 30 sn içinde en az 2 görsel geçişi (kesme/sahne değişimi)
  let hookTransitions = 0;
  const hookSceneNumbers: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const s = normalized[i];
    if (s.startSec < PACING_HOOK_WINDOW_SEC - 1e-4) {
      hookSceneNumbers.push(s.orderNumber);
      if (i > 0 && s.startSec > 0.05) {
        hookTransitions += 1;
      }
    }
  }

  if (totalDurationSec >= 18.0 && hookTransitions < PACING_HOOK_MIN_TRANSITIONS) {
    alerts.push({
      code: 'hook_slow',
      severity: 'warn',
      titleTr: 'İlk 30 sn Kanca Hızı Yavaş',
      detailTr: `İlk 30 saniyede yalnızca ${hookTransitions} görsel geçişi var (2026 Cold Open için en az ${PACING_HOOK_MIN_TRANSITIONS} geçiş önerilir).`,
      sceneNumbers: hookSceneNumbers.length > 0 ? hookSceneNumbers : [normalized[0].orderNumber],
      startSec: 0,
      durationSec: round1(Math.min(PACING_HOOK_WINDOW_SEC, totalDurationSec)),
    });
  }

  // 2) Statik Sahne Limiti: tek statik görsel > 35 sn
  for (const s of normalized) {
    if (!s.isDynamic && s.durationSec > PACING_STATIC_SCENE_MAX_SEC) {
      alerts.push({
        code: 'long_static_scene',
        severity: 'warn',
        titleTr: `Uzun Statik Sahne (#${s.orderNumber})`,
        detailTr: `Sahne #${s.orderNumber} tek statik görselle ${round1(s.durationSec)} sn sürüyor (önerilen ≤ ${PACING_STATIC_SCENE_MAX_SEC} sn).`,
        sceneNumbers: [s.orderNumber],
        startSec: round1(s.startSec),
        durationSec: round1(s.durationSec),
      });
    }
  }

  // 3) Format Monotonluğu: art arda 4+ statik görsel toplam 65+ sn (araya video veya custom_html girmeden)
  let runScenes: NormalizedScene[] = [];
  const flushStaticRun = () => {
    if (runScenes.length >= PACING_MONOTONE_MIN_STREAK_SCENES) {
      const runDur = runScenes.reduce((acc, item) => acc + item.durationSec, 0);
      if (runDur >= PACING_MONOTONE_MIN_STREAK_SEC) {
        const first = runScenes[0];
        const last = runScenes[runScenes.length - 1];
        alerts.push({
          code: 'monotone_streak',
          severity: 'warn',
          titleTr: `Format Monotonluğu (Sahne #${first.orderNumber}–#${last.orderNumber})`,
          detailTr: `Art arda ${runScenes.length} statik görsel toplam ${round1(runDur)} sn boyunca video veya infografik olmadan akıyor.`,
          sceneNumbers: runScenes.map((item) => item.orderNumber),
          startSec: round1(first.startSec),
          durationSec: round1(runDur),
        });
      }
    }
    runScenes = [];
  };

  for (const s of normalized) {
    if (!s.isDynamic) {
      runScenes.push(s);
    } else {
      flushStaticRun();
    }
  }
  flushStaticRun();

  // Score calculation (0..100)
  let penalty = 0;
  for (const alert of alerts) {
    if (alert.code === 'hook_slow') {
      penalty += 18;
    } else if (alert.code === 'long_static_scene') {
      const excess = Math.max(0, alert.durationSec - PACING_STATIC_SCENE_MAX_SEC);
      penalty += Math.min(20, 10 + Math.round(excess * 0.4));
    } else if (alert.code === 'monotone_streak') {
      const excess = Math.max(0, alert.durationSec - PACING_MONOTONE_MIN_STREAK_SEC);
      penalty += Math.min(24, 12 + Math.round(excess * 0.25));
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const status: 'optimal' | 'warn' = alerts.length === 0 ? 'optimal' : 'warn';
  const summaryTr =
    status === 'optimal'
      ? `Görsel ritim dengeli (${totalScenes} sahne · ilk 30 sn'de ${hookTransitions} geçiş).`
      : `${alerts.length} ritim uyarısı bulundu — uzun statik blokları hareketli sahne veya infografikle bölmeniz önerilir.`;

  return {
    score,
    status,
    summaryTr,
    metrics: {
      totalScenes,
      hookTransitions,
      maxStaticSec: round1(maxStaticSec),
      formatVarietyRatio,
    },
    alerts,
  };
}
