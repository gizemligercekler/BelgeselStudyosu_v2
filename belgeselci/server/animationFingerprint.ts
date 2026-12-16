import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { writeJsonFileAtomic } from './timelineIo';

export const ANIMATION_FINGERPRINT_SCHEMA_VERSION = 'v5.0.8';
export const ANIMATION_MIN_VALID_MP4_BYTES = 10 * 1024; // 10 KB

export interface AnimationFingerprintParts {
  theme: string;
  spec: string;
  backdrop: string;
  html: string;
  engine: string;
  duration: string;
}

export interface AnimationFingerprintSidecar {
  schemaVersion: string;
  fingerprint: string;
  parts: AnimationFingerprintParts;
  renderedPath: string;
  template: string;
  renderedAt: string;
}

export interface SceneAnimationFingerprintStatus {
  sceneIndex: number;
  sceneId: string;
  orderNumber: number;
  cleanTitle: string;
  template: string;
  renderedPath: string | null;
  fingerprint: string;
  storedFingerprint: string | null;
  parts: AnimationFingerprintParts;
  needsRefresh: boolean;
  reasonsTr: string[];
  renderedAt?: string | null;
}

export interface ProjectAnimationsFingerprintSummary {
  ok: true;
  projectSlug: string;
  total: number;
  changedCount: number;
  upToDateCount: number;
  scenes: SceneAnimationFingerprintStatus[];
}

export interface ComputeSceneAnimationFingerprintInput {
  projectDir: string;
  motionEngineDir: string;
  scene: Record<string, unknown>;
  sceneIndex: number;
  projectVisualContext: {
    motionThemeId?: string | null;
    visualMoodPreset?: string | null;
    culturalMotif?: string | null;
    atmosphereFxMode?: string | null;
  };
  /** Optional explicit rendered MP4 relative path (e.g. "media/motion/scene_1.mp4") */
  renderedPathOverride?: string | null;
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function sha256File(absPath: string): Promise<string | null> {
  try {
    const buf = await fsp.readFile(absPath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Deterministic canonical JSON serializer (recursively sorts object keys).
 * Guarantees identical hashes regardless of key insertion order.
 */
export function canonicalizeForHash(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForHash(item));
  }
  if (typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      const val = src[key];
      if (val === undefined) continue;
      sorted[key] = canonicalizeForHash(val);
    }
    return sorted;
  }
  return String(value);
}

function resolveSafeWithinDir(baseDir: string, rawRel: unknown): string | null {
  if (typeof rawRel !== 'string') return null;
  const trimmed = rawRel.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 512) return null;
  if (/^https?:/i.test(trimmed) || /^data:/i.test(trimmed)) return null;
  const normRoot = path.resolve(baseDir);
  const rootPrefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;

  let candidate: string;
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    candidate = path.resolve(trimmed);
  } else {
    const cleaned = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
    const segments = cleaned.split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((s) => s === '..' || s === '.')) {
      return null;
    }
    candidate = path.resolve(normRoot, ...segments);
  }

  if (candidate !== normRoot && !candidate.startsWith(rootPrefix)) {
    return null;
  }
  return candidate;
}

export function getAnimationFingerprintSidecarPath(mp4AbsPath: string): string {
  const clean = path.resolve(mp4AbsPath);
  if (/\.mp4$/i.test(clean)) {
    return clean.replace(/\.mp4$/i, '.anim.fp.json');
  }
  return `${clean}.anim.fp.json`;
}

export function isMotionAnimationScene(scene: Record<string, unknown> | null | undefined): boolean {
  if (!scene || typeof scene !== 'object') return false;
  const mediaType = String(scene.mediaType || scene.media_type || '').trim().toLowerCase();
  if (mediaType === 'motion_graphic' || mediaType === 'custom_html') return true;
  const ms = scene.motionSpec as Record<string, unknown> | undefined;
  if (ms && typeof ms === 'object') {
    const tpl = String(ms.template || '').trim().toLowerCase();
    if (tpl === 'custom_html') return true;
    if (typeof ms.customHtmlPath === 'string' && ms.customHtmlPath.trim()) return true;
    if (typeof ms.inlineHtml === 'string' && ms.inlineHtml.trim()) return true;
  }
  return false;
}

