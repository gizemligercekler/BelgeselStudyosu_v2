import React, { useEffect, useMemo, useRef } from 'react';
import {
  ATMOSPHERE_FX_PROFILES,
  AtmosphereFxMode,
  AtmosphereFxProfile,
  MAX_SCENE_VISUAL_FX,
  TimelineScene,
} from '../types/editor';
import { resolveSceneMediaType } from '../utils/timelineMath';

export type CinemaVfxPreviewProfile = AtmosphereFxProfile;

export const CINEMA_VFX_PREVIEW_PROFILES: readonly CinemaVfxPreviewProfile[] = ATMOSPHERE_FX_PROFILES;

const PREVIEW_OPACITY_MAP: Record<CinemaVfxPreviewProfile, { subtle: number; vivid: number }> = {
  lightning: { subtle: 0.56, vivid: 0.78 },
  rain: { subtle: 0.44, vivid: 0.64 },
  smoke: { subtle: 0.44, vivid: 0.65 },
  embers: { subtle: 0.44, vivid: 0.64 },
  mist_wind: { subtle: 0.34, vivid: 0.52 },
  god_rays: { subtle: 0.38, vivid: 0.56 },
};

const NEGATIVE_GUARD_RE =
  /\b(sönmüş|sonmus|ocak\s+iz|kül|kul|ateş\s+yok|ates\s+yok|yağmur\s+yok|yagmur\s+yok|şimşek\s+yok|simsek\s+yok|duman\s+yok|no\s+rain|no\s+fire|no\s+lightning|no\s+smoke|extinguished|cold\s+hearth|metafor|mecaz)\b/i;

const PROFILE_PREVIEW_RULES: ReadonlyArray<{
  profile: CinemaVfxPreviewProfile;
  re: RegExp;
}> = [
  {
    profile: 'lightning',
    re: /(şimşek|simsek|yıldırım|yildirim|gök\s*gürültü|gok\s*gurultu|gürle|thunder|lightning|thunderbolt)/i,
  },
  {
    profile: 'rain',
    re: /(yağmur|yagmur|sağanak|saganak|fırtına|firtina|rainfall|rainstorm|downpour|drizzle|\brain(?:ing|y)?\b|\bstorm\w*\b|\btempest\w*\b)/i,
  },
  {
    profile: 'smoke',
    re: /(buhur|tütsü|tutsu|duman|incense|censer|rising\s+smoke|curling\s+smoke|smoke\s+plume)/i,
  },
  {
    profile: 'embers',
    re: /(kıvılcım|kivilcim|kor\s+yağmur|uçuşan\s+kor|meşale|mesale|yanan\s+ateş|sunak\s+ateş|ember|spark|cinder|torch|altar\s+fire|campfire|bonfire|\bflame\w*\b)/i,
  },
  {
    profile: 'mist_wind',
    re: /(sürüklenen\s+sis|sisli|puslu|kum\s+fırtına|toz\s+bulut|bozkır|rüzgâr|rüzgar|ruzgar|drifting\s+mist|swirling\s+mist|sandstorm|dust\s+storm|\bmist\w*\b|\bfog\w*\b|\bwindy?\b)/i,
  },
  {
    profile: 'god_rays',
    re: /(gök\s+ışığ|gok\s+isig|ışık\s+huzme|isik\s+huzme|ilahi\s+ışık|vahiy\s+ışığ|god\s*rays?|light\s+shafts?|sunbeams?|sunrays?|volumetric\s+light|heavenly\s+light|divine\s+light)/i,
  },
];

export function normalizeAtmosphereFxOverrideProfile(
  raw: unknown
): CinemaVfxPreviewProfile | 'none' | 'auto' {
  const norm = String(raw || '').trim().toLowerCase();
  if (norm === 'none' || norm === 'off') return 'none';
  if (
    norm === 'lightning' ||
    norm === 'rain' ||
    norm === 'smoke' ||
    norm === 'embers' ||
    norm === 'mist_wind' ||
    norm === 'god_rays'
  ) {
    return norm;
  }
  return 'auto';
}

const STOCK_PROVIDER_RE = /(?:^|[^a-z0-9])(?:pexels|pixabay|wikimedia)(?:$|[^a-z0-9])/i;

