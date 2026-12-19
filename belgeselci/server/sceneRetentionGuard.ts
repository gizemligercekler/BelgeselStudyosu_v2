/**
 * Belgesel Stüdyosu v5.2.21 — 0-Kota Deterministik "YouTube 2026 Retention & Anti-Monotoni" Post-Validator
 *
 * Sahne planlayıcı çıktısı (`scenes[]`) üzerinde 0 ekstra LLM çağrısı ile çalışır:
 * 1) Kamera Hareketi Anti-Monotonisi:
 *    Arka arkaya 3 veya daha fazla aynı durağan kamera hareketi (`zoom_breathe`, `zoom_in`,
 *    `pan_left`, `pan_right`, `orbit_drift`, `zoom_out`, `pan_zoom_diag` vb.) varsa 3. sahneden
 *    itibaren deterministik ve yumuşak biçimde çeşitlendirir (geçerli `CameraMotionType` enumları).
 * 2) Animasyon Şablonu Anti-Monotonisi:
 *    Arka arkaya 2 sahnede aynı `animationTemplate` / `motionSpec.template` gelirse bunu raporlar
 *    (`duplicateTemplateIndices[]`); veri şeması uyumlu güvenli fotoğraf sahnelerinde
 *    (`living_photo` <-> `parallax_stage`) alternatif uyumlu şablona yönlendirir, verisi şablona
 *    sıkı bağlı olanlarda (`empire_map`, `split_compare`, `highlighter_doc`, `data_chart`, `custom_html` vb.)
 *    veriyi bozmadan `warnings[]` içine net Türkçe uyarı ekler.
 * 3) İlk 45 Saniye "Altın Kanca (Hook)" Ritim Analizi:
 *    İlk 45 sn içindeki sahne sayısını, en uzun tek sahne süresini (`> 10 sn` uyarı) ve medya türü
 *    çeşitliliğini hesaplayıp `retentionReport` döndürür.
 *
 * MUTLAK KURAL: Sahne `startTime`/`endTime`/`startSec`/`endSec`/`durationSec` zamanlamasına ASLA dokunmaz!
 * %100 Evrensel · 0 LLM Çağrısı · Deterministik · Geriye Uyumlu
 */

export const RETENTION_HOOK_WINDOW_SEC = 45;
export const RETENTION_HOOK_MAX_SINGLE_SCENE_SEC = 10;
export const RETENTION_HOOK_MIN_SCENES = 4;
export const RETENTION_CAMERA_STREAK_LIMIT = 3;

/**
 * Valid smooth documentary camera motions matching `CameraMotionType` in `src/types/editor.ts`.
 */
export const RETENTION_SMOOTH_CAMERA_MOTIONS = [
  'zoom_breathe',
  'pan_left',
  'orbit_drift',
  'pan_right',
  'zoom_in',
  'zoom_out',
  'pan_zoom_diag',
  'tilt_up',
  'tilt_down',
] as const;

export type RetentionCameraMotion = (typeof RETENTION_SMOOTH_CAMERA_MOTIONS)[number];

/**
 * Data-coupled broadcast templates whose `motionSpec.data` schema must NEVER be mutated
 * by automatic template switching.
 */
const DATA_COUPLED_TEMPLATES = new Set<string>([
  'empire_map',
  'route_map',
  'split_compare',
  'data_chart',
  'highlighter_doc',
  'timeline_bar',
  'timeline_strip',
  'annotated_photo',
  'cinematic_scene',
  'custom_html',
  'brand_intro',
  'brand_outro',
]);

/**
 * Safe interchangeable backdrop-stage templates that share compatible photo-stage data.
 */
const SAFE_INTERCHANGEABLE_TEMPLATE_PAIRS: Readonly<Record<string, string>> = {
  living_photo: 'parallax_stage',
  parallax_stage: 'living_photo',
};

const DYNAMIC_MEDIA_TYPES = new Set<string>([
  'stock_video',
  'ai_video',
  'motion_graphic',
]);