function extractMotionTemplate(scene: Record<string, unknown>): string {
  const ms = scene.motionSpec as Record<string, unknown> | undefined;
  const tpl = String(ms?.template || scene.motionTemplate || '').trim();
  if (tpl) return tpl;
  if (
    (typeof ms?.customHtmlPath === 'string' && ms.customHtmlPath.trim()) ||
    (typeof ms?.inlineHtml === 'string' && ms.inlineHtml.trim())
  ) {
    return 'custom_html';
  }
  return 'highlighter_doc';
}

function resolveCandidateRenderedRelPath(
  projectDir: string,
  scene: Record<string, unknown>,
  orderNumber: number,
  renderedPathOverride?: string | null
): string | null {
  const ms = scene.motionSpec as Record<string, unknown> | undefined;
  const rawCandidates: Array<unknown> = [
    renderedPathOverride,
    ms?.renderedPath,
    typeof scene.filename === 'string' && /\.mp4$/i.test(scene.filename) ? scene.filename : null,
  ];
  if (Array.isArray(scene.videoClips)) {
    for (const clip of scene.videoClips) {
      if (clip && typeof clip === 'object' && typeof (clip as Record<string, unknown>).path === 'string') {
        rawCandidates.push((clip as Record<string, unknown>).path);
      }
    }
  }

  for (const raw of rawCandidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!/\.mp4$/i.test(cleaned)) continue;
    const abs = resolveSafeWithinDir(projectDir, cleaned);
    if (abs) {
      return path.relative(path.resolve(projectDir), abs).split(path.sep).join('/');
    }
  }

  // Fallback check standard convention media/motion/scene_<order>.mp4 if it exists on disk
  const padded = String(orderNumber).padStart(2, '0');
  const conventions = [
    `media/motion/scene_${padded}.mp4`,
    `media/motion/scene_${orderNumber}.mp4`,
    `media/motion/motion_${padded}.mp4`,
    `media/motion/motion_${orderNumber}.mp4`,
  ];
  for (const rel of conventions) {
    const abs = resolveSafeWithinDir(projectDir, rel);
    if (abs && fs.existsSync(abs)) {
      return rel;
    }
  }
  return null;
}

function resolveBackdropImageAbsPath(projectDir: string, scene: Record<string, unknown>): string | null {
  const ms = scene.motionSpec as Record<string, unknown> | undefined;
  const msData = (
    ms?.data && typeof ms.data === 'object' && !Array.isArray(ms.data) ? ms.data : {}
  ) as Record<string, unknown>;

  const imageExtRe = /\.(?:png|jpe?g|webp|avif|bmp)$/i;
  const candidates: Array<unknown> = [
    msData.imagePath,
    msData.backgroundImage,
    msData.backdrop,
    msData.photoPath,
    ms?.imagePath,
    ms?.backgroundImage,
    scene.imagePath,
    typeof scene.filename === 'string' && imageExtRe.test(scene.filename) ? scene.filename : null,
  ];

  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const tries = [cleaned, `media/${cleaned}`, `media/images/${cleaned}`, `media/ai/${cleaned}`];
    for (const rel of tries) {
      const abs = resolveSafeWithinDir(projectDir, rel);
      if (abs && fs.existsSync(abs)) {
        try {
          if (fs.statSync(abs).isFile()) return abs;
        } catch {
          // continue
        }
      }
    }
  }
  return null;
}