function isStockPreviewScene(scene: TimelineScene): boolean {
  const mt = String(scene.mediaType || '').trim().toLowerCase();
  if (mt === 'stock_video' || mt === 'stock_image') return true;
  if (Array.isArray(scene.candidatesUsed)) {
    for (const c of scene.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      const probe = `${c.source || ''} ${c.id || ''} ${c.filename || ''}`;
      if (STOCK_PROVIDER_RE.test(probe)) return true;
    }
  }
  if (Array.isArray(scene.videoClips)) {
    for (const clip of scene.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      const probe = `${clip.source || ''} ${clip.path || ''}`;
      if (STOCK_PROVIDER_RE.test(probe)) return true;
    }
  }
  return STOCK_PROVIDER_RE.test(String(scene.filename || ''));
}

export function resolveAutoPreviewAtmosphereProfile(
  scene: TimelineScene | null
): CinemaVfxPreviewProfile | null {
  if (!scene) return null;
  if (resolveSceneMediaType(scene) === 'motion_graphic') return null;

  const rawTag = String(scene.atmosphereTag || '').trim().toLowerCase();
  if (rawTag === 'none') return null;
  if (rawTag === 'lightning') return 'lightning';
  if (rawTag === 'rain' || rawTag === 'storm') return 'rain';
  if (rawTag === 'smoke') return 'smoke';
  if (rawTag === 'embers' || rawTag === 'fire') return 'embers';
  if (rawTag === 'mist_wind' || rawTag === 'wind') return 'mist_wind';
  if (rawTag === 'god_rays') return 'god_rays';

  const isStock = isStockPreviewScene(scene);
  const stockMetaTitles = Array.isArray(scene.candidatesUsed)
    ? scene.candidatesUsed
        .map((c) => (c && typeof c.title === 'string' ? c.title.trim() : ''))
        .filter(Boolean)
        .join(' ')
    : '';
  // v5.1.1 Stock Media Shield: never use leftover planner imagePrompt on stock_video / stock_image scenes
  const visualText = isStock
    ? `${scene.cleanTitle || ''} ${stockMetaTitles} ${scene.filename || ''}`.trim()
    : `${scene.cleanTitle || ''} ${scene.imagePrompt || ''}`.trim();
  const fullText = `${visualText} ${scene.matchedExcerpt || ''}`.trim();
  if (!fullText) return null;
  if (NEGATIVE_GUARD_RE.test(fullText)) return null;

  for (const rule of PROFILE_PREVIEW_RULES) {
    if (visualText && rule.re.test(visualText)) return rule.profile;
  }
  // Lightning can also trigger from explicit narration cues (mirrors atmosphere_fx.py)
  if (PROFILE_PREVIEW_RULES[0].re.test(fullText)) {
    return 'lightning';
  }
  return null;
}

/**
 * v5.2.0: Sahnede eşzamanlı gösterilecek tüm Atmosfer VFX profillerini (maks. 3) çözer.
 * Öncelik (`strictPlannedOnly = true` varsayılan):
 *  1. Genel `atmosphereFxMode === 'off'` veya `motion_graphic` -> `[]`
 *  2. Dolu `scene.atmosphereFxLayers` -> geçerli, tekilleştirilmiş, maks. 3 profil
 *  3. `atmosphereFxOverride === 'none'` -> `[]`
 *  4. `atmosphereFxOverride` 6 profilden biri -> `[override]`
 *  5. Açık `scene.plannedVisualFx` varsa -> o profiller
 *  6. `'auto'` / tanımsız -> `strictPlannedOnly: true` iken `[]` (kelimeden/temadan asla uydurmaz!);
 *     yalnızca opt-in `allowAutoGuess: true` verilirse otomatik algılama çalışır.
 */