const STATIC_MEDIA_TYPES = new Set<string>([
  'ai_image',
  'stock_image',
]);

export interface RetentionGuardSceneInput {
  orderNumber?: number;
  title?: string;
  cleanTitle?: string;
  startSec?: number;
  endSec?: number;
  startTime?: number;
  endTime?: number;
  durationSec?: number;
  mediaType?: string;
  cameraMotion?: string;
  animationTemplate?: string;
  motionSpec?: {
    template?: string;
    renderedPath?: string;
    customHtmlPath?: string;
    inlineHtml?: string;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface SceneRetentionReport {
  hookScore: number;
  first45sSceneCount: number;
  first45sMaxSceneSec: number;
  first45sMediaTypes: string[];
  cameraDiversifiedCount: number;
  duplicateTemplateIndices: number[];
  templateDiversifiedIndices: number[];
  warnings: string[];
}

export interface SceneRetentionGuardResult<T extends RetentionGuardSceneInput> {
  scenes: T[];
  retentionReport: SceneRetentionReport;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function getFiniteNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function resolveSceneSpan(
  scene: RetentionGuardSceneInput,
  fallbackStartSec: number
): { start: number; end: number; duration: number } {
  const startRaw = getFiniteNumber(scene.startSec) ?? getFiniteNumber(scene.startTime);
  const endRaw = getFiniteNumber(scene.endSec) ?? getFiniteNumber(scene.endTime);
  const durRaw = getFiniteNumber(scene.durationSec);

  const start = startRaw !== null ? Math.max(0, startRaw) : Math.max(0, fallbackStartSec);
  if (endRaw !== null && endRaw > start) {
    return { start, end: endRaw, duration: endRaw - start };
  }
  if (durRaw !== null && durRaw > 0) {
    return { start, end: start + durRaw, duration: durRaw };
  }
  return { start, end: start, duration: 0 };
}

function resolveAnimationTemplate(scene: RetentionGuardSceneInput): string {
  const fromMotionSpec =
    scene.motionSpec && typeof scene.motionSpec.template === 'string'
      ? scene.motionSpec.template.trim()
      : '';
  if (fromMotionSpec) return fromMotionSpec;
  const direct =
    typeof scene.animationTemplate === 'string' ? scene.animationTemplate.trim() : '';
  return direct;
}

function pickAlternativeCameraMotion(
  currentMotion: string,
  nextMotion: string | null,
  sceneIndex: number
): RetentionCameraMotion {
  const pool = RETENTION_SMOOTH_CAMERA_MOTIONS;
  const curLow = currentMotion.toLowerCase();
  const nextLow = (nextMotion || '').toLowerCase();

  for (let offset = 0; offset < pool.length; offset++) {
    const candidate = pool[(sceneIndex + offset) % pool.length];
    if (candidate !== curLow && candidate !== nextLow) {
      return candidate;
    }
  }
  for (let offset = 0; offset < pool.length; offset++) {
    const candidate = pool[(sceneIndex + offset) % pool.length];
    if (candidate !== curLow) {
      return candidate;
    }
  }
  return 'orbit_drift';
}

/**
 * Deterministically validates and softens monotony on planned scenes without
 * making any LLM calls and WITHOUT ever altering scene timing (`startSec`/`endSec`/`startTime`/`endTime`/`durationSec`).
 */
export function applySceneRetentionGuard<T extends RetentionGuardSceneInput>(
  scenes: readonly T[]
): SceneRetentionGuardResult<T> {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return {
      scenes: [],
      retentionReport: {
        hookScore: 0,
        first45sSceneCount: 0,
        first45sMaxSceneSec: 0,
        first45sMediaTypes: [],
        cameraDiversifiedCount: 0,
        duplicateTemplateIndices: [],
        templateDiversifiedIndices: [],
        warnings: [],
      },
    };
  }

  // Shallow-clone each scene (and motionSpec if present) so caller input is never mutated in-place
  const outScenes: T[] = scenes.map((sc) => ({
    ...sc,
    ...(sc.motionSpec ? { motionSpec: { ...sc.motionSpec } } : {}),
  }));

  const warnings: string[] = [];
  const duplicateTemplateIndices: number[] = [];
  const templateDiversifiedIndices: number[] = [];
  let cameraDiversifiedCount = 0;

  // -------------------------------------------------------------------------
  // 1) Camera Motion Anti-Monotoni (>= 3 consecutive identical motions -> diversify from 3rd)
  // -------------------------------------------------------------------------
  let prevMotion = '';
  let motionStreak = 0;

  for (let i = 0; i < outScenes.length; i++) {
    const sc = outScenes[i];
    const rawMotion = typeof sc.cameraMotion === 'string' ? sc.cameraMotion.trim() : '';
    if (!rawMotion) {
      prevMotion = '';
      motionStreak = 0;
      continue;
    }

    const normMotion = rawMotion.toLowerCase();
    if (normMotion === prevMotion) {
      motionStreak += 1;
    } else {
      prevMotion = normMotion;
      motionStreak = 1;
    }

    if (motionStreak >= RETENTION_CAMERA_STREAK_LIMIT) {
      const nextRaw =
        i + 1 < outScenes.length && typeof outScenes[i + 1].cameraMotion === 'string'
          ? String(outScenes[i + 1].cameraMotion).trim()
          : null;
      const replacement = pickAlternativeCameraMotion(normMotion, nextRaw, i);
      sc.cameraMotion = replacement;
      cameraDiversifiedCount += 1;
      prevMotion = replacement;
      motionStreak = 1;
    }
  }

  // -------------------------------------------------------------------------
  // 2) Animation Template Anti-Monotoni (2 consecutive identical templates)
  // -------------------------------------------------------------------------
  let prevTemplate = '';
  const first45DuplicateSet = new Set<number>();

  // Pre-compute read-only spans (NEVER modifying scene timing fields!)
  const spans: Array<{ start: number; end: number; duration: number }> = [];
  let cursorSec = 0;
  for (let i = 0; i < outScenes.length; i++) {
    const span = resolveSceneSpan(outScenes[i], cursorSec);
    spans.push(span);
    cursorSec = Math.max(cursorSec, span.end);
  }

  for (let i = 0; i < outScenes.length; i++) {
    const sc = outScenes[i];
    const tpl = resolveAnimationTemplate(sc);
    const normTpl = tpl.toLowerCase();

    if (!normTpl) {
      prevTemplate = '';
      continue;
    }

    if (i > 0 && normTpl === prevTemplate) {
      duplicateTemplateIndices.push(i);
      if (spans[i].start < RETENTION_HOOK_WINDOW_SEC) {
        first45DuplicateSet.add(i);
      }

      const prevOrder = outScenes[i - 1].orderNumber ?? i;
      const curOrder = sc.orderNumber ?? i + 1;
      const safeAlternate =
        !DATA_COUPLED_TEMPLATES.has(normTpl) ? SAFE_INTERCHANGEABLE_TEMPLATE_PAIRS[normTpl] : undefined;

      if (safeAlternate) {
        if (sc.motionSpec && typeof sc.motionSpec.template === 'string') {
          sc.motionSpec = {
            ...sc.motionSpec,
            template: safeAlternate,
          };
        }
        if (typeof sc.animationTemplate === 'string') {
          sc.animationTemplate = safeAlternate;
        }
        templateDiversifiedIndices.push(i);
        prevTemplate = safeAlternate;
        continue;
      }

      warnings.push(
        `Sahne #${prevOrder} ve #${curOrder} arka arkaya aynı animasyon şablonunu ("${tpl}") kullanıyor; veri bütünlüğü korunarak dokunulmadı, çeşitlilik için şablonlardan birini değiştirmeniz önerilir.`
      );
    }

    prevTemplate = normTpl;
  }

  // -------------------------------------------------------------------------
  // 3) First 45 Seconds "Altın Kanca (Hook)" Rhythm Analysis
  // -------------------------------------------------------------------------
  let first45sSceneCount = 0;
  let first45sMaxSceneSec = 0;
  const first45sMediaTypeSet = new Set<string>();
  const first45sDynamicTypes = new Set<string>();

  for (let i = 0; i < outScenes.length; i++) {
    const span = spans[i];
    if (span.start >= RETENTION_HOOK_WINDOW_SEC) continue;

    first45sSceneCount += 1;
    if (span.duration > first45sMaxSceneSec) {
      first45sMaxSceneSec = span.duration;
    }

    const rawSceneMedia =
      typeof outScenes[i].mediaType === 'string' ? outScenes[i].mediaType!.trim() : '';
    const mediaType = rawSceneMedia
      ? rawSceneMedia.toLowerCase()
      : resolveAnimationTemplate(outScenes[i])
        ? 'motion_graphic'
        : 'ai_image';
    first45sMediaTypeSet.add(mediaType);
    if (DYNAMIC_MEDIA_TYPES.has(mediaType)) {
      first45sDynamicTypes.add(mediaType);
    }
  }

  const first45sMediaTypes = Array.from(first45sMediaTypeSet);
  const roundedMaxSec = round2(first45sMaxSceneSec);

  if (roundedMaxSec > RETENTION_HOOK_MAX_SINGLE_SCENE_SEC) {
    warnings.push(
      `İlk 45 saniyede ${roundedMaxSec} sn süren uzun sahne saptandı (> 10 sn); YouTube Altın Kanca ritmi için sahnenin bölünmesi önerilir.`
    );
  }

  if (first45sSceneCount > 0 && first45sSceneCount < RETENTION_HOOK_MIN_SCENES) {
    warnings.push(
      `İlk 45 saniyede yalnızca ${first45sSceneCount} sahne geçişi var (Altın Kanca önerisi: en az 4–5 ritmik geçiş).`
    );
  }

  if (first45sSceneCount >= 2 && first45sDynamicTypes.size < 2) {
    warnings.push(
      'İlk 45 saniyede en az 2 farklı dinamik format (stock_video/ai_video + motion_graphic) kullanılması izleyici tutmayı artırır.'
    );
  }

  const openingRawMedia =
    typeof outScenes[0].mediaType === 'string' ? outScenes[0].mediaType.trim() : '';
  const openingMediaType = openingRawMedia
    ? openingRawMedia.toLowerCase()
    : resolveAnimationTemplate(outScenes[0])
      ? 'motion_graphic'
      : 'ai_image';

  // Compute deterministic 0..100 Hook Score
  let score = 100;
  if (first45sSceneCount === 0) {
    score = 0;
  } else {
    if (first45sSceneCount < RETENTION_HOOK_MIN_SCENES) {
      score -= (RETENTION_HOOK_MIN_SCENES - first45sSceneCount) * 12;
    }
    if (roundedMaxSec > RETENTION_HOOK_MAX_SINGLE_SCENE_SEC) {
      score -= Math.min(35, Math.round((roundedMaxSec - RETENTION_HOOK_MAX_SINGLE_SCENE_SEC) * 4));
    }
    if (first45sDynamicTypes.size < 2) {
      score -= (2 - first45sDynamicTypes.size) * 12;
    }
    if (STATIC_MEDIA_TYPES.has(openingMediaType)) {
      score -= 10;
    }
    if (first45DuplicateSet.size > 0) {
      score -= Math.min(20, first45DuplicateSet.size * 8);
    }
  }

  const hookScore = Math.max(0, Math.min(100, Math.round(score)));

  return {
    scenes: outScenes,
    retentionReport: {
      hookScore,
      first45sSceneCount,
      first45sMaxSceneSec: roundedMaxSec,
      first45sMediaTypes,
      cameraDiversifiedCount,
      duplicateTemplateIndices,
      templateDiversifiedIndices,
      warnings,
    },
  };
}