async function computeEnginePartHash(motionEngineDir: string, template: string): Promise<string> {
  const safeTemplate = template.replace(/[^a-zA-Z0-9_-]/g, '');
  const engineFiles: Array<{ label: string; absPath: string }> = [
    {
      label: 'cinema_v5_runtime.js',
      absPath: path.join(motionEngineDir, 'cinema_v5', 'cinema_v5_runtime.js'),
    },
    {
      label: 'cinema_v5_kit.css',
      absPath: path.join(motionEngineDir, 'cinema_v5', 'cinema_v5_kit.css'),
    },
    {
      label: 'cinema_actors.js',
      absPath: path.join(motionEngineDir, 'templates', 'cinema_actors.js'),
    },
  ];
  if (safeTemplate && safeTemplate !== 'custom_html') {
    engineFiles.push({
      label: `templates/${safeTemplate}.html`,
      absPath: path.join(motionEngineDir, 'templates', `${safeTemplate}.html`),
    });
  }

  const hashes: Record<string, string> = {};
  for (const f of engineFiles) {
    const h = await sha256File(f.absPath);
    hashes[f.label] = h ?? 'missing';
  }
  return sha256Text(JSON.stringify(canonicalizeForHash({ template: safeTemplate, files: hashes })));
}

async function computeHtmlPartHash(
  projectDir: string,
  scene: Record<string, unknown>,
  template: string
): Promise<string> {
  const ms = scene.motionSpec as Record<string, unknown> | undefined;
  const rawHtmlPath =
    typeof ms?.customHtmlPath === 'string' && ms.customHtmlPath.trim()
      ? ms.customHtmlPath.trim()
      : typeof scene.customHtmlPath === 'string' && scene.customHtmlPath.trim()
        ? scene.customHtmlPath.trim()
        : '';

  if (rawHtmlPath) {
    const absHtml = resolveSafeWithinDir(projectDir, rawHtmlPath);
    if (absHtml) {
      const fileHash = await sha256File(absHtml);
      if (fileHash) {
        return sha256Text(`file:${rawHtmlPath.replace(/\\/g, '/')}:${fileHash}`);
      }
    }
    return sha256Text(`missing_html:${rawHtmlPath.replace(/\\/g, '/')}`);
  }

  const inlineHtml =
    typeof ms?.inlineHtml === 'string' && ms.inlineHtml.trim()
      ? ms.inlineHtml
      : typeof scene.inlineHtml === 'string' && scene.inlineHtml.trim()
        ? scene.inlineHtml
        : '';
  if (inlineHtml) {
    return sha256Text(`inline:${sha256Text(inlineHtml)}`);
  }

  return sha256Text(`builtin:${template}`);
}