export function resolvePreviewAtmosphereProfiles(
  scene: TimelineScene | null,
  atmosphereFxMode: AtmosphereFxMode,
  options?: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean }
): CinemaVfxPreviewProfile[] {
  if (!scene || atmosphereFxMode === 'off') return [];
  const isMotionScene = resolveSceneMediaType(scene) === 'motion_graphic';

  const strictPlannedOnly =
    isMotionScene || (options?.allowAutoGuess === true ? false : options?.strictPlannedOnly !== false);
  const validSet = new Set<string>(CINEMA_VFX_PREVIEW_PROFILES);

  if (Array.isArray(scene.atmosphereFxLayers) && scene.atmosphereFxLayers.length > 0) {
    const seen = new Set<CinemaVfxPreviewProfile>();
    const layers: CinemaVfxPreviewProfile[] = [];
    for (const raw of scene.atmosphereFxLayers) {
      const norm = String(raw || '').trim().toLowerCase();
      if (!validSet.has(norm)) continue;
      const prof = norm as CinemaVfxPreviewProfile;
      if (seen.has(prof)) continue;
      seen.add(prof);
      layers.push(prof);
      if (layers.length >= MAX_SCENE_VISUAL_FX) break;
    }
    if (layers.length > 0) return layers;
  }

  // v5.0.9: Strict per-scene manual `atmosphereFxOverride` precedence
  const override = normalizeAtmosphereFxOverrideProfile(scene.atmosphereFxOverride);
  if (override === 'none') return [];
  if (override !== 'auto') return [override];

  const rawConf =
    typeof scene.effectsConfidence === 'string'
      ? scene.effectsConfidence.trim().toLowerCase()
      : '';
  const confidenceBlocked = rawConf === 'low' || rawConf === 'medium';

  if (
    !confidenceBlocked &&
    Array.isArray(scene.plannedVisualFx) &&
    scene.plannedVisualFx.length > 0
  ) {
    const seen = new Set<CinemaVfxPreviewProfile>();
    const planned: CinemaVfxPreviewProfile[] = [];
    for (const raw of scene.plannedVisualFx) {
      const norm = String(raw || '').trim().toLowerCase();
      if (!validSet.has(norm)) continue;
      const prof = norm as CinemaVfxPreviewProfile;
      if (seen.has(prof)) continue;
      seen.add(prof);
      planned.push(prof);
      if (planned.length >= MAX_SCENE_VISUAL_FX) break;
    }
    if (planned.length > 0) return planned;
  }

  if (strictPlannedOnly) {
    return [];
  }

  const autoProf = resolveAutoPreviewAtmosphereProfile(scene);
  return autoProf ? [autoProf] : [];
}

export function resolvePreviewAtmosphereProfile(
  scene: TimelineScene | null,
  atmosphereFxMode: AtmosphereFxMode,
  options?: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean }
): CinemaVfxPreviewProfile | null {
  return resolvePreviewAtmosphereProfiles(scene, atmosphereFxMode, options)[0] ?? null;
}

function qrand(idx: number, salt: number): number {
  const v = (idx + 1) * 0.6180339887498949 + salt * 0.7548776662466927;
  return v - Math.floor(v);
}

/**
 * Deterministic cinema double-flash envelope:
 * ~40ms flash -> ~30ms dark -> ~80ms return-stroke peak -> ~280ms soft decay.
 */
export function evalPreviewLightningEnvelope(
  elapsedSec: number,
  sceneOrder: number
): { envelope: number; boltIndex: number } {
  const cycleSec = 3.0;
  const phaseOffset = (Math.max(1, sceneOrder) * 0.73) % 1.3;
  const absT = Math.max(0, elapsedSec) + phaseOffset;
  const t = ((absT % cycleSec) + cycleSec) % cycleSec;
  const cycleNum = Math.floor(absT / cycleSec);
  const boltIndex = Math.abs(cycleNum + sceneOrder) % 3;

  const dt = t - 0.42;
  let env = 0;
  if (dt >= 0 && dt < 0.04) {
    env = 0.66 * Math.sin(Math.PI * (dt / 0.04));
  } else if (dt >= 0.04 && dt < 0.07) {
    env = 0.06;
  } else if (dt >= 0.07 && dt < 0.15) {
    env = 0.25 + 0.75 * Math.sin(Math.PI * ((dt - 0.07) / 0.08));
  } else if (dt >= 0.15 && dt < 0.43) {
    const p = (dt - 0.15) / 0.28;
    env = 0.58 * Math.pow(1 - p, 2.3);
  }
  return { envelope: env, boltIndex };
}

function midpointDisplace(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  depth: number,
  disp: number,
  seed: number
): Array<[number, number]> {
  let pts: Array<[number, number]> = [
    [x0, y0],
    [x1, y1],
  ];
  let curDisp = disp;
  for (let lvl = 0; lvl < depth; lvl++) {
    const next: Array<[number, number]> = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      let mx = (ax + bx) * 0.5;
      let my = (ay + by) * 0.5;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const px = -dy / len;
        const py = dx / len;
        const jitter = (qrand(seed * 131 + lvl * 37 + i * 17, 43.7 + lvl * 5.1) - 0.5) * 2;
        mx += px * jitter * curDisp;
        my += py * jitter * curDisp * 0.35;
      }
      next.push([mx, my], [bx, by]);
    }
    pts = next;
    curDisp *= 0.54;
  }
  return pts;
}

function drawRainLayers(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  vivid: boolean,
  densityScale = 1.0
): void {
  const u = (t % 6.0) / 6.0;
  const counts = [
    Math.round((vivid ? 95 : 68) * densityScale),
    Math.round((vivid ? 62 : 44) * densityScale),
    Math.round((vivid ? 16 : 10) * densityScale),
  ];

  // Subtle bottom atmospheric rain mist
  const mistGrad = ctx.createLinearGradient(0, h * 0.74, 0, h);
  mistGrad.addColorStop(0, 'rgba(130, 152, 184, 0)');
  mistGrad.addColorStop(1, `rgba(148, 170, 200, ${vivid ? 0.16 : 0.11})`);
  ctx.fillStyle = mistGrad;
  ctx.fillRect(0, h * 0.74, w, h * 0.26);

  ctx.lineCap = 'round';
  for (let layer = 0; layer < 3; layer++) {
    const count = counts[layer];
    for (let i = 0; i < count; i++) {
      const idx = layer * 300 + i;
      const x0 = qrand(idx, 31.1 + layer * 4);
      const y0 = qrand(idx, 32.7 + layer * 4);
      const cycles = layer === 0 ? 3 + (i % 2) : layer === 1 ? 5 + (i % 3) : 7 + (i % 2);
      const len =
        layer === 0
          ? 10 + qrand(idx, 34.3) * 9
          : layer === 1
            ? 17 + qrand(idx, 34.3) * 14
            : 28 + qrand(idx, 34.3) * 18;
      const prog = (y0 + u * cycles) % 1.0;
      const py = prog * (h + 50) - 25;
      const px = (((x0 - prog * (0.12 + layer * 0.035)) % 1.0) + 1.0) % 1.0 * w;
      const dx = -len * (0.22 + layer * 0.03);
      const dy = len;
      const baseAlpha =
        layer === 0
          ? 0.14 + qrand(idx, 35.9) * 0.14
          : layer === 1
            ? 0.24 + qrand(idx, 35.9) * 0.24
            : 0.14 + qrand(idx, 35.9) * 0.14;

      const grad = ctx.createLinearGradient(px, py, px + dx, py + dy);
      grad.addColorStop(0, 'rgba(176, 204, 238, 0)');
      grad.addColorStop(0.75, `rgba(186, 212, 242, ${(baseAlpha * 0.85).toFixed(3)})`);
      grad.addColorStop(1, `rgba(218, 234, 252, ${baseAlpha.toFixed(3)})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = layer === 0 ? 0.75 : layer === 1 ? 1.05 : 2.3;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    }
  }
}

function drawSinglePreviewVfxLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  profile: CinemaVfxPreviewProfile,
  elapsedSec: number,
  sceneOrder: number,
  mode: AtmosphereFxMode,
  skipEmbeddedRain = false
): void {
  const vivid = mode === 'vivid';
  const t = Math.max(0, elapsedSec);

  if (profile === 'lightning') {
    if (!skipEmbeddedRain) {
      drawRainLayers(ctx, w, h, t, vivid, 0.55);
    }
    const { envelope, boltIndex } = evalPreviewLightningEnvelope(t, sceneOrder);
    if (envelope <= 0.02) return;

    const anchorFrac = boltIndex === 0 ? 0.68 : boltIndex === 1 ? 0.3 : 0.52;
    const ax = w * anchorFrac;

    // 75% Volumetric Upper-Cloud Sheet Flash (cold-white / lavender upper atmosphere)
    const glowLayers = [
      { cx: ax, cy: h * 0.11, rx: w * 0.42, ry: h * 0.34, a: 0.72 * envelope },
      { cx: w * (0.5 + (anchorFrac - 0.5) * 0.45), cy: h * 0.15, rx: w * 0.56, ry: h * 0.38, a: 0.38 * envelope },
    ];
    for (const gl of glowLayers) {
      ctx.save();
      ctx.translate(gl.cx, gl.cy);
      ctx.scale(1, gl.ry / gl.rx);
      const g = ctx.createRadialGradient(0, 0, gl.rx * 0.04, 0, 0, gl.rx);
      g.addColorStop(0, `rgba(232, 236, 255, ${gl.a.toFixed(3)})`);
      g.addColorStop(0.42, `rgba(176, 198, 252, ${(gl.a * 0.46).toFixed(3)})`);
      g.addColorStop(1, 'rgba(120, 150, 225, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, gl.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 25% Fine Midpoint-Displacement Fractal Bolt Core + Capillary Twigs
    const endX = ax + (boltIndex % 2 === 0 ? 1 : -1) * w * 0.05;
    const pts = midpointDisplace(ax, 0, endX, h * 0.44, 5, w * 0.036, 17 + boltIndex * 29);

    const strokePath = (
      pathPts: Array<[number, number]>,
      coreW: number,
      haloW: number,
      alphaMul: number
    ) => {
      if (pathPts.length < 2) return;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Wide atmospheric blue-lavender halo
      ctx.strokeStyle = `rgba(164, 196, 255, ${(envelope * 0.28 * alphaMul).toFixed(3)})`;
      ctx.lineWidth = haloW;
      ctx.beginPath();
      ctx.moveTo(pathPts[0][0], pathPts[0][1]);
      for (let i = 1; i < pathPts.length; i++) ctx.lineTo(pathPts[i][0], pathPts[i][1]);
      ctx.stroke();

      // Razor-fine hot white electric core
      ctx.strokeStyle = `rgba(252, 250, 255, ${(envelope * 0.94 * alphaMul).toFixed(3)})`;
      ctx.lineWidth = coreW;
      ctx.beginPath();
      ctx.moveTo(pathPts[0][0], pathPts[0][1]);
      for (let i = 1; i < pathPts.length; i++) ctx.lineTo(pathPts[i][0], pathPts[i][1]);
      ctx.stroke();
    };

    strokePath(pts, 1.3, 8.5, 1.0);
    // Tapering capillary side branches
    const n = pts.length - 1;
    const branchSpecs: Array<[number, number, number, number, number]> = [
      [Math.floor(n * 0.24), boltIndex % 2 === 0 ? 1 : -1, 0.11, 0.14, 0.62],
      [Math.floor(n * 0.48), boltIndex % 2 === 0 ? -1 : 1, 0.09, 0.12, 0.5],
      [Math.floor(n * 0.68), boltIndex % 2 === 0 ? 1 : -1, 0.07, 0.09, 0.36],
    ];
    branchSpecs.forEach(([ni, sign, bwf, bhf, gain], bi) => {
      const [bx0, by0] = pts[Math.max(1, Math.min(pts.length - 1, ni))];
      const bPts = midpointDisplace(
        bx0,
        by0,
        bx0 + sign * w * bwf,
        by0 + h * bhf,
        3,
        w * 0.016,
        91 + boltIndex * 41 + bi * 13
      );
      strokePath(bPts, 0.85, 4.2, gain);
    });
    return;
  }

  if (profile === 'rain') {
    drawRainLayers(ctx, w, h, t, vivid, 1.0);
    return;
  }

  if (profile === 'smoke') {
    // v5.2.5: +20% smoke visibility matching Python 0.38 (subtle) / 0.56 (vivid) 1:1
    const count = vivid ? 28 : 22;
    const u = (t % 6.0) / 6.0;
    for (let i = 0; i < count; i++) {
      const bx = qrand(i, 61.3) * w;
      const yOff = qrand(i, 62.9);
      const prog = (yOff + u) % 1.0;
      const phase = qrand(i, 65.7) * Math.PI * 2;
      const sway = 24 + qrand(i, 64.1) * 40;
      const cx =
        (((bx + Math.sin(u * Math.PI * 2 + phase) * sway + prog * 36) % (w + 120)) + (w + 120)) %
          (w + 120) -
        60;
      const cy = (1.06 - prog * 0.94) * h;
      const rx = (48 + qrand(i, 68.1) * 64) * (0.78 + prog * 0.56);
      const ry = rx * (0.52 + 0.18 * Math.sin(phase + prog * 3));
      const fade = Math.pow(Math.sin(Math.PI * prog), 1.25);
      const alpha = (vivid ? 0.17 : 0.125) * fade * (0.58 + 0.42 * qrand(i, 67.3));
      if (alpha <= 0.008) continue;

      // Multi-lobe organic curling smoke tuft (no hard circular edge)
      for (let lobe = -1; lobe <= 1; lobe++) {
        const lx = cx + lobe * rx * 0.34 + Math.sin(prog * 5 + i + lobe) * 10;
        const ly = cy + Math.abs(lobe) * ry * 0.18;
        const lrx = rx * (lobe === 0 ? 1.0 : 0.72);
        const lry = ry * (lobe === 0 ? 1.0 : 0.76);
        ctx.save();
        ctx.translate(lx, ly);
        ctx.scale(1, lry / lrx);
        const g = ctx.createRadialGradient(0, -lrx * 0.1, lrx * 0.06, 0, 0, lrx);
        g.addColorStop(0, `rgba(222, 204, 180, ${(alpha * 0.96).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(188, 174, 158, ${(alpha * 0.50).toFixed(3)})`);
        g.addColorStop(1, 'rgba(160, 150, 140, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, lrx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    return;
  }

  if (profile === 'embers') {
    const u = (t % 6.0) / 6.0;
    // Warm bottom hearth/altar underglow
    const bg = ctx.createLinearGradient(0, h * 0.62, 0, h);
    bg.addColorStop(0, 'rgba(235, 110, 32, 0)');
    bg.addColorStop(1, `rgba(235, 110, 32, ${vivid ? 0.24 : 0.16})`);
    ctx.fillStyle = bg;
    ctx.fillRect(0, h * 0.62, w, h * 0.38);

    const count = vivid ? 64 : 46;
    for (let i = 0; i < count; i++) {
      const tier = qrand(i, 9.7);
      const isBokeh = tier >= 0.8;
      const isFar = tier < 0.45;
      const cycles = isFar ? 2 + (i % 2) : isBokeh ? 2 : 1 + (i % 2);
      const prog = (qrand(i, 2.7) + u * cycles) % 1.0;
      const phase = qrand(i, 7.3) * Math.PI * 2;
      const sway = (isFar ? 12 : isBokeh ? 28 : 20) + qrand(i, 5.9) * 20;
      const cx =
        (((qrand(i, 1.3) * w + Math.sin(u * Math.PI * 2 * cycles + phase) * sway + prog * 38) % w) +
          w) %
        w;
      const cy = (1.05 - prog * 0.96) * h;
      const fade = Math.sin(Math.PI * prog);
      const flicker = 0.66 + 0.34 * Math.sin(u * Math.PI * 2 * 3 + phase);
      const alpha = fade * flicker * (isBokeh ? 0.56 : 0.88);
      const r = isFar ? 1.8 : isBokeh ? 7.5 + qrand(i, 4.1) * 5.5 : 3.4;

      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      if (isBokeh) {
        g.addColorStop(0, `rgba(255, 178, 72, ${(alpha * 0.55).toFixed(3)})`);
        g.addColorStop(0.65, `rgba(255, 134, 42, ${(alpha * 0.72).toFixed(3)})`);
        g.addColorStop(1, 'rgba(220, 68, 16, 0)');
      } else {
        g.addColorStop(0, `rgba(255, 240, 174, ${alpha.toFixed(3)})`);
        g.addColorStop(0.45, `rgba(255, 148, 46, ${(alpha * 0.58).toFixed(3)})`);
        g.addColorStop(1, 'rgba(235, 76, 18, 0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (profile === 'mist_wind') {
    const u = (t % 6.0) / 6.0;
    const bands = vivid ? 18 : 13;
    for (let i = 0; i < bands; i++) {
      const x0 = qrand(i, 71.1);
      const y0 = 0.22 + qrand(i, 72.7) * 0.66;
      const phase = qrand(i, 75.9) * Math.PI * 2;
      const cx = (((x0 + u) % 1.0) * (w + 260)) - 130;
      const cy = y0 * h + Math.sin(u * Math.PI * 2 + phase) * 14;
      const rx = 110 + qrand(i, 74.3) * 130;
      const ry = 22 + qrand(i, 77.5) * 28;
      const a = (vivid ? 0.14 : 0.1) * (0.55 + 0.45 * qrand(i, 79.1));
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, 0, 4, 0, 0, rx);
      g.addColorStop(0, `rgba(206, 198, 182, ${a.toFixed(3)})`);
      g.addColorStop(0.55, `rgba(184, 176, 164, ${(a * 0.45).toFixed(3)})`);
      g.addColorStop(1, 'rgba(166, 160, 150, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // Fine windborne dust specks
    const specks = vivid ? 42 : 28;
    for (let i = 0; i < specks; i++) {
      const px = (((qrand(i, 21.3) + u * (1 + (i % 2))) % 1.0) * w);
      const py = (0.1 + qrand(i, 22.9) * 0.8) * h + Math.sin(u * Math.PI * 2 + i) * 9;
      ctx.fillStyle = `rgba(228, 212, 182, ${(0.22 + qrand(i, 27.7) * 0.25).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, 1.1 + qrand(i, 24.5) * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  // v5.2.4 'god_rays' — 3-Layer Cinema Sun Optics (ZERO hard ruler-straight triangle cones):
  //  1) Soft upper golden-amber radial sun bloom
  //  2) Feather-edged volumetric sunbeams via soft rotated radial ellipses
  //  3) Slow-drifting golden bokeh dust motes inside the beam corridor
  const u = (t % 6.0) / 6.0;
  const sunX = w * (0.20 + 0.018 * Math.sin(u * Math.PI * 2));
  const sunY = -h * 0.06;
  const bloomBreath = 0.84 + 0.16 * Math.sin(u * Math.PI * 2 + 0.5);
  const bloomR = Math.max(w, h) * 0.58;
  const sunBloom = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, bloomR);
  sunBloom.addColorStop(0, `rgba(255, 226, 158, ${((vivid ? 0.34 : 0.24) * bloomBreath).toFixed(3)})`);
  sunBloom.addColorStop(0.34, `rgba(248, 206, 128, ${((vivid ? 0.19 : 0.13) * bloomBreath).toFixed(3)})`);
  sunBloom.addColorStop(0.72, `rgba(240, 190, 110, ${((vivid ? 0.06 : 0.04) * bloomBreath).toFixed(3)})`);
  sunBloom.addColorStop(1, 'rgba(240, 190, 110, 0)');
  ctx.fillStyle = sunBloom;
  ctx.fillRect(0, 0, w, h);

  const rayCount = 6;
  for (let i = 0; i < rayCount; i++) {
    const frac = i / Math.max(1, rayCount - 1);
    const swayAng = Math.sin(u * Math.PI * 2 + i * 1.35) * 0.032;
    const angle = 0.40 + frac * 0.86 + swayAng;
    const beamLen = h * (0.96 + (i % 3) * 0.14);
    const beamSpread = (42 + (i % 3) * 16) * (w / 640);
    const breathe = 0.72 + 0.28 * Math.sin(u * Math.PI * 2 + i * 1.9);
    const a = (vivid ? 0.14 : 0.095) * breathe;

    ctx.save();
    ctx.translate(sunX + (frac - 0.3) * w * 0.14, sunY);
    ctx.rotate(angle);
    ctx.scale(1, beamSpread / Math.max(1, beamLen * 0.55));
    const rg = ctx.createRadialGradient(beamLen * 0.36, 0, 0, beamLen * 0.42, 0, beamLen * 0.62);
    rg.addColorStop(0, `rgba(255, 230, 168, ${(a * 1.25).toFixed(3)})`);
    rg.addColorStop(0.45, `rgba(248, 210, 136, ${(a * 0.68).toFixed(3)})`);
    rg.addColorStop(0.78, `rgba(242, 196, 118, ${(a * 0.18).toFixed(3)})`);
    rg.addColorStop(1, 'rgba(240, 190, 110, 0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(beamLen * 0.42, 0, beamLen * 0.62, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const motes = vivid ? 64 : 44;
  for (let i = 0; i < motes; i++) {
    const bx = qrand(i, 11.1) * w;
    const by = qrand(i, 12.7) * h * 0.9;
    const phase = qrand(i, 17.5) * Math.PI * 2;
    const cx = (((bx + Math.sin(u * Math.PI * 2 + phase) * 16) % w) + w) % w;
    const cy = (((by + Math.cos(u * Math.PI * 2 + phase * 0.7) * 9) % h) + h) % h;
    const pulse = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(u * Math.PI * 2 * (1 + (i % 2)) + phase));
    const isBokeh = i % 4 === 0;
    const r = isBokeh ? 2.6 + qrand(i, 14.3) * 3.0 : 1.2 + qrand(i, 14.3) * 1.9;
    const mg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 2.8);
    mg.addColorStop(0, `rgba(255, 244, 206, ${(pulse * (isBokeh ? 0.36 : 0.74)).toFixed(3)})`);
    mg.addColorStop(0.55, `rgba(248, 216, 148, ${(pulse * (isBokeh ? 0.18 : 0.32)).toFixed(3)})`);
    mg.addColorStop(1, 'rgba(246, 214, 146, 0)');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPreviewVfxLayersFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  profiles: readonly CinemaVfxPreviewProfile[],
  elapsedSec: number,
  sceneOrder: number,
  mode: AtmosphereFxMode
): void {
  ctx.clearRect(0, 0, w, h);
  if (profiles.length === 0) return;

  const hasExplicitRain = profiles.includes('rain');
  const intensityKey = mode === 'vivid' ? 'vivid' : 'subtle';

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const layerOpacity = PREVIEW_OPACITY_MAP[prof][intensityKey];
    ctx.save();
    ctx.globalAlpha = layerOpacity;
    if (i > 0) {
      ctx.globalCompositeOperation = 'screen';
    }
    drawSinglePreviewVfxLayer(
      ctx,
      w,
      h,
      prof,
      elapsedSec,
      sceneOrder + i * 7,
      mode,
      prof === 'lightning' && hasExplicitRain
    );
    ctx.restore();
  }
}

interface CinemaVfxPreviewOverlayProps {
  /** Geriye uyumlu tekil profil girişi */
  profile?: CinemaVfxPreviewProfile;
  /** v5.1.4: Eşzamanlı çoklu görsel efekt katmanları (maks. 3) */
  profiles?: readonly CinemaVfxPreviewProfile[];
  elapsedSec: number;
  sceneOrder: number;
  mode: AtmosphereFxMode;
}

export const CinemaVfxPreviewOverlay: React.FC<CinemaVfxPreviewOverlayProps> = ({
  profile,
  profiles,
  elapsedSec,
  sceneOrder,
  mode,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeProfiles = useMemo<CinemaVfxPreviewProfile[]>(() => {
    const rawList: Array<CinemaVfxPreviewProfile | undefined> =
      Array.isArray(profiles) && profiles.length > 0 ? [...profiles] : profile ? [profile] : [];
    const validSet = new Set<string>(CINEMA_VFX_PREVIEW_PROFILES);
    const seen = new Set<CinemaVfxPreviewProfile>();
    const out: CinemaVfxPreviewProfile[] = [];
    for (const item of rawList) {
      if (!item || !validSet.has(item) || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
      if (out.length >= MAX_SCENE_VISUAL_FX) break;
    }
    return out;
  }, [profile, profiles]);

  const activeProfilesKey = activeProfiles.join(',');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || activeProfiles.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawPreviewVfxLayersFrame(
      ctx,
      canvas.width,
      canvas.height,
      activeProfiles,
      elapsedSec,
      sceneOrder,
      mode
    );
  }, [activeProfiles, activeProfilesKey, elapsedSec, sceneOrder, mode]);

  if (mode === 'off' || activeProfiles.length === 0) return null;

  return (
    <div
      data-testid={
        activeProfiles.includes('lightning') ? 'preview-lightning-overlay' : 'preview-vfx-overlay'
      }
      data-vfx-profile={activeProfiles[0]}
      data-vfx-profiles={activeProfilesKey}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[7] overflow-hidden"
      style={{ mixBlendMode: 'screen', opacity: 1 }}
    >
      <canvas
        ref={canvasRef}
        width={640}
        height={360}
        className="h-full w-full"
      />
    </div>
  );
};