export async function computeSceneAnimationFingerprint(
  input: ComputeSceneAnimationFingerprintInput
): Promise<SceneAnimationFingerprintStatus> {
  const { projectDir, motionEngineDir, scene, sceneIndex, projectVisualContext } = input;
  const orderNumber = Number(scene.orderNumber) || sceneIndex + 1;
  const sceneId = String(scene.id || `scene_${orderNumber}`).trim() || `scene_${orderNumber}`;
  const cleanTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
  const template = extractMotionTemplate(scene);
  const ms = (
    scene.motionSpec && typeof scene.motionSpec === 'object' && !Array.isArray(scene.motionSpec)
      ? scene.motionSpec
      : {}
  ) as Record<string, unknown>;
  const msData =
    ms.data && typeof ms.data === 'object' && !Array.isArray(ms.data)
      ? (ms.data as Record<string, unknown>)
      : {};

  // 1) Theme / global visual context part (excludes SFX, subtitles, BGM, brandPackaging)
  const themePayload = canonicalizeForHash({
    motionThemeId: String(projectVisualContext.motionThemeId || '').trim().toLowerCase(),
    visualMoodPreset: String(projectVisualContext.visualMoodPreset || '').trim().toLowerCase(),
    culturalMotif: String(projectVisualContext.culturalMotif || '').trim().toLowerCase(),
    atmosphereFxMode: String(projectVisualContext.atmosphereFxMode || '').trim().toLowerCase(),
  });
  const themeHash = sha256Text(JSON.stringify(themePayload));

  // 2) Duration part (rounded to 0.05s)
  const rawDur = Number(scene.renderDurationSec ?? scene.durationSec ?? 0);
  const roundedDur = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 20) / 20 : 0;
  const durationHash = sha256Text(roundedDur.toFixed(2));

  // 3) Scene animation spec part (canonical key-sorted motionSpec.data + scene visual metadata)
  const normalizedFxLayers = Array.isArray(scene.atmosphereFxLayers)
    ? scene.atmosphereFxLayers
        .map((item) => String(item || '').trim().toLowerCase())
        .filter(Boolean)
    : [];
  const specPayload = canonicalizeForHash({
    template,
    data: msData,
    motionAtmosphere: String(msData.atmosphere || '').trim().toLowerCase(),
    cleanTitle: String(scene.cleanTitle || '').trim(),
    era: String(scene.era || '').trim(),
    atmosphereFx: String(scene.atmosphereFx || scene.atmosphereTag || '').trim(),
    atmosphereFxOverride: String(scene.atmosphereFxOverride || '').trim().toLowerCase(),
    ...(normalizedFxLayers.length > 0 ? { atmosphereFxLayers: normalizedFxLayers } : {}),
    lightingMood: String(scene.lightingMood || '').trim(),
  });
  const specHash = sha256Text(JSON.stringify(specPayload));

  // 4) Backdrop image real bytes SHA-256
  const backdropAbs = resolveBackdropImageAbsPath(projectDir, scene);
  let backdropHash: string;
  if (backdropAbs) {
    const bytesHash = await sha256File(backdropAbs);
    const relBackdrop = path.relative(path.resolve(projectDir), backdropAbs).split(path.sep).join('/');
    backdropHash = bytesHash
      ? sha256Text(`backdrop:${relBackdrop}:${bytesHash}`)
      : sha256Text(`backdrop_missing:${relBackdrop}`);
  } else {
    backdropHash = sha256Text('backdrop:none');
  }

  // 5) Custom HTML real bytes SHA-256
  const htmlHash = await computeHtmlPartHash(projectDir, scene, template);

  // 6) Engine & template files combined SHA-256
  const engineHash = await computeEnginePartHash(motionEngineDir, template);

  const parts: AnimationFingerprintParts = {
    theme: themeHash,
    spec: specHash,
    backdrop: backdropHash,
    html: htmlHash,
    engine: engineHash,
    duration: durationHash,
  };

  const fingerprint = sha256Text(
    JSON.stringify(
      canonicalizeForHash({
        schemaVersion: ANIMATION_FINGERPRINT_SCHEMA_VERSION,
        parts,
      })
    )
  );

  const renderedRel = resolveCandidateRenderedRelPath(
    projectDir,
    scene,
    orderNumber,
    input.renderedPathOverride
  );

  // Fail-safe output & sidecar checks
  const reasonsTr: string[] = [];
  let needsRefresh = false;
  let storedFingerprint: string | null = null;
  let renderedAt: string | null = null;

  const mp4Abs = renderedRel ? resolveSafeWithinDir(projectDir, renderedRel) : null;
  let mp4Valid = false;
  if (mp4Abs) {
    try {
      const stat = await fsp.stat(mp4Abs);
      if (stat.isFile() && stat.size >= ANIMATION_MIN_VALID_MP4_BYTES) {
        mp4Valid = true;
      }
    } catch {
      mp4Valid = false;
    }
  }

  if (!mp4Valid || !mp4Abs) {
    needsRefresh = true;
    reasonsTr.push('Animasyon videosu eksik/bozuk');
  } else {
    const sidecarPath = getAnimationFingerprintSidecarPath(mp4Abs);
    let sidecar: AnimationFingerprintSidecar | null = null;
    try {
      const raw = await fsp.readFile(sidecarPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<AnimationFingerprintSidecar>;
      if (parsed && typeof parsed === 'object' && typeof parsed.fingerprint === 'string') {
        sidecar = parsed as AnimationFingerprintSidecar;
      }
    } catch {
      sidecar = null;
    }

    if (!sidecar) {
      needsRefresh = true;
      reasonsTr.push('İlk parmak izi kaydı yok — güvenli tazeleme');
    } else {
      storedFingerprint = sidecar.fingerprint;
      renderedAt = typeof sidecar.renderedAt === 'string' ? sidecar.renderedAt : null;
      if (sidecar.fingerprint !== fingerprint) {
        needsRefresh = true;
        const prev = sidecar.parts || ({} as Partial<AnimationFingerprintParts>);
        if (prev.theme !== parts.theme) reasonsTr.push('Tema/Atmosfer/Motif değişti');
        if (prev.backdrop !== parts.backdrop) reasonsTr.push('Arka plan görseli değişti');
        if (prev.html !== parts.html) reasonsTr.push('HTML kodu değişti');
        if (prev.spec !== parts.spec) reasonsTr.push('Animasyon verisi/aktör değişti');
        if (prev.duration !== parts.duration) reasonsTr.push('Sahne süresi değişti');
        if (prev.engine !== parts.engine) reasonsTr.push('Animasyon motoru/şablonu güncellendi');
        if (reasonsTr.length === 0) reasonsTr.push('Animasyon girdileri değişti');
      }
    }
  }

  return {
    sceneIndex,
    sceneId,
    orderNumber,
    cleanTitle,
    template,
    renderedPath: renderedRel,
    fingerprint,
    storedFingerprint,
    parts,
    needsRefresh,
    reasonsTr,
    renderedAt,
  };
}

export async function writeSceneAnimationFingerprintSidecar(
  input: ComputeSceneAnimationFingerprintInput & { renderedPath: string }
): Promise<{ sidecarPath: string; sidecar: AnimationFingerprintSidecar } | null> {
  const mp4Abs = resolveSafeWithinDir(input.projectDir, input.renderedPath);
  if (!mp4Abs) return null;
  const computed = await computeSceneAnimationFingerprint({
    ...input,
    renderedPathOverride: input.renderedPath,
  });
  const sidecarPath = getAnimationFingerprintSidecarPath(mp4Abs);
  const sidecar: AnimationFingerprintSidecar = {
    schemaVersion: ANIMATION_FINGERPRINT_SCHEMA_VERSION,
    fingerprint: computed.fingerprint,
    parts: computed.parts,
    renderedPath: input.renderedPath.replace(/\\/g, '/').replace(/^\/+/, ''),
    template: computed.template,
    renderedAt: new Date().toISOString(),
  };
  await fsp.mkdir(path.dirname(sidecarPath), { recursive: true });
  await writeJsonFileAtomic(sidecarPath, sidecar);
  return { sidecarPath, sidecar };
}

export async function evaluateProjectAnimationsFingerprintStatus(params: {
  projectSlug: string;
  projectDir: string;
  motionEngineDir: string;
  timeline: Record<string, unknown>;
  brandConfig?: {
    motionThemeId?: string | null;
    visualMoodPreset?: string | null;
    culturalMotif?: string | null;
  } | null;
}): Promise<ProjectAnimationsFingerprintSummary> {
  const { projectSlug, projectDir, motionEngineDir, timeline, brandConfig } = params;
  const rawScenes = Array.isArray(timeline.scenes)
    ? (timeline.scenes as Array<Record<string, unknown>>)
    : [];

  const projectVisualContext = {
    motionThemeId: String(
      timeline.motionThemeId ?? brandConfig?.motionThemeId ?? ''
    ).trim() || null,
    visualMoodPreset: String(
      timeline.visualMoodPreset ?? brandConfig?.visualMoodPreset ?? ''
    ).trim() || null,
    culturalMotif: String(
      timeline.culturalMotif ?? brandConfig?.culturalMotif ?? ''
    ).trim() || null,
    atmosphereFxMode: String(timeline.atmosphereFxMode ?? '').trim() || null,
  };

  const results: SceneAnimationFingerprintStatus[] = [];
  for (let i = 0; i < rawScenes.length; i++) {
    const sc = rawScenes[i];
    if (!isMotionAnimationScene(sc)) continue;
    const status = await computeSceneAnimationFingerprint({
      projectDir,
      motionEngineDir,
      scene: sc,
      sceneIndex: i,
      projectVisualContext,
    });
    results.push(status);
  }

  const changedCount = results.filter((r) => r.needsRefresh).length;
  const upToDateCount = results.length - changedCount;

  return {
    ok: true,
    projectSlug,
    total: results.length,
    changedCount,
    upToDateCount,
    scenes: results,
  };
}
