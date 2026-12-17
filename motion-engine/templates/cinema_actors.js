/**
 * BelgeselStudyosu v3.5 — CinemaActors Offline Deterministic Canvas 2D Actor Library
 * ----------------------------------------------------------------------------------
 * Zero external dependencies, 100% offline, 100% deterministic with respect to `t` (seconds).
 * NEVER uses Math.random() or requestAnimationFrame; all variation is driven by fixed seeds
 * and smooth analytic kinematics (sine/cosine/Bezier/easing).
 *
 * Exposed globally as `window.CinemaActors`:
 *   - drawBirdFlock(ctx, t, opts)
 *   - drawWalkingCaravan(ctx, t, opts)
 *   - drawSailingShip(ctx, t, opts)
 *   - drawAircraftRoute(ctx, t, opts)
 *   - drawRunningAnimals(ctx, t, opts)
 *   - drawTorchFireAndEmbers(ctx, t, opts)
 *   - drawMonumentRise(ctx, t, opts)
 *   - drawAtmosphereLayer(ctx, t, opts)
 *   - drawSwayingFoliage(ctx, t, opts)     (v5.0.1 — wind-physics olive branches, wheat stalks, reeds/meadow)
 *   - drawRunningDeer(ctx, t, opts)        (alias: deer — graceful leaping steppe gazelle/deer herd)
 *   - drawFallingWheat(ctx, t, opts)       (alias: wheat — swaying golden wheat stalks & drifting grains)
 *   - drawSoaringVultures(ctx, t, opts)    (alias: vultures — large circling raptors with slotted wingtips)
 *   - drawGuide(ctx, t, duration, opts)    (alias: CinemaActors.guide — documentary professor / guide)
 *   - renderActorList(ctx, t, actors, width, height, duration)
 */
(function (globalScope) {
  'use strict';

  if (globalScope.CinemaActors && globalScope.CinemaActors.__version === '5.0.1') {
    return;
  }

  // ---------------------------------------------------------------------------
  // Deterministic Math & Color Utilities (Zero Math.random)
  // ---------------------------------------------------------------------------
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function lerp(a, b, k) {
    return a + (b - a) * k;
  }

  function easeOutCubic(x) {
    const t = clamp01(x);
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInOutCubic(x) {
    const t = clamp01(x);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
    return t * t * (3 - 2 * t);
  }

  function posMod(v, m) {
    return ((v % m) + m) % m;
  }

  function createRng(seed) {
    let s = (Math.floor(Number(seed) || 1337) >>> 0) || 1337;
    return function next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let z = Math.imul(s ^ (s >>> 15), 1 | s);
      z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
      return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Deterministic 4-octave analytic FBM turbulence in [-1, 1] (zero Math.random). */
  function fbm1D(x, seedOffset) {
    const p = Number(seedOffset) || 0;
    return (
      0.52 * Math.sin(x * 1.0 + p * 1.13) +
      0.26 * Math.sin(x * 2.13 + p * 2.41 + 1.3) +
      0.14 * Math.cos(x * 4.37 - p * 3.17 + 0.7) +
      0.08 * Math.sin(x * 8.61 + p * 5.09)
    );
  }

  /** Deterministic midpoint-displacement fractal path for volumetric lightning bolts. */
  function midpointDisplace2D(x0, y0, x1, y1, depth, disp, seed) {
    let pts = [
      [x0, y0],
      [x1, y1],
    ];
    let curDisp = disp;
    const rng = createRng(seed);
    for (let lvl = 0; lvl < depth; lvl++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0];
        const ay = pts[i][1];
        const bx = pts[i + 1][0];
        const by = pts[i + 1][1];
        let mx = (ax + bx) * 0.5;
        let my = (ay + by) * 0.5;
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy);
        if (len > 0.001) {
          const px = -dy / len;
          const py = dx / len;
          const j = (rng() - 0.5) * 2.0;
          mx += px * j * curDisp;
          my += py * j * curDisp * 0.35;
        }
        next.push([mx, my], [bx, by]);
      }
      pts = next;
      curDisp *= 0.54;
    }
    return pts;
  }

  function resolveDims(ctx, opts) {
    const w = Number(opts && opts.width) || (ctx && ctx.canvas && ctx.canvas.width) || 1920;
    const h = Number(opts && opts.height) || (ctx && ctx.canvas && ctx.canvas.height) || 1080;
    return { w, h };
  }

  function resolveCoord(val, dim, fallbackFrac) {
    if (val === undefined || val === null || val === '') {
      return dim * fallbackFrac;
    }
    const n = Number(val);
    if (!Number.isFinite(n)) return dim * fallbackFrac;
    if (n >= 0 && n <= 1) return n * dim;
    if (n > 1 && n <= 100 && fallbackFrac >= 0 && String(val).endsWith('%')) {
      return (n / 100) * dim;
    }
    return n;
  }

  function resolveDirection(dir) {
    if (dir === -1 || dir === 'left' || dir === 'rtl' || dir === 'west') return -1;
    return 1;
  }

  function parseColorRgb(colorStr, fallbackRgb) {
    const fb = fallbackRgb || [20, 17, 15];
    if (typeof colorStr !== 'string') return fb;
    const s = colorStr.trim();
    if (s.startsWith('#')) {
      let hex = s.slice(1);
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      if (hex.length >= 6) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          return [r, g, b];
        }
      }
    }
    const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (m) {
      return [
        clamp(Math.round(Number(m[1])), 0, 255),
        clamp(Math.round(Number(m[2])), 0, 255),
        clamp(Math.round(Number(m[3])), 0, 255),
      ];
    }
    return fb;
  }

  function rgbaStr(rgb, a) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp01(a).toFixed(3)})`;
  }

  /**
   * Automatic Light/Dark Contrast Mode for universal cinematic palettes:
   * - `theme: 'light'` (golden_dawn, daylight_steppe, ivory_parchment):
   *   razor-sharp dark obsidian-bronze silhouette (#221810) + warm sunlit rim (#F8D89C)
   * - `theme: 'dark'` (twilight_silver):
   *   luminous warm gold-ivory silhouette (#F2DFB4) + bright starlight rim (#FFF7DC)
   */
  function resolveActorTheme(opts) {
    const raw = String((opts && (opts.theme || opts.contrastMode || opts.paletteMode)) || '')
      .trim()
      .toLowerCase();
    if (raw === 'dark' || raw === 'night' || raw === 'twilight_silver') return 'dark';
    if (
      raw === 'light' ||
      raw === 'day' ||
      raw === 'golden_dawn' ||
      raw === 'daylight_steppe' ||
      raw === 'ivory_parchment'
    ) {
      return 'light';
    }
    return '';
  }

  function resolveSilhouetteStyle(opts, fallbackRgb, fallbackRim) {
    const theme = resolveActorTheme(opts);
    if (theme === 'dark') {
      return {
        theme: 'dark',
        baseRgb: opts && opts.color ? parseColorRgb(opts.color, [242, 223, 180]) : [242, 223, 180],
        hazeRgb: [168, 192, 222],
        rimColor: (opts && opts.rimColor) || 'rgba(255, 247, 220, 0.86)',
        bellyRgb: opts && opts.bellyColor ? parseColorRgb(opts.bellyColor, [252, 242, 212]) : [252, 242, 212],
        dustColor: (opts && opts.dustColor) || 'rgba(218, 232, 248, 0.30)',
        antlerRgb: [248, 234, 198],
        defaultOpacity: 0.94,
      };
    }
    if (theme === 'light') {
      return {
        theme: 'light',
        baseRgb: opts && opts.color ? parseColorRgb(opts.color, [34, 24, 16]) : [34, 24, 16],
        hazeRgb: [94, 74, 54],
        rimColor: (opts && opts.rimColor) || 'rgba(248, 216, 156, 0.82)',
        bellyRgb: opts && opts.bellyColor ? parseColorRgb(opts.bellyColor, [62, 44, 28]) : [62, 44, 28],
        dustColor: (opts && opts.dustColor) || 'rgba(196, 162, 114, 0.34)',
        antlerRgb: [36, 25, 16],
        defaultOpacity: 0.96,
      };
    }
    return {
      theme: 'auto',
      baseRgb: parseColorRgb(opts && opts.color, fallbackRgb || [34, 24, 16]),
      hazeRgb: [64, 54, 48],
      rimColor: (opts && opts.rimColor) || fallbackRim || 'rgba(248, 216, 156, 0.62)',
      bellyRgb: parseColorRgb(opts && opts.bellyColor, [84, 58, 34]),
      dustColor: (opts && opts.dustColor) || 'rgba(218, 182, 126, 0.32)',
      antlerRgb: [46, 32, 18],
      defaultOpacity: 0.92,
    };
  }

  // ---------------------------------------------------------------------------
  // 1. drawBirdFlock(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawBirdFlock(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const count = clamp(Math.round(Number(opts.count ?? 7)), 1, 36);
    const baseY = resolveCoord(opts.y, h, 0.24);
    const dir = resolveDirection(opts.direction);
    const baseScale = clamp(Number(opts.scale ?? 0.76), 0.25, 1.5);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.1, 4.0);
    const soaring = Boolean(opts.soaring);
    const seed = Number(opts.seed ?? 101);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.65)');
    const baseRgb = sil.baseRgb;
    const rimColor = sil.rimColor;
    const opacity = clamp01(Number(opts.opacity ?? sil.defaultOpacity));
    const spreadY = Number(opts.spreadY ?? h * 0.16);

    const rng = createRng(seed);
    const birds = [];
    for (let i = 0; i < count; i++) {
      const depth = 0.42 + rng() * 0.78; // 0.42 (distant) .. 1.20 (near)
      birds.push({
        depth,
        x0: rng() * (w + 460) - 230,
        yOff: (rng() - 0.5) * 2 * spreadY,
        phase: rng() * Math.PI * 2,
        flapFreq: (soaring ? 2.6 : 5.4) + rng() * (soaring ? 1.4 : 2.2),
        speedMul: (0.72 + depth * 0.46) * (0.85 + rng() * 0.3),
        soarOffset: rng() * 10.0,
        sizeMul: 0.75 + rng() * 0.45,
      });
    }
    birds.sort((a, b) => a.depth - b.depth);

    const spanX = w + 520;
    const time = Number(t) || 0;

    ctx.save();
    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      const vx = (soaring ? 88 : 135) * speed * b.speedMul * dir;
      const x = posMod(b.x0 + vx * time + 260, spanX) - 260;

      // v5.0.1 Natural 3-phase wingbeat & soaring glide physics:
      // Phase 1: Power downstroke (fast, extended airfoil)
      // Phase 2: Folded recovery upstroke (wrist tuck)
      // Phase 3: Thermal soaring glide plateau (dihedral V-hold)
      let flapAmp = 1.0;
      let thermalY = 0;
      let glideBlend = 0;
      if (soaring) {
        const cycle = Math.sin(time * 0.78 + b.soarOffset);
        flapAmp = cycle > 0.42 ? smoothstep(0.42, 0.84, cycle) * 0.88 : 0.12;
        glideBlend = clamp01(1.0 - flapAmp);
        thermalY = Math.sin(time * 0.52 + b.phase) * 28 * b.depth + fbm1D(time * 0.4 + b.phase, i) * 7 * b.depth;
      } else {
        const glidePulse = Math.sin(time * 1.12 + b.soarOffset);
        flapAmp = glidePulse > 0.52 ? 0.24 : 1.0;
        glideBlend = glidePulse > 0.52 ? 0.78 : 0.08;
        thermalY = Math.sin(time * 1.35 + b.phase) * 14 * b.depth + fbm1D(time * 0.65 + b.phase, i) * 4.5 * b.depth;
      }

      const wingPhase = time * b.flapFreq + b.phase;
      // Asymmetric 3-phase stroke: sharper downstroke (-0.28*sin(2p)), softer recovery, slight dihedral hold when gliding
      const rawBeat = Math.sin(wingPhase) - 0.26 * Math.sin(2 * wingPhase);
      const rawTip = Math.sin(wingPhase - 0.68) - 0.18 * Math.sin(2 * (wingPhase - 0.68));
      const flap1 = lerp(rawBeat * flapAmp, 0.22, glideBlend * 0.65);
      const flap2 = lerp(rawTip * flapAmp, 0.34, glideBlend * 0.72);
      const wristFold = clamp01(-Math.cos(wingPhase)) * (1 - glideBlend) * 0.26;
      const bodyBob = -flap1 * 5.6 * b.depth;
      const y = baseY + b.yOff + thermalY + bodyBob;
      const s = baseScale * b.depth * b.sizeMul;

      // Perspective atmospheric haze blending for distant flock layers
      const hazeFactor = clamp01(1 - (b.depth - 0.36) * 0.92);
      const birdAlpha = opacity * lerp(0.97, 0.42, hazeFactor);
      const bodyFill = rgbaStr(
        [
          Math.round(lerp(baseRgb[0], sil.hazeRgb[0], hazeFactor * 0.54)),
          Math.round(lerp(baseRgb[1], sil.hazeRgb[1], hazeFactor * 0.54)),
          Math.round(lerp(baseRgb[2], sil.hazeRgb[2], hazeFactor * 0.54)),
        ],
        birdAlpha
      );

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(dir * s, s);
      const bankPitch = (soaring ? Math.sin(time * 0.68 + b.phase) * 0.13 : 0) + flap1 * 0.055;
      ctx.rotate(bankPitch);

      // Far (back) wing — slightly shorter, darker & perspective-foreshortened
      const farMidX = -4 + wristFold * 5;
      const farMidY = -12 - flap1 * 18;
      const farTipX = -24 + wristFold * 9;
      const farTipY = -10 - flap2 * 30;
      ctx.fillStyle = rgbaStr(
        [Math.max(0, baseRgb[0] - 10), Math.max(0, baseRgb[1] - 10), Math.max(0, baseRgb[2] - 10)],
        birdAlpha * 0.80
      );
      ctx.beginPath();
      ctx.moveTo(4, -2);
      ctx.quadraticCurveTo(farMidX + 4, farMidY - 5, farTipX, farTipY);
      ctx.quadraticCurveTo(farMidX - 4, farMidY + 4, -8, 1);
      ctx.closePath();
      ctx.fill();

      // Sculpted bird body + head + fan tail
      ctx.fillStyle = bodyFill;
      ctx.beginPath();
      ctx.moveTo(22, -1);
      ctx.quadraticCurveTo(17, -5.5, 11, -4.5);
      ctx.quadraticCurveTo(0, -6.5, -14, -2);
      ctx.lineTo(-27, -5.5);
      ctx.lineTo(-29, 0.5);
      ctx.lineTo(-25, 5.5);
      ctx.lineTo(-12, 3.5);
      ctx.quadraticCurveTo(4, 6.2, 15, 2.2);
      ctx.lineTo(22, 0.5);
      ctx.closePath();
      ctx.fill();

      // Near (front) primary wing with sweeping Bezier airfoil + articulated wrist & slotted feathers
      const wMidX = -2 + wristFold * 6;
      const wMidY = -6 - flap1 * 23;
      const wTipX = (soaring ? -37 : -31) + wristFold * 11;
      const wTipY = -4 - flap2 * 37;
      ctx.fillStyle = bodyFill;
      ctx.beginPath();
      ctx.moveTo(9, -1);
      ctx.bezierCurveTo(6, wMidY - 7, wMidX - 6, wMidY - 8, wTipX, wTipY);
      if (soaring) {
        ctx.lineTo(wTipX + 4, wTipY + 4.5);
        ctx.lineTo(wTipX - 1.5, wTipY + 6.8);
        ctx.lineTo(wTipX + 5.5, wTipY + 9.6);
        ctx.lineTo(wTipX + 2.5, wTipY + 12.2);
      }
      ctx.bezierCurveTo(wMidX - 8, wMidY + 7.5, -6, 4.2, -10, 2);
      ctx.closePath();
      ctx.fill();

      // Warm golden sunlit rim along leading edge of head, wing & tail
      ctx.strokeStyle = rimColor;
      ctx.globalAlpha = birdAlpha * lerp(0.74, 0.28, hazeFactor);
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(19, -2.5);
      ctx.quadraticCurveTo(10, -5.5, 4, -3);
      ctx.bezierCurveTo(2, wMidY - 7, wMidX - 6, wMidY - 8, wTipX, wTipY);
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 2. drawWalkingCaravan(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawWalkingCaravan(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const count = clamp(Math.round(Number(opts.count ?? 6)), 1, 24);
    const baseY = resolveCoord(opts.y, h, 0.83);
    const dir = resolveDirection(opts.direction);
    const baseScale = clamp(Number(opts.scale ?? 1.0), 0.3, 3.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 3.5);
    const seed = Number(opts.seed ?? 202);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.68)');
    const baseRgb = sil.baseRgb;
    const rimColor = sil.rimColor;
    const dustColor = sil.dustColor;
    const opacity = clamp01(Number(opts.opacity ?? sil.defaultOpacity));
    const time = Number(t) || 0;

    const rng = createRng(seed);
    const walkers = [];
    for (let i = 0; i < count; i++) {
      const depth = 0.62 + rng() * 0.52; // perspective layering
      const spacing = (w * 0.72) / Math.max(1, count);
      walkers.push({
        depth,
        x0: w * 0.12 + i * spacing + (rng() - 0.5) * spacing * 0.55,
        yOff: (depth - 0.85) * 44,
        phase: rng() * Math.PI * 2,
        strideFreq: (2.9 + rng() * 0.7) * Math.sqrt(speed),
        hasStaff: rng() > 0.32,
        hasPack: rng() > 0.38,
        hasCloak: rng() > 0.2,
        hasTorch: i === 0 && Boolean(opts.withTorch),
        heightMul: 0.9 + rng() * 0.22,
      });
    }
    walkers.sort((a, b) => a.depth - b.depth);

    const spanX = w + 380;

    ctx.save();
    for (let i = 0; i < walkers.length; i++) {
      const p = walkers[i];
      const walkSpeed = 42 * speed * p.depth;
      const x = posMod(p.x0 + dir * walkSpeed * time + 190, spanX) - 190;
      const groundY = baseY + p.yOff;
      const s = baseScale * p.depth * p.heightMul;

      const cycle = time * p.strideFreq + p.phase;
      const stride = Math.sin(cycle);
      const bob = Math.abs(Math.cos(cycle)) * 3.8;
      const haze = clamp01(1 - (p.depth - 0.58) * 1.6);
      const alpha = opacity * lerp(0.98, 0.58, haze);
      const figColor = rgbaStr(
        [
          Math.round(lerp(baseRgb[0], sil.hazeRgb[0], haze * 0.42)),
          Math.round(lerp(baseRgb[1], sil.hazeRgb[1], haze * 0.42)),
          Math.round(lerp(baseRgb[2], sil.hazeRgb[2], haze * 0.42)),
        ],
        alpha
      );
      const backLimbColor = rgbaStr(
        [Math.max(0, baseRgb[0] - 6), Math.max(0, baseRgb[1] - 6), Math.max(0, baseRgb[2] - 6)],
        alpha * 0.78
      );

      ctx.save();
      ctx.translate(x, groundY);
      ctx.scale(dir * s, s);

      // 1. v5.0.1 Soft dual-layer ground contact shadow (penumbra + ambient occlusion core)
      const penGrad = ctx.createRadialGradient(0, 2, 2, 0, 2, 36);
      penGrad.addColorStop(0, `rgba(0, 0, 0, ${(0.36 * alpha).toFixed(3)})`);
      penGrad.addColorStop(0.55, `rgba(0, 0, 0, ${(0.18 * alpha).toFixed(3)})`);
      penGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.save();
      ctx.scale(1, 0.22);
      ctx.fillStyle = penGrad;
      ctx.beginPath();
      ctx.arc(0, 9, 36, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Multi-puff swirling footstep dust rising behind feet
      for (let dp = 0; dp < 2; dp++) {
        const dustLife = posMod(cycle / Math.PI + dp * 0.5, 1);
        if (dustLife < 0.85) {
          const dA = Math.sin((dustLife / 0.85) * Math.PI) * 0.34 * alpha;
          const dx = -12 - dustLife * (32 + dp * 12);
          const dy = -3 - dustLife * (15 + dp * 7) - Math.sin(dustLife * 5 + i) * 3;
          const dr = 6 + dustLife * (16 + dp * 5);
          const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, dr);
          dg.addColorStop(0, dustColor);
          dg.addColorStop(0.58, dustColor);
          dg.addColorStop(1, 'rgba(214, 178, 128, 0)');
          ctx.save();
          ctx.globalAlpha = dA * 1.95;
          ctx.fillStyle = dg;
          ctx.beginPath();
          ctx.ellipse(dx, dy, dr * 1.25, dr * 0.72, -0.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // Anatomical articulated walker dimensions (~108px tall at scale 1)
      const hipX = 0;
      const hipY = -46 - bob;
      const shoulderX = 3;
      const shoulderY = -82 - bob;

      // Helper for 2-segment articulated leg
      function drawLeg(phaseShift, strokeCol, limbWidth) {
        const ang = Math.sin(cycle + phaseShift);
        const kneeBend = Math.max(0, Math.cos(cycle + phaseShift)) * 0.65 + 0.12;
        const thighLen = 24;
        const shinLen = 24;
        const thighAngle = ang * 0.46;
        const kneeX = hipX + Math.sin(thighAngle) * thighLen;
        const kneeY = hipY + Math.cos(thighAngle) * thighLen;
        const shinAngle = thighAngle - kneeBend;
        const footX = kneeX + Math.sin(shinAngle) * shinLen;
        const footY = Math.min(1, kneeY + Math.cos(shinAngle) * shinLen);

        ctx.strokeStyle = strokeCol;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = limbWidth;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(footX, footY);
        ctx.lineTo(footX + 7, footY);
        ctx.stroke();
      }

      // Back leg
      drawLeg(Math.PI, backLimbColor, 7.2);

      // Back arm
      const backArmAng = Math.sin(cycle) * 0.42;
      ctx.strokeStyle = backLimbColor;
      ctx.lineCap = 'round';
      ctx.lineWidth = 5.4;
      ctx.beginPath();
      ctx.moveTo(shoulderX - 2, shoulderY + 3);
      ctx.lineTo(shoulderX + Math.sin(backArmAng) * 16, shoulderY + 17);
      ctx.lineTo(shoulderX + Math.sin(backArmAng) * 24 + 5, shoulderY + 30);
      ctx.stroke();

      // Backpack / explorer bundle on back
      if (p.hasPack) {
        ctx.fillStyle = figColor;
        ctx.beginPath();
        ctx.moveTo(-4, shoulderY + 2);
        ctx.quadraticCurveTo(-21, shoulderY + 4, -20, shoulderY + 24);
        ctx.quadraticCurveTo(-18, hipY + 2, -4, hipY - 2);
        ctx.closePath();
        ctx.fill();
      }

      // Front leg
      drawLeg(0, figColor, 7.8);

      // Torso + flowing traveler cloak/robe
      const windWave = Math.sin(time * 3.6 + p.phase) * 6.5;
      ctx.fillStyle = figColor;
      ctx.beginPath();
      ctx.moveTo(shoulderX + 7, shoulderY + 1);
      ctx.quadraticCurveTo(10, hipY - 8, 9, hipY + 14);
      if (p.hasCloak) {
        ctx.quadraticCurveTo(-4, hipY + 26, -24 - Math.abs(windWave) * 0.6, hipY + 22 + windWave * 0.5);
        ctx.quadraticCurveTo(-15, shoulderY + 24, shoulderX - 9, shoulderY + 3);
      } else {
        ctx.lineTo(-9, hipY + 10);
        ctx.lineTo(shoulderX - 8, shoulderY + 3);
      }
      ctx.closePath();
      ctx.fill();

      // Hooded / headwrapped head silhouette
      ctx.beginPath();
      ctx.arc(shoulderX + 3, shoulderY - 11, 9.2, 0, Math.PI * 2);
      ctx.fill();
      // Subtle scarf/headwrap tail
      ctx.beginPath();
      ctx.moveTo(shoulderX - 4, shoulderY - 12);
      ctx.quadraticCurveTo(shoulderX - 14, shoulderY - 7, shoulderX - 18 - windWave * 0.4, shoulderY - 1);
      ctx.lineTo(shoulderX - 6, shoulderY - 4);
      ctx.closePath();
      ctx.fill();

      // Front arm + walking staff (or swinging arm)
      const frontArmAng = -stride * 0.42;
      const elbowX = shoulderX + 2 + Math.sin(frontArmAng) * 14;
      const elbowY = shoulderY + 16;
      const handX = p.hasStaff ? shoulderX + 14 + stride * 5 : elbowX + Math.sin(frontArmAng) * 12 + 4;
      const handY = p.hasStaff ? shoulderY + 20 - Math.abs(stride) * 2 : elbowY + 14;

      if (p.hasStaff) {
        // Wooden walking staff
        ctx.strokeStyle = rgbaStr([42, 30, 20], alpha * 0.92);
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(handX + 5, shoulderY - 22);
        ctx.lineTo(handX - 3 + stride * 4, 1);
        ctx.stroke();

        // Optional small warm flame on lead walker's staff
        if (p.hasTorch) {
          const fx = handX + 5;
          const fy = shoulderY - 25;
          const glow = ctx.createRadialGradient(fx, fy, 1, fx, fy, 36);
          glow.addColorStop(0, 'rgba(255, 226, 130, 0.85)');
          glow.addColorStop(0.4, 'rgba(255, 132, 38, 0.35)');
          glow.addColorStop(1, 'rgba(255, 90, 10, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(fx, fy, 36, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.strokeStyle = figColor;
      ctx.lineCap = 'round';
      ctx.lineWidth = 5.6;
      ctx.beginPath();
      ctx.moveTo(shoulderX + 2, shoulderY + 4);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(handX, handY);
      ctx.stroke();

      // Sunlit golden rim light along front edge of head, shoulder & cloak
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(shoulderX + 3, shoulderY - 11, 9.2, -Math.PI * 0.45, Math.PI * 0.28);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(shoulderX + 7, shoulderY + 1);
      ctx.quadraticCurveTo(10, hipY - 8, 9, hipY + 12);
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 3. drawSailingShip(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawSailingShip(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const style = String(opts.style || 'tall_ship').trim().toLowerCase();
    const waterY = resolveCoord(opts.y, h, 0.72);
    const dir = resolveDirection(opts.direction);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.3, 3.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.1, 4.0);
    const seed = Number(opts.seed ?? 303);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.68)');
    const hullRgb = sil.baseRgb;
    const sailRgb = parseColorRgb(opts.sailColor, sil.theme === 'dark' ? [246, 236, 210] : [250, 243, 228]);
    const waterRgb = parseColorRgb(opts.waterColor, sil.theme === 'light' ? [68, 108, 138] : [18, 42, 68]);
    const opacity = clamp01(Number(opts.opacity ?? 0.96));
    const time = Number(t) || 0;

    // Smooth horizontal progression across sea
    let shipX;
    if (opts.x !== undefined && opts.x !== null && opts.x !== '') {
      shipX = resolveCoord(opts.x, w, 0.48) + dir * speed * 38 * time;
    } else {
      const startX = dir === 1 ? w * 0.22 : w * 0.78;
      shipX = posMod(startX + dir * speed * 62 * time + 260, w + 520) - 260;
    }

    const bobY = Math.sin(time * 1.7 + seed * 0.1) * 7.5 * scale;
    const pitch = Math.cos(time * 1.7 + seed * 0.1) * 0.045;
    const billow = 0.85 + 0.15 * Math.sin(time * 2.3 + 0.7);

    function drawWaveBand(yBase, amp, freq, phaseSpeed, col, alphaBand) {
      ctx.save();
      ctx.fillStyle = rgbaStr(col, alphaBand * opacity);
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 40; x += 40) {
        const wy =
          yBase +
          Math.sin(x * freq + time * phaseSpeed * dir) * amp +
          Math.cos(x * freq * 1.9 - time * phaseSpeed * 0.65) * (amp * 0.42);
        ctx.lineTo(x, wy);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // v5.0.1 Multi-layer specular light-refracted wave crests + sunlit shimmer glints
      ctx.strokeStyle = `rgba(228, 242, 255, ${(alphaBand * 0.34 * opacity).toFixed(3)})`;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      for (let x = 0; x <= w + 40; x += 32) {
        const wy =
          yBase +
          Math.sin(x * freq + time * phaseSpeed * dir) * amp +
          Math.cos(x * freq * 1.9 - time * phaseSpeed * 0.65) * (amp * 0.42);
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.stroke();

      // Specular sun/moon refraction highlights dancing along wave faces
      ctx.globalCompositeOperation = 'screen';
      for (let sx = 24; sx < w; sx += 76) {
        const phase = sx * freq + time * phaseSpeed * dir;
        const slope = Math.cos(phase);
        const glint = Math.pow(Math.max(0, slope), 3.2);
        if (glint <= 0.08) continue;
        const wy =
          yBase +
          Math.sin(phase) * amp +
          Math.cos(sx * freq * 1.9 - time * phaseSpeed * 0.65) * (amp * 0.42) +
          3;
        const gLen = 22 + glint * 34;
        const sg = ctx.createLinearGradient(sx - gLen * 0.5, wy, sx + gLen * 0.5, wy);
        sg.addColorStop(0, 'rgba(255, 240, 200, 0)');
        sg.addColorStop(0.5, `rgba(255, 242, 206, ${(glint * alphaBand * 0.42 * opacity).toFixed(3)})`);
        sg.addColorStop(1, 'rgba(255, 240, 200, 0)');
        ctx.fillStyle = sg;
        ctx.fillRect(sx - gLen * 0.5, wy - 1.2, gLen, 2.4);
      }
      ctx.restore();
    }

    function drawShipBody(isReflection) {
      const hullCol = rgbaStr(hullRgb, isReflection ? 0.24 * opacity : 0.96 * opacity);
      const hullRim = isReflection ? 'rgba(246, 206, 134, 0.12)' : 'rgba(246, 206, 134, 0.55)';
      const sailCol = rgbaStr(sailRgb, isReflection ? 0.18 * opacity : 0.90 * opacity);

      if (style === 'ancient_galley') {
        // Mediterranean Trireme / Ancient Galley
        ctx.fillStyle = hullCol;
        ctx.beginPath();
        ctx.moveTo(-125, -18); // upturned stern
        ctx.quadraticCurveTo(-132, -52, -106, -58);
        ctx.quadraticCurveTo(-102, -40, -108, -14);
        ctx.lineTo(105, -12);
        // Bronze naval ram prow
        ctx.lineTo(138, -2);
        ctx.lineTo(114, 12);
        ctx.quadraticCurveTo(0, 22, -110, 12);
        ctx.closePath();
        ctx.fill();

        // Central mast & yardarm
        ctx.strokeStyle = hullCol;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(0, -10);
        ctx.lineTo(0, -146);
        ctx.moveTo(-66, -122);
        ctx.lineTo(66, -122);
        ctx.stroke();

        // Billowing broad square sail
        const bCurve = 26 * billow;
        ctx.fillStyle = sailCol;
        ctx.beginPath();
        ctx.moveTo(-60, -120);
        ctx.lineTo(60, -120);
        ctx.quadraticCurveTo(64 + bCurve, -76, 56, -34);
        ctx.quadraticCurveTo(0, -44, -56, -34);
        ctx.quadraticCurveTo(-48 + bCurve * 0.55, -76, -60, -120);
        ctx.closePath();
        ctx.fill();

        // Decorative terracotta band across ancient sail
        if (!isReflection) {
          ctx.strokeStyle = 'rgba(176, 72, 42, 0.45)';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.moveTo(-54, -76);
          ctx.quadraticCurveTo(10 + bCurve * 0.6, -82, 59, -76);
          ctx.stroke();
        }

        // Synchronized rowing oars dipping into sea
        if (!isReflection) {
          ctx.strokeStyle = rgbaStr([46, 36, 26], 0.85 * opacity);
          ctx.lineWidth = 2.6;
          for (let k = 0; k < 8; k++) {
            const ox = -68 + k * 20;
            const oarPhase = time * 3.8 + k * 0.22;
            const oarSweep = Math.sin(oarPhase) * 14;
            const oarDip = Math.cos(oarPhase) * 7;
            ctx.beginPath();
            ctx.moveTo(ox, 2);
            ctx.lineTo(ox - 12 + oarSweep, 26 + oarDip);
            ctx.stroke();
          }
        }
      } else if (style === 'modern_vessel') {
        // Historical Steamship / Modern Expedition Vessel
        ctx.fillStyle = hullCol;
        ctx.beginPath();
        ctx.moveTo(-148, -16);
        ctx.lineTo(132, -16);
        ctx.lineTo(154, -22);
        ctx.lineTo(136, 16);
        ctx.lineTo(-132, 16);
        ctx.closePath();
        ctx.fill();

        // Deckhouse & bridge superstructure
        ctx.fillStyle = rgbaStr([hullRgb[0] + 18, hullRgb[1] + 22, hullRgb[2] + 28], isReflection ? 0.2 : 0.94 * opacity);
        ctx.fillRect(-76, -46, 134, 30);
        ctx.fillRect(-44, -68, 72, 22);
        // Funnel smokestack
        ctx.fillStyle = hullCol;
        ctx.fillRect(-26, -104, 24, 38);
        if (!isReflection) {
          ctx.fillStyle = 'rgba(196, 78, 44, 0.85)';
          ctx.fillRect(-26, -95, 24, 9);
        }
        // Forward mast
        ctx.strokeStyle = hullCol;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(64, -16);
        ctx.lineTo(64, -110);
        ctx.moveTo(50, -86);
        ctx.lineTo(78, -86);
        ctx.stroke();

        // Glowing warm portholes
        if (!isReflection) {
          ctx.fillStyle = 'rgba(255, 214, 122, 0.88)';
          for (let k = 0; k < 7; k++) {
            ctx.beginPath();
            ctx.arc(-62 + k * 18, -31, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
          // Deterministic rising funnel smoke puffs
          for (let pIdx = 0; pIdx < 9; pIdx++) {
            const age = posMod(time * 0.72 + pIdx / 9, 1);
            const sx = -18 - age * 155;
            const sy = -110 - age * 52 - Math.sin(age * 5 + pIdx) * 8;
            const sr = 9 + age * 28;
            const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
            sg.addColorStop(0, `rgba(195, 206, 220, ${((1 - age) * 0.36 * opacity).toFixed(3)})`);
            sg.addColorStop(1, 'rgba(195, 206, 220, 0)');
            ctx.fillStyle = sg;
            ctx.beginPath();
            ctx.arc(sx, sy, sr, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        // Default: 'tall_ship' — Classic Multi-Masted Historic Sailing Vessel
        ctx.fillStyle = hullCol;
        ctx.beginPath();
        ctx.moveTo(-132, -32); // high stern castle
        ctx.lineTo(-90, -22);
        ctx.lineTo(106, -20);
        ctx.lineTo(132, -30); // bow
        ctx.lineTo(116, 15);
        ctx.quadraticCurveTo(0, 24, -116, 14);
        ctx.closePath();
        ctx.fill();

        // Bowsprit
        ctx.strokeStyle = hullCol;
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(112, -22);
        ctx.lineTo(174, -56);
        ctx.stroke();

        // Three masts + billowing layered sails
        const masts = [
          { x: -66, h: 146, w: 34 },
          { x: 0, h: 186, w: 46 },
          { x: 64, h: 156, w: 38 },
        ];
        for (let m = 0; m < masts.length; m++) {
          const ms = masts[m];
          ctx.strokeStyle = hullCol;
          ctx.lineWidth = 4.2;
          ctx.beginPath();
          ctx.moveTo(ms.x, -18);
          ctx.lineTo(ms.x, -ms.h);
          ctx.stroke();

          // Lower and upper square sails
          const tiers = [
            { yTop: -ms.h * 0.56, yBot: -28, sw: ms.w },
            { yTop: -ms.h * 0.88, yBot: -ms.h * 0.58, sw: ms.w * 0.78 },
          ];
          for (let tr = 0; tr < tiers.length; tr++) {
            const tier = tiers[tr];
            const bOut = tier.sw * 0.48 * billow;
            ctx.fillStyle = sailCol;
            ctx.beginPath();
            ctx.moveTo(ms.x - tier.sw * 0.7, tier.yTop);
            ctx.lineTo(ms.x + tier.sw * 0.85, tier.yTop);
            ctx.quadraticCurveTo(
              ms.x + tier.sw * 0.95 + bOut,
              (tier.yTop + tier.yBot) * 0.5,
              ms.x + tier.sw * 0.78,
              tier.yBot
            );
            ctx.lineTo(ms.x - tier.sw * 0.65, tier.yBot);
            ctx.quadraticCurveTo(
              ms.x - tier.sw * 0.3 + bOut * 0.5,
              (tier.yTop + tier.yBot) * 0.5,
              ms.x - tier.sw * 0.7,
              tier.yTop
            );
            ctx.closePath();
            ctx.fill();
          }

          // Fluttering pennant flag at masthead
          if (!isReflection) {
            const flagWave = Math.sin(time * 6.5 + m) * 5;
            ctx.fillStyle = 'rgba(217, 155, 38, 0.88)';
            ctx.beginPath();
            ctx.moveTo(ms.x, -ms.h);
            ctx.quadraticCurveTo(ms.x + 14, -ms.h + flagWave, ms.x + 28, -ms.h + 4 - flagWave * 0.5);
            ctx.lineTo(ms.x, -ms.h + 9);
            ctx.closePath();
            ctx.fill();
          }
        }

        // Jib triangular sail on bowsprit
        ctx.fillStyle = sailCol;
        ctx.beginPath();
        ctx.moveTo(64, -142);
        ctx.quadraticCurveTo(132 + 12 * billow, -92, 166, -54);
        ctx.lineTo(94, -36);
        ctx.closePath();
        ctx.fill();
      }

      // Warm rim highlight along hull gunwale
      ctx.strokeStyle = hullRim;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-110, -18);
      ctx.lineTo(116, -18);
      ctx.stroke();
    }

    ctx.save();
    // 1. Background ocean swell behind ship
    drawWaveBand(waterY - 12 * scale, 7 * scale, 0.0065, 1.15, waterRgb, 0.52);
    drawWaveBand(waterY + 2 * scale, 9 * scale, 0.0085, 1.55, [waterRgb[0] + 6, waterRgb[1] + 10, waterRgb[2] + 16], 0.64);

    // 2. Soft rippled water reflection beneath waterline
    ctx.save();
    ctx.translate(shipX + Math.sin(time * 2.2) * 3 * scale, waterY + 20 * scale - bobY * 0.45);
    ctx.scale(dir * scale, -scale * 0.48);
    ctx.rotate(-pitch * 0.6);
    ctx.globalAlpha = 0.72;
    drawShipBody(true);
    ctx.restore();

    // 3. v5.0.1 Multi-ribbon frothy wake + aerated bow spray foam
    ctx.save();
    for (let k = 0; k < 20; k++) {
      const frac = k / 20;
      const wx = shipX - dir * (82 * scale + frac * 285 * scale);
      const wy =
        waterY +
        11 * scale +
        Math.sin(time * 3.4 + k * 0.72) * (3.5 + frac * 5) * scale;
      const rw = (14 + frac * 42) * scale;
      const rh = (2.2 + frac * 4.0) * scale;
      const wakeGrad = ctx.createRadialGradient(wx, wy, 0, wx, wy, rw);
      wakeGrad.addColorStop(0, `rgba(242, 249, 255, ${((1 - frac) * 0.42 * opacity).toFixed(3)})`);
      wakeGrad.addColorStop(0.55, `rgba(216, 236, 252, ${((1 - frac) * 0.22 * opacity).toFixed(3)})`);
      wakeGrad.addColorStop(1, 'rgba(210, 232, 250, 0)');
      ctx.save();
      ctx.translate(wx, wy);
      ctx.scale(1, rh / rw);
      ctx.fillStyle = wakeGrad;
      ctx.beginPath();
      ctx.arc(0, 0, rw, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // Delicate bow wave spray foam
    for (let sp = 0; sp < 5; sp++) {
      const spAge = posMod(time * 1.45 + sp / 5, 1);
      const bx = shipX + dir * (112 * scale - spAge * 26 * scale);
      const by = waterY + 8 * scale - Math.sin(spAge * Math.PI) * 14 * scale;
      const br = (3.5 + spAge * 7.5) * scale;
      ctx.fillStyle = `rgba(242, 250, 255, ${(Math.sin(spAge * Math.PI) * 0.32 * opacity).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 4. Main ship silhouette
    ctx.save();
    ctx.translate(shipX, waterY + bobY);
    ctx.scale(dir * scale, scale);
    ctx.rotate(pitch);
    drawShipBody(false);
    ctx.restore();

    // 5. Foreground lapping wave layer overlapping bottom of hull
    drawWaveBand(waterY + 14 * scale, 10 * scale, 0.011, 2.05, [Math.max(4, waterRgb[0] - 4), Math.max(10, waterRgb[1] - 4), Math.max(16, waterRgb[2] - 2)], 0.78);
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 4. drawAircraftRoute(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawAircraftRoute(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const style = String(opts.style || 'propeller').trim().toLowerCase();
    const baseY = resolveCoord(opts.y, h, 0.32);
    const dir = resolveDirection(opts.direction);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.35, 3.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 3.5);
    const seed = Number(opts.seed ?? 404);
    const planeRgb = parseColorRgb(opts.color, [24, 30, 42]);
    const trailColor = opts.trailColor || 'rgba(246, 203, 110, 0.92)';
    const contrailColor = opts.contrailColor || 'rgba(235, 244, 255, 0.52)';
    const opacity = clamp01(Number(opts.opacity ?? 0.94));
    const curveAmp = Number(opts.curveAmp ?? h * 0.12);
    const duration = Math.max(1.5, Number(opts.duration ?? 6.5));
    const showClouds = opts.clouds !== false;
    const time = Number(t) || 0;

    // Flight progress cycles cleanly over duration / speed
    const progress = clamp01(posMod((time * speed) / duration, 1.08));
    const xStart = dir === 1 ? w * 0.06 : w * 0.94;
    const xEnd = dir === 1 ? w * 0.94 : w * 0.06;

    function pointAt(u) {
      const x = lerp(xStart, xEnd, u);
      const y =
        baseY -
        Math.sin(u * Math.PI) * curveAmp +
        Math.sin(u * Math.PI * 2) * (curveAmp * 0.22);
      return { x, y };
    }

    ctx.save();
    // 1. Optional atmospheric cloud puffs for altitude depth
    if (showClouds) {
      const rng = createRng(seed);
      for (let c = 0; c < 6; c++) {
        const cx0 = rng() * (w + 400) - 200;
        const cy = baseY + (rng() - 0.5) * h * 0.34;
        const cr = (70 + rng() * 95) * scale;
        const cx = posMod(cx0 - dir * time * (16 + rng() * 14) * speed + 200, w + 400) - 200;
        const cg = ctx.createRadialGradient(cx, cy, cr * 0.12, cx, cy, cr);
        cg.addColorStop(0, `rgba(235, 242, 252, ${(0.16 * opacity).toFixed(3)})`);
        cg.addColorStop(0.55, `rgba(210, 224, 240, ${(0.07 * opacity).toFixed(3)})`);
        cg.addColorStop(1, 'rgba(210, 224, 240, 0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.ellipse(cx, cy, cr * 1.65, cr * 0.62, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Dashed documentary route preview ahead + solid illuminated route behind
    const steps = 64;
    ctx.save();
    ctx.strokeStyle = 'rgba(246, 203, 110, 0.24)';
    ctx.lineWidth = 2.2 * scale;
    ctx.setLineDash([12 * scale, 10 * scale]);
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const pt = pointAt(i / steps);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Origin waypoint ring
    const p0 = pointAt(0);
    const pulse = 0.6 + 0.4 * Math.sin(time * 3.5);
    ctx.strokeStyle = trailColor;
    ctx.lineWidth = 2 * scale;
    ctx.beginPath();
    ctx.arc(p0.x, p0.y, (7 + pulse * 4) * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = trailColor;
    ctx.beginPath();
    ctx.arc(p0.x, p0.y, 4 * scale, 0, Math.PI * 2);
    ctx.fill();

    // 3. Soft expanding contrail + glowing traversed dashed route line
    const trailSteps = Math.max(2, Math.round(steps * progress));
    if (progress > 0.005) {
      // Expanding vapor contrail ribbon
      for (let i = 1; i <= trailSteps; i++) {
        const u0 = ((i - 1) / steps);
        const u1 = Math.min(progress, i / steps);
        if (u1 <= u0) continue;
        const a = pointAt(u0);
        const b = pointAt(u1);
        const age = clamp01((progress - u1) / 0.45);
        const cAlpha = (1 - age) * 0.55 * opacity;
        if (cAlpha > 0.01) {
          ctx.strokeStyle = contrailColor;
          ctx.globalAlpha = cAlpha;
          ctx.lineWidth = (3.5 + age * 14) * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = opacity;

      // Illuminated golden documentary route trace
      ctx.strokeStyle = trailColor;
      ctx.lineWidth = 3.0 * scale;
      ctx.setLineDash([14 * scale, 8 * scale]);
      ctx.beginPath();
      for (let i = 0; i <= trailSteps; i++) {
        const u = Math.min(progress, i / steps);
        const pt = pointAt(u);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Aircraft silhouette aligned precisely along route tangent
    const cur = pointAt(progress);
    const ahead = pointAt(Math.min(1, progress + 0.01));
    const behind = pointAt(Math.max(0, progress - 0.01));
    const angle = Math.atan2(ahead.y - behind.y, ahead.x - behind.x);

    ctx.save();
    ctx.translate(cur.x, cur.y);
    ctx.rotate(angle);
    ctx.scale(scale, scale);

    ctx.fillStyle = rgbaStr(planeRgb, opacity);
    if (style === 'jet') {
      // Swept-wing jet aircraft silhouette (top-3/4 profile)
      ctx.beginPath();
      ctx.moveTo(42, 0); // nose cone
      ctx.quadraticCurveTo(30, -5.5, 14, -5.2);
      ctx.lineTo(-10, -38); // left swept wing
      ctx.lineTo(-18, -36);
      ctx.lineTo(-4, -5);
      ctx.lineTo(-28, -4);
      ctx.lineTo(-38, -16); // tailplane
      ctx.lineTo(-43, -15);
      ctx.lineTo(-36, 0);
      ctx.lineTo(-43, 15);
      ctx.lineTo(-38, 16);
      ctx.lineTo(-28, 4);
      ctx.lineTo(-4, 5);
      ctx.lineTo(-18, 36); // right swept wing
      ctx.lineTo(-10, 38);
      ctx.lineTo(14, 5.2);
      ctx.quadraticCurveTo(30, 5.5, 42, 0);
      ctx.closePath();
      ctx.fill();

      // Rim highlight along fuselage & leading wings
      ctx.strokeStyle = 'rgba(255, 224, 152, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(41, -0.5);
      ctx.lineTo(14, -5);
      ctx.lineTo(-10, -37);
      ctx.stroke();
    } else {
      // Vintage propeller expedition aircraft (side/3-quarter silhouette)
      ctx.beginPath();
      ctx.moveTo(34, -1); // engine cowling
      ctx.quadraticCurveTo(22, -7.5, 8, -7);
      ctx.lineTo(3, -11); // cockpit canopy
      ctx.lineTo(-7, -10.5);
      ctx.lineTo(-11, -5.5);
      ctx.lineTo(-34, -4);
      ctx.lineTo(-40, -17); // tail fin
      ctx.lineTo(-45, -16);
      ctx.lineTo(-42, 2);
      ctx.lineTo(-36, 4);
      ctx.lineTo(-8, 6);
      ctx.quadraticCurveTo(18, 8, 34, 4);
      ctx.closePath();
      ctx.fill();

      // Main wing (angled perspective)
      ctx.beginPath();
      ctx.moveTo(12, -2);
      ctx.lineTo(-6, -28);
      ctx.lineTo(-13, -26);
      ctx.lineTo(-2, 2);
      ctx.lineTo(-11, 24);
      ctx.lineTo(-4, 26);
      ctx.lineTo(12, 3);
      ctx.closePath();
      ctx.fill();

      // Spinning propeller blur disc at nose
      const propR = 13 + Math.sin(time * 36) * 2.2;
      ctx.strokeStyle = 'rgba(240, 245, 255, 0.65)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(36, 1, 2.4, propR, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Golden fuselage rim highlight
      ctx.strokeStyle = 'rgba(255, 224, 152, 0.68)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(33, -2);
      ctx.quadraticCurveTo(18, -7.5, 6, -7);
      ctx.stroke();
    }

    ctx.restore();
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 5. drawRunningAnimals(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawRunningAnimals(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const species = String(opts.species || 'gazelle').trim().toLowerCase();
    const count = clamp(Math.round(Number(opts.count ?? 5)), 1, 20);
    const baseY = resolveCoord(opts.y, h, 0.79);
    const dir = resolveDirection(opts.direction);
    const baseScale = clamp(Number(opts.scale ?? 1.0), 0.3, 3.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 4.0);
    const seed = Number(opts.seed ?? 505);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.68)');
    const baseRgb = sil.baseRgb;
    const rimColor = sil.rimColor;
    const dustColor = sil.dustColor;
    const opacity = clamp01(Number(opts.opacity ?? sil.defaultOpacity));
    const time = Number(t) || 0;

    const rng = createRng(seed);
    const herd = [];
    for (let i = 0; i < count; i++) {
      const depth = 0.56 + rng() * 0.58;
      herd.push({
        depth,
        x0: w * 0.1 + (i / Math.max(1, count)) * (w * 0.72) + (rng() - 0.5) * 90,
        yOff: (depth - 0.85) * 55,
        phase: rng() * Math.PI * 2,
        strideFreq: (species === 'bull' ? 5.6 : species === 'horse' ? 6.6 : 7.6) * Math.sqrt(speed) * (0.9 + rng() * 0.2),
        speedMul: (0.78 + depth * 0.42) * (0.88 + rng() * 0.24),
        sizeMul: 0.85 + rng() * 0.28,
      });
    }
    herd.sort((a, b) => a.depth - b.depth);

    const spanX = w + 460;
    const baseRunSpeed = species === 'bull' ? 115 : species === 'horse' ? 165 : species === 'wolf' ? 155 : 175;

    ctx.save();
    for (let i = 0; i < herd.length; i++) {
      const a = herd[i];
      const x = posMod(a.x0 + dir * baseRunSpeed * speed * a.speedMul * time + 230, spanX) - 230;
      const groundY = baseY + a.yOff;
      const s = baseScale * a.depth * a.sizeMul;

      const cyc = time * a.strideFreq + a.phase;
      const boundAmp = species === 'gazelle' ? 14 : species === 'wolf' ? 9 : species === 'horse' ? 8 : 5;
      const lift = Math.max(0, Math.sin(cyc)) * boundAmp;
      const bodyPitch = Math.cos(cyc) * (species === 'gazelle' ? 0.12 : 0.075);

      const haze = clamp01(1 - (a.depth - 0.54) * 1.45);
      const alpha = opacity * lerp(0.98, 0.54, haze);
      const col = rgbaStr(
        [
          Math.round(lerp(baseRgb[0], 62, haze * 0.45)),
          Math.round(lerp(baseRgb[1], 48, haze * 0.45)),
          Math.round(lerp(baseRgb[2], 36, haze * 0.45)),
        ],
        alpha
      );
      const backCol = rgbaStr([Math.max(0, baseRgb[0] - 8), Math.max(0, baseRgb[1] - 8), Math.max(0, baseRgb[2] - 8)], alpha * 0.78);

      ctx.save();
      ctx.translate(x, groundY);
      ctx.scale(dir * s, s);

      // 1. v5.0.1 Soft dual-layer ground contact shadow (shrinks & softens realistically during leap)
      const shR = 38 - lift * 0.42;
      const shGrad = ctx.createRadialGradient(0, 2, 2, 0, 2, shR);
      shGrad.addColorStop(0, `rgba(0, 0, 0, ${(0.38 * alpha * (1 - lift / 42)).toFixed(3)})`);
      shGrad.addColorStop(0.6, `rgba(0, 0, 0, ${(0.16 * alpha * (1 - lift / 42)).toFixed(3)})`);
      shGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.save();
      ctx.scale(1, 0.2);
      ctx.fillStyle = shGrad;
      ctx.beginPath();
      ctx.arc(0, 10, shR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Multi-puff swirling dust plumes kicked up behind hooves
      for (let d = 0; d < 3; d++) {
        const dAge = posMod((cyc / (Math.PI * 2)) + d / 3, 1);
        const dx = -20 - dAge * (64 + d * 14);
        const dy = -3 - dAge * (24 + d * 6) - Math.sin(dAge * 5 + i + d) * 3.5;
        const dr = 7 + dAge * (22 + d * 4);
        const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, dr);
        dg.addColorStop(0, dustColor);
        dg.addColorStop(0.55, dustColor);
        dg.addColorStop(1, 'rgba(218, 186, 136, 0)');
        ctx.save();
        ctx.globalAlpha = Math.sin(dAge * Math.PI) * 0.72 * alpha;
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.ellipse(dx, dy, dr * 1.25, dr * 0.76, -0.18, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(0, -34 - lift);
      ctx.rotate(bodyPitch);

      function drawAnimalLeg(hipX, hipY, ph, isFront, strokeCol, lw) {
        const swing = Math.sin(cyc + ph) * (isFront ? 0.68 : 0.72);
        const lowerBend = isFront
          ? Math.max(0, -Math.cos(cyc + ph)) * 0.85
          : Math.max(0, Math.cos(cyc + ph)) * 0.72;
        const uLen = species === 'wolf' ? 14 : 18;
        const lLen = species === 'wolf' ? 15 : 19;
        const kx = hipX + Math.sin(swing) * uLen;
        const ky = hipY + Math.cos(swing) * uLen;
        const lAng = isFront ? swing - lowerBend : swing + lowerBend * 0.7;
        const fx = kx + Math.sin(lAng) * lLen;
        const fy = ky + Math.cos(lAng) * lLen;

        ctx.strokeStyle = strokeCol;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kx, ky);
        ctx.lineTo(fx, fy);
        ctx.stroke();
      }

      const legW = species === 'bull' ? 6.2 : species === 'horse' ? 5.2 : species === 'wolf' ? 4.4 : 3.4;

      // Back pair of legs
      drawAnimalLeg(-20, 4, Math.PI * 0.25, false, backCol, legW * 0.9);
      drawAnimalLeg(20, 3, Math.PI * 1.25, true, backCol, legW * 0.9);

      // Species-specific sculpted torso, neck, head, horns & tail
      ctx.fillStyle = col;
      if (species === 'bull') {
        // Massive Neolithic aurochs / bison silhouette
        ctx.beginPath();
        ctx.moveTo(-30, -4);
        ctx.quadraticCurveTo(-10, -14, 14, -22); // powerful shoulder hump
        ctx.quadraticCurveTo(32, -20, 39, -10);
        ctx.lineTo(44, -2); // muzzle
        ctx.lineTo(36, 8);
        ctx.quadraticCurveTo(22, 16, 4, 12);
        ctx.quadraticCurveTo(-18, 12, -28, 6);
        ctx.closePath();
        ctx.fill();
        // Curved horns
        ctx.strokeStyle = col;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(35, -14);
        ctx.quadraticCurveTo(44, -22, 39, -29);
        ctx.stroke();
        // Tail
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-29, -2);
        ctx.quadraticCurveTo(-39, 4 + Math.sin(cyc) * 4, -41, 14);
        ctx.stroke();
      } else if (species === 'horse') {
        // Galloping horse silhouette with arched neck & flowing tail
        ctx.beginPath();
        ctx.moveTo(-28, -4);
        ctx.quadraticCurveTo(0, -13, 22, -10);
        ctx.quadraticCurveTo(32, -26, 39, -33); // arched neck
        ctx.lineTo(50, -25); // muzzle
        ctx.lineTo(45, -19);
        ctx.quadraticCurveTo(36, -15, 28, 4);
        ctx.quadraticCurveTo(6, 12, -24, 7);
        ctx.closePath();
        ctx.fill();
        // Ears
        ctx.beginPath();
        ctx.moveTo(37, -33);
        ctx.lineTo(40, -40);
        ctx.lineTo(43, -32);
        ctx.closePath();
        ctx.fill();
        // Flowing animated tail
        const tw = Math.sin(cyc * 1.2) * 7;
        ctx.beginPath();
        ctx.moveTo(-27, -4);
        ctx.quadraticCurveTo(-44, -8 + tw * 0.5, -52, 5 + tw);
        ctx.quadraticCurveTo(-40, 6 + tw * 0.4, -27, 2);
        ctx.closePath();
        ctx.fill();
      } else if (species === 'wolf') {
        // Low loping wolf silhouette
        ctx.beginPath();
        ctx.moveTo(-26, -3);
        ctx.quadraticCurveTo(-2, -10, 22, -8);
        ctx.lineTo(35, -14); // head
        ctx.lineTo(45, -9); // snout
        ctx.lineTo(34, -3);
        ctx.quadraticCurveTo(18, 7, -22, 5);
        ctx.closePath();
        ctx.fill();
        // Pointed ears
        ctx.beginPath();
        ctx.moveTo(31, -12);
        ctx.lineTo(34, -21);
        ctx.lineTo(38, -12);
        ctx.closePath();
        ctx.fill();
        // Bushy wolf tail
        const tw = Math.sin(cyc) * 5;
        ctx.beginPath();
        ctx.moveTo(-25, -2);
        ctx.quadraticCurveTo(-40, -5 + tw, -48, 3 + tw);
        ctx.quadraticCurveTo(-36, 8 + tw * 0.5, -24, 3);
        ctx.closePath();
        ctx.fill();
      } else {
        // Default: 'gazelle' — Graceful leaping steppe gazelle
        ctx.beginPath();
        ctx.moveTo(-25, -3);
        ctx.quadraticCurveTo(-2, -11, 20, -8);
        ctx.quadraticCurveTo(27, -24, 33, -32); // slender neck
        ctx.lineTo(43, -29); // delicate head
        ctx.lineTo(38, -24);
        ctx.quadraticCurveTo(30, -16, 25, 3);
        ctx.quadraticCurveTo(4, 9, -22, 5);
        ctx.closePath();
        ctx.fill();
        // Curved lyre horns
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(33, -31);
        ctx.quadraticCurveTo(27, -44, 20, -47);
        ctx.moveTo(35, -31);
        ctx.quadraticCurveTo(30, -42, 24, -45);
        ctx.stroke();
        // Short flicking tail
        ctx.beginPath();
        ctx.moveTo(-25, -2);
        ctx.lineTo(-32, 3 + Math.sin(cyc) * 3);
        ctx.stroke();
      }

      // Front pair of legs
      drawAnimalLeg(-21, 5, 0, false, col, legW);
      drawAnimalLeg(19, 4, Math.PI, true, col, legW);

      // Golden rim light along back & neck
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-24, -5);
      ctx.quadraticCurveTo(0, -12, 20, -9);
      ctx.stroke();

      ctx.restore();
      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 6. drawTorchFireAndEmbers(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawTorchFireAndEmbers(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.35, 3.5);
    const wind = clamp(Number(opts.wind ?? 0.35), -2.0, 2.0);
    const intensity = clamp(Number(opts.intensity ?? 1.0), 0.25, 2.2);
    const emberCount = clamp(Math.round(Number(opts.emberCount ?? 44)), 8, 140);
    const seed = Number(opts.seed ?? 606);
    const style = String(opts.style || 'torch').trim().toLowerCase();
    const showHolder = opts.showTorch !== false && style !== 'campfire' && style !== 'embers_only';
    const time = Number(t) || 0;

    // Support either single (x, y) or multiple torches via `positions` or `count`
    let sources = [];
    if (Array.isArray(opts.positions) && opts.positions.length > 0) {
      sources = opts.positions.map((pos) => ({
        x: resolveCoord(pos.x, w, 0.16),
        y: resolveCoord(pos.y, h, 0.78),
        s: scale * Number(pos.scale ?? 1.0),
      }));
    } else {
      const count = clamp(Math.round(Number(opts.count ?? 1)), 1, 4);
      const x0 = resolveCoord(opts.x, w, 0.16);
      const y0 = resolveCoord(opts.y, h, 0.78);
      if (count === 1) {
        sources = [{ x: x0, y: y0, s: scale }];
      } else {
        for (let i = 0; i < count; i++) {
          const frac = count === 2 ? (i === 0 ? 0.14 : 0.86) : 0.14 + (i / (count - 1)) * 0.72;
          sources.push({ x: w * frac, y: y0, s: scale });
        }
      }
    }

    ctx.save();
    for (let sIdx = 0; sIdx < sources.length; sIdx++) {
      const src = sources[sIdx];
      const fx = src.x;
      const fy = src.y;
      const sc = src.s;

      // Multi-harmonic organic deterministic flicker
      const flick =
        1.0 +
        0.09 * Math.sin(time * 7.3 + sIdx * 2.1) +
        0.05 * Math.sin(time * 13.7 + sIdx * 4.3) +
        0.03 * Math.cos(time * 21.1 + sIdx);

      // 1. Warm atmospheric radial flicker glow (additive screen light)
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const glowR = 320 * sc * flick * Math.sqrt(intensity);
      const glow = ctx.createRadialGradient(fx, fy - 32 * sc, 6 * sc, fx, fy - 24 * sc, glowR);
      glow.addColorStop(0, `rgba(255, 206, 108, ${(0.42 * intensity).toFixed(3)})`);
      glow.addColorStop(0.28, `rgba(255, 122, 34, ${(0.24 * intensity).toFixed(3)})`);
      glow.addColorStop(0.62, `rgba(205, 58, 12, ${(0.09 * intensity).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(180, 40, 5, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(fx, fy - 24 * sc, glowR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2. Optional ancient torch brazier / handle silhouette
      if (showHolder) {
        ctx.save();
        ctx.translate(fx, fy);
        ctx.scale(sc, sc);
        ctx.fillStyle = '#19130F';
        ctx.beginPath();
        ctx.moveTo(-16, 0);
        ctx.lineTo(16, 0);
        ctx.lineTo(10, 22);
        ctx.lineTo(6, 145);
        ctx.lineTo(-6, 145);
        ctx.lineTo(-10, 22);
        ctx.closePath();
        ctx.fill();
        // Warm bronze rim reflection on brazier lip
        ctx.strokeStyle = `rgba(255, 174, 72, ${(0.65 * flick).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-16, 1);
        ctx.lineTo(16, 1);
        ctx.stroke();
        ctx.restore();
      } else if (style === 'campfire') {
        // Crossed charred campfire logs
        ctx.save();
        ctx.translate(fx, fy + 10 * sc);
        ctx.scale(sc, sc);
        ctx.fillStyle = '#18110C';
        ctx.beginPath();
        ctx.roundRect(-48, -6, 96, 13, 4);
        ctx.fill();
        ctx.rotate(-0.18);
        ctx.fillRect(-38, -10, 76, 11);
        ctx.restore();
      }

      // 3. v5.0.1 Curling backlit smoke plumes rising above the flame + FBM/sine turbulent flame layers
      if (style !== 'embers_only') {
        // 3a. Soft curling warm-backlit smoke rising smoothly above flame tip
        ctx.save();
        ctx.translate(fx, fy);
        ctx.scale(sc, sc);
        for (let sm = 0; sm < 7; sm++) {
          const sPeriod = 2.4 + (sm % 3) * 0.55;
          const sAge = posMod(time + sm * 0.41 + sIdx * 0.7, sPeriod) / sPeriod;
          const sx =
            wind * (38 + sAge * 95) +
            fbm1D(time * 1.4 + sm * 1.7 + sAge * 3.5, sIdx + sm) * (16 + sAge * 26);
          const sy = -68 - sAge * 165;
          const sr = 18 + sAge * 48;
          const sAlpha = Math.sin(sAge * Math.PI) * 0.14 * intensity;
          if (sAlpha <= 0.008) continue;
          const sg = ctx.createRadialGradient(sx, sy + sr * 0.12, sr * 0.08, sx, sy, sr);
          sg.addColorStop(0, `rgba(210, 174, 140, ${(sAlpha * 0.95).toFixed(3)})`);
          sg.addColorStop(0.48, `rgba(148, 136, 128, ${(sAlpha * 0.52).toFixed(3)})`);
          sg.addColorStop(1, 'rgba(95, 92, 92, 0)');
          ctx.fillStyle = sg;
          ctx.beginPath();
          ctx.ellipse(sx, sy, sr * 1.18, sr * 0.78, wind * 0.25, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // 3b. Multi-layered FBM-turbulent flame tongues (crimson outer -> amber-orange body -> incandescent white-gold core)
        ctx.save();
        ctx.translate(fx, fy);
        ctx.scale(sc, sc);
        ctx.globalCompositeOperation = 'lighter';

        const tongueCount = style === 'campfire' ? 6 : 4;
        for (let k = 0; k < tongueCount; k++) {
          const offsetX = (k - (tongueCount - 1) / 2) * (style === 'campfire' ? 16 : 6.2);
          const hMul = 1.0 - Math.abs(k - (tongueCount - 1) / 2) * 0.14;
          const turb1 = fbm1D(time * (4.4 + k * 0.85), sIdx * 11 + k * 3.1);
          const turb2 = fbm1D(time * (7.2 + k * 1.15) + 1.4, sIdx * 17 + k * 5.3);
          const sway1 = wind * 26 + turb1 * 16;
          const sway2 = wind * 44 + turb2 * 24;
          const flameH = (style === 'campfire' ? 118 : 102) * hMul * flick * (0.94 + 0.12 * turb1);
          const flameW = (style === 'campfire' ? 36 : 24) * hMul;

          // Layer A: Deep crimson outer turbulent flame envelope
          const og = ctx.createLinearGradient(offsetX, 4, offsetX + sway2, -flameH);
          og.addColorStop(0, 'rgba(220, 48, 10, 0.82)');
          og.addColorStop(0.45, 'rgba(255, 108, 18, 0.62)');
          og.addColorStop(0.82, 'rgba(255, 62, 10, 0.24)');
          og.addColorStop(1, 'rgba(220, 32, 6, 0)');
          ctx.fillStyle = og;
          ctx.beginPath();
          ctx.moveTo(offsetX - flameW, 2);
          ctx.bezierCurveTo(
            offsetX - flameW * 1.12,
            -flameH * 0.40,
            offsetX + sway1 - flameW * 0.44,
            -flameH * 0.74,
            offsetX + sway2,
            -flameH
          );
          ctx.bezierCurveTo(
            offsetX + sway1 + flameW * 0.50,
            -flameH * 0.70,
            offsetX + flameW * 1.10,
            -flameH * 0.36,
            offsetX + flameW,
            2
          );
          ctx.closePath();
          ctx.fill();

          // Layer B: Luminous amber-orange flame body
          const mg = ctx.createLinearGradient(offsetX, 2, offsetX + sway1 * 0.85, -flameH * 0.80);
          mg.addColorStop(0, 'rgba(255, 178, 52, 0.90)');
          mg.addColorStop(0.55, 'rgba(255, 132, 26, 0.72)');
          mg.addColorStop(1, 'rgba(255, 84, 14, 0)');
          ctx.fillStyle = mg;
          ctx.beginPath();
          ctx.moveTo(offsetX - flameW * 0.74, 1);
          ctx.bezierCurveTo(
            offsetX - flameW * 0.78,
            -flameH * 0.34,
            offsetX + sway1 * 0.75 - flameW * 0.28,
            -flameH * 0.58,
            offsetX + sway1 * 0.92,
            -flameH * 0.82
          );
          ctx.bezierCurveTo(
            offsetX + sway1 * 0.75 + flameW * 0.32,
            -flameH * 0.56,
            offsetX + flameW * 0.76,
            -flameH * 0.32,
            offsetX + flameW * 0.74,
            1
          );
          ctx.closePath();
          ctx.fill();

          // Layer C: Incandescent white-gold inner core
          const ig = ctx.createLinearGradient(offsetX, 0, offsetX + sway1 * 0.52, -flameH * 0.58);
          ig.addColorStop(0, 'rgba(255, 254, 236, 0.96)');
          ig.addColorStop(0.52, 'rgba(255, 224, 118, 0.82)');
          ig.addColorStop(1, 'rgba(255, 162, 36, 0)');
          ctx.fillStyle = ig;
          ctx.beginPath();
          ctx.moveTo(offsetX - flameW * 0.44, 0);
          ctx.bezierCurveTo(
            offsetX - flameW * 0.46,
            -flameH * 0.24,
            offsetX + sway1 * 0.48 - flameW * 0.16,
            -flameH * 0.42,
            offsetX + sway1 * 0.62,
            -flameH * 0.58
          );
          ctx.bezierCurveTo(
            offsetX + sway1 * 0.48 + flameW * 0.18,
            -flameH * 0.40,
            offsetX + flameW * 0.46,
            -flameH * 0.22,
            offsetX + flameW * 0.44,
            0
          );
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // 4. v5.0.1 3-Tier Depth-of-Field Bokeh Rising Ember Sparks (far crisp + mid glowing + near bokeh discs)
      const rng = createRng(seed + sIdx * 97);
      const perSourceEmbers = Math.max(8, Math.round(emberCount / sources.length));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let e = 0; e < perSourceEmbers; e++) {
        const depthTier = rng(); // <0.45 far crisp, <0.82 mid, >=0.82 near soft bokeh
        const isBokeh = depthTier >= 0.82;
        const lifePeriod = (isBokeh ? 1.4 : 1.6) + rng() * 2.4;
        const phase = rng() * lifePeriod;
        const age = posMod(time + phase, lifePeriod) / lifePeriod;
        const spreadX = (rng() - 0.5) * (style === 'embers_only' ? w * 0.95 : (isBokeh ? 130 : 88) * sc);
        const riseSpeed = ((isBokeh ? 220 : 160) + rng() * 260) * sc;
        const driftX = (wind * 140 + (rng() - 0.5) * 76) * sc;
        const curlAmp = (12 + rng() * 32) * sc;
        const curlFreq = 2.4 + rng() * 3.4;

        const ex =
          (style === 'embers_only' ? w * 0.5 : fx) +
          spreadX +
          driftX * age +
          Math.sin(age * curlFreq * Math.PI + e) * curlAmp +
          fbm1D(age * 4.0 + e, seed) * 14 * sc;
        const ey = fy - 12 * sc - riseSpeed * age;
        const er = isBokeh
          ? (6.5 + rng() * 6.0) * sc * (1 - age * 0.25)
          : (1.2 + rng() * 2.6) * sc * (1 - age * 0.52);
        const twinkle = 0.55 + 0.45 * Math.sin(time * (7 + rng() * 7) + e);
        const ea = Math.sin(age * Math.PI) * twinkle * (isBokeh ? 0.56 : 0.94) * intensity;
        if (ea <= 0.02) continue;

        const warmGold = rng() > 0.40;
        const outerR = isBokeh ? er * 1.45 : er * 3.2;
        const eg = ctx.createRadialGradient(ex, ey, 0, ex, ey, outerR);
        if (isBokeh) {
          eg.addColorStop(0, `rgba(255, 186, 76, ${clamp01(ea * 0.55).toFixed(3)})`);
          eg.addColorStop(0.66, `rgba(255, 134, 42, ${clamp01(ea * 0.72).toFixed(3)})`);
          eg.addColorStop(1, 'rgba(235, 68, 12, 0)');
        } else {
          eg.addColorStop(0, `rgba(${warmGold ? '255, 240, 166' : '255, 152, 54'}, ${clamp01(ea).toFixed(3)})`);
          eg.addColorStop(0.45, `rgba(255, 102, 24, ${clamp01(ea * 0.50).toFixed(3)})`);
          eg.addColorStop(1, 'rgba(255, 64, 10, 0)');
        }
        ctx.fillStyle = eg;
        ctx.beginPath();
        ctx.arc(ex, ey, outerR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 7. drawMonumentRise(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawMonumentRise(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const style = String(opts.style || 'pillars').trim().toLowerCase();
    const baseX = resolveCoord(opts.x, w, 0.5);
    const baseY = resolveCoord(opts.y, h, 0.88);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.35, 2.5);
    const startTime = Number(opts.startTime ?? 0.0);
    const duration = Math.max(0.8, Number(opts.duration ?? 3.6));
    const seed = Number(opts.seed ?? 707);
    const stoneRgb = parseColorRgb(opts.color, [27, 22, 18]);
    const rimColor = opts.rimColor || 'rgba(248, 206, 118, 0.78)';
    const dustRgb = parseColorRgb(opts.dustColor, [218, 184, 132]);
    const opacity = clamp01(Number(opts.opacity ?? 0.95));
    const time = Number(t) || 0;

    const rawProg = clamp01((time - startTime) / duration);
    const overallRise = easeOutCubic(rawProg);
    const isRising = rawProg > 0.01 && rawProg < 0.99;

    ctx.save();
    // Clip strictly above the ground baseline so monuments emerge from the earth
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, baseY + 6);
    ctx.clip();

    ctx.translate(baseX, baseY);
    ctx.scale(scale, scale);

    if (style === 'pyramid') {
      const specs = [
        { cx: -275, bw: 230, ph: 170, delay: 0.14 },
        { cx: 260, bw: 200, ph: 145, delay: 0.22 },
        { cx: 0, bw: 440, ph: 305, delay: 0.0 },
      ];
      for (let i = 0; i < specs.length; i++) {
        const sp = specs[i];
        const p = easeOutCubic(clamp01((rawProg - sp.delay) / (1 - sp.delay)));
        if (p <= 0.001) continue;
        const drop = (1 - p) * (sp.ph + 30);
        const topY = -sp.ph + drop;
        const botY = drop;

        // Sunlit left face
        ctx.fillStyle = rgbaStr([stoneRgb[0] + 24, stoneRgb[1] + 18, stoneRgb[2] + 10], opacity);
        ctx.beginPath();
        ctx.moveTo(sp.cx, topY);
        ctx.lineTo(sp.cx - sp.bw * 0.52, botY);
        ctx.lineTo(sp.cx + sp.bw * 0.08, botY);
        ctx.closePath();
        ctx.fill();

        // Shadowed right face
        ctx.fillStyle = rgbaStr(stoneRgb, opacity);
        ctx.beginPath();
        ctx.moveTo(sp.cx, topY);
        ctx.lineTo(sp.cx + sp.bw * 0.08, botY);
        ctx.lineTo(sp.cx + sp.bw * 0.52, botY);
        ctx.closePath();
        ctx.fill();

        // Golden sunlit rim edge
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(sp.cx - sp.bw * 0.52, botY);
        ctx.lineTo(sp.cx, topY);
        ctx.lineTo(sp.cx + sp.bw * 0.08, botY);
        ctx.stroke();
      }
    } else if (style === 'ziggurat') {
      const tiers = [
        { tw: 520, th: 86, yBot: 0, delay: 0.0 },
        { tw: 380, th: 78, yBot: -84, delay: 0.16 },
        { tw: 250, th: 70, yBot: -160, delay: 0.32 },
        { tw: 132, th: 64, yBot: -228, delay: 0.48 },
      ];
      for (let i = 0; i < tiers.length; i++) {
        const tr = tiers[i];
        const p = easeOutCubic(clamp01((rawProg - tr.delay) / (1 - tr.delay)));
        if (p <= 0.001) continue;
        const drop = (1 - p) * 140;
        const topY = tr.yBot - tr.th + drop;
        const botY = tr.yBot + drop;

        ctx.fillStyle = rgbaStr([stoneRgb[0] + i * 5, stoneRgb[1] + i * 4, stoneRgb[2] + i * 3], opacity);
        ctx.beginPath();
        ctx.moveTo(-tr.tw * 0.5, botY);
        ctx.lineTo(-tr.tw * 0.45, topY);
        ctx.lineTo(tr.tw * 0.45, topY);
        ctx.lineTo(tr.tw * 0.5, botY);
        ctx.closePath();
        ctx.fill();

        // Recessed Mesopotamian wall buttresses
        ctx.fillStyle = rgbaStr([Math.max(0, stoneRgb[0] - 10), Math.max(0, stoneRgb[1] - 8), Math.max(0, stoneRgb[2] - 6)], opacity * 0.72);
        const slots = Math.max(3, Math.floor(tr.tw / 52));
        for (let k = 0; k < slots; k++) {
          const sx = -tr.tw * 0.38 + (k / Math.max(1, slots - 1)) * (tr.tw * 0.76);
          ctx.fillRect(sx - 5, topY + 10, 10, tr.th - 16);
        }

        // Golden terrace rim highlight
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(-tr.tw * 0.45, topY);
        ctx.lineTo(tr.tw * 0.45, topY);
        ctx.stroke();
      }
      // Central grand stairway
      if (overallRise > 0.2) {
        const stP = easeOutCubic(clamp01((rawProg - 0.12) / 0.7));
        const stH = 225 * stP;
        ctx.fillStyle = rgbaStr([stoneRgb[0] + 18, stoneRgb[1] + 14, stoneRgb[2] + 9], opacity * 0.95);
        ctx.beginPath();
        ctx.moveTo(-42, 4);
        ctx.lineTo(-24, -stH);
        ctx.lineTo(24, -stH);
        ctx.lineTo(42, 4);
        ctx.closePath();
        ctx.fill();
      }
    } else if (style === 'city') {
      const rng = createRng(seed);
      const buildings = [];
      for (let i = 0; i < 15; i++) {
        const bx = -420 + i * 60 + (rng() - 0.5) * 16;
        const bw = 42 + rng() * 44;
        const bh = 85 + rng() * 195;
        const kind = i % 4 === 0 ? 'dome' : i % 5 === 2 ? 'spire' : 'block';
        buildings.push({ bx, bw, bh, kind, delay: rng() * 0.38 });
      }
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        const p = easeOutCubic(clamp01((rawProg - b.delay) / (1 - b.delay)));
        if (p <= 0.001) continue;
        const drop = (1 - p) * (b.bh + 35);
        const topY = -b.bh + drop;
        const botY = drop;
        ctx.fillStyle = rgbaStr([stoneRgb[0] + (i % 3) * 6, stoneRgb[1] + (i % 3) * 5, stoneRgb[2] + (i % 3) * 4], opacity);
        ctx.fillRect(b.bx - b.bw * 0.5, topY, b.bw, botY - topY);
        if (b.kind === 'dome') {
          ctx.beginPath();
          ctx.arc(b.bx, topY, b.bw * 0.44, Math.PI, 0);
          ctx.fill();
        } else if (b.kind === 'spire') {
          ctx.beginPath();
          ctx.moveTo(b.bx - b.bw * 0.28, topY);
          ctx.lineTo(b.bx, topY - 62);
          ctx.lineTo(b.bx + b.bw * 0.28, topY);
          ctx.closePath();
          ctx.fill();
        }
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(b.bx - b.bw * 0.5, botY);
        ctx.lineTo(b.bx - b.bw * 0.5, topY);
        ctx.lineTo(b.bx + b.bw * 0.5, topY);
        ctx.stroke();
      }
    } else {
      // Default: 'pillars' — Monumental Göbeklitepe-inspired T-Shaped Megaliths
      const pillars = [
        { x: -310, stemW: 36, capW: 86, h: 195, delay: 0.24 },
        { x: -165, stemW: 44, capW: 108, h: 255, delay: 0.12 },
        { x: 0, stemW: 56, capW: 136, h: 325, delay: 0.0 },
        { x: 165, stemW: 44, capW: 108, h: 245, delay: 0.16 },
        { x: 310, stemW: 36, capW: 86, h: 185, delay: 0.28 },
      ];
      for (let i = 0; i < pillars.length; i++) {
        const pl = pillars[i];
        const p = easeOutCubic(clamp01((rawProg - pl.delay) / (1 - pl.delay)));
        if (p <= 0.001) continue;
        const drop = (1 - p) * (pl.h + 40);
        const capH = pl.h * 0.24;
        const topY = -pl.h + drop;
        const neckY = topY + capH;
        const botY = drop;

        // T-Pillar carved monolith silhouette
        ctx.fillStyle = rgbaStr([stoneRgb[0] + (i === 2 ? 12 : 4), stoneRgb[1] + (i === 2 ? 10 : 3), stoneRgb[2] + (i === 2 ? 6 : 2)], opacity);
        ctx.beginPath();
        ctx.moveTo(pl.x - pl.capW * 0.5, topY + 6);
        ctx.quadraticCurveTo(pl.x - pl.capW * 0.5, topY, pl.x - pl.capW * 0.44, topY);
        ctx.lineTo(pl.x + pl.capW * 0.44, topY);
        ctx.quadraticCurveTo(pl.x + pl.capW * 0.5, topY, pl.x + pl.capW * 0.5, topY + 6);
        ctx.lineTo(pl.x + pl.capW * 0.47, neckY);
        ctx.lineTo(pl.x + pl.stemW * 0.5, neckY + 4);
        ctx.lineTo(pl.x + pl.stemW * 0.56, botY);
        ctx.lineTo(pl.x - pl.stemW * 0.56, botY);
        ctx.lineTo(pl.x - pl.stemW * 0.5, neckY + 4);
        ctx.lineTo(pl.x - pl.capW * 0.47, neckY);
        ctx.closePath();
        ctx.fill();

        // Subtle carved relief bands on shaft
        ctx.strokeStyle = 'rgba(248, 206, 118, 0.22)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(pl.x - pl.stemW * 0.34, neckY + 34);
        ctx.lineTo(pl.x + pl.stemW * 0.34, neckY + 34);
        ctx.moveTo(pl.x - pl.stemW * 0.34, neckY + 46);
        ctx.lineTo(pl.x + pl.stemW * 0.34, neckY + 46);
        ctx.stroke();

        // Golden rim light along top and sunlit left edge
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = i === 2 ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.moveTo(pl.x - pl.stemW * 0.56, botY);
        ctx.lineTo(pl.x - pl.stemW * 0.5, neckY + 4);
        ctx.lineTo(pl.x - pl.capW * 0.47, neckY);
        ctx.lineTo(pl.x - pl.capW * 0.5, topY + 6);
        ctx.lineTo(pl.x + pl.capW * 0.44, topY);
        ctx.stroke();
      }
    }
    ctx.restore(); // end baseline clip

    // Ground-level billowing dust clouds + golden rise glow
    const rng = createRng(seed + 19);
    const dustEnvelope = isRising ? Math.sin(rawProg * Math.PI) * 0.9 + 0.32 : 0.25;
    for (let d = 0; d < 18; d++) {
      const dx = baseX + (rng() - 0.5) * 860 * scale + Math.sin(time * 0.9 + d) * 28;
      const dy = baseY - (rng() * 38 + (isRising ? rawProg * 24 : 10)) * scale;
      const dr = (55 + rng() * 90) * scale;
      const da = (0.14 + rng() * 0.18) * dustEnvelope * opacity;
      const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, dr);
      dg.addColorStop(0, rgbaStr(dustRgb, da));
      dg.addColorStop(1, rgbaStr(dustRgb, 0));
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.ellipse(dx, dy, dr * 1.4, dr * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 8. drawAtmosphereLayer(ctx, t, opts)
  // ---------------------------------------------------------------------------
  function drawAtmosphereLayer(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const mode = String(opts.mode || opts.style || opts.atmosphere || 'god_rays').trim().toLowerCase();
    const intensity = clamp(Number(opts.intensity ?? opts.opacity ?? 0.85), 0.1, 2.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.1, 4.0);
    const seed = Number(opts.seed ?? 808);
    const time = Number(t) || 0;

    ctx.save();
    // v5.0.1 Volumetric Cinema Lightning (75% upper-cloud sheet flash + 25% fine midpoint-displaced fractal bolt)
    if (mode === 'lightning') {
      ctx.globalCompositeOperation = 'screen';
      const cycle = 3.0;
      const tMod = posMod(time * speed, cycle);
      const cycleIdx = Math.floor((time * speed) / cycle);
      const dt = tMod - 0.42;
      let env = 0;
      if (dt >= 0 && dt < 0.04) env = 0.66 * Math.sin(Math.PI * (dt / 0.04));
      else if (dt >= 0.04 && dt < 0.07) env = 0.06;
      else if (dt >= 0.07 && dt < 0.15) env = 0.25 + 0.75 * Math.sin(Math.PI * ((dt - 0.07) / 0.08));
      else if (dt >= 0.15 && dt < 0.43) env = 0.58 * Math.pow(1 - (dt - 0.15) / 0.28, 2.3);

      if (env > 0.02) {
        const variant = Math.abs(cycleIdx) % 3;
        const ax = w * (variant === 0 ? 0.68 : variant === 1 ? 0.3 : 0.52);
        // 75% upper-cloud radial sheet flash
        const glows = [
          { cx: ax, cy: h * 0.11, rx: w * 0.42, ry: h * 0.34, a: 0.64 * env * intensity },
          { cx: w * 0.5, cy: h * 0.15, rx: w * 0.58, ry: h * 0.38, a: 0.32 * env * intensity },
        ];
        for (let gi = 0; gi < glows.length; gi++) {
          const gl = glows[gi];
          ctx.save();
          ctx.translate(gl.cx, gl.cy);
          ctx.scale(1, gl.ry / gl.rx);
          const g = ctx.createRadialGradient(0, 0, gl.rx * 0.05, 0, 0, gl.rx);
          g.addColorStop(0, `rgba(232, 236, 255, ${clamp01(gl.a).toFixed(3)})`);
          g.addColorStop(0.45, `rgba(176, 198, 252, ${clamp01(gl.a * 0.44).toFixed(3)})`);
          g.addColorStop(1, 'rgba(120, 150, 225, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, gl.rx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        // 25% midpoint-displaced fractal bolt core + capillary twigs
        const endX = ax + (variant % 2 === 0 ? 1 : -1) * w * 0.05;
        const mainPts = midpointDisplace2D(ax, 0, endX, h * 0.44, 5, w * 0.036, seed + variant * 41);
        const drawBolt = (pts, coreW, haloW, gain) => {
          if (pts.length < 2) return;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = `rgba(164, 196, 255, ${clamp01(env * 0.30 * gain * intensity).toFixed(3)})`;
          ctx.lineWidth = haloW;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
          ctx.strokeStyle = `rgba(252, 250, 255, ${clamp01(env * 0.94 * gain * intensity).toFixed(3)})`;
          ctx.lineWidth = coreW;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
        };
        drawBolt(mainPts, 1.8, 12.0, 1.0);
        const n = mainPts.length - 1;
        const branches = [
          [Math.floor(n * 0.24), variant % 2 === 0 ? 1 : -1, 0.11, 0.14, 0.62],
          [Math.floor(n * 0.48), variant % 2 === 0 ? -1 : 1, 0.09, 0.12, 0.5],
          [Math.floor(n * 0.68), variant % 2 === 0 ? 1 : -1, 0.07, 0.09, 0.35],
        ];
        for (let b = 0; b < branches.length; b++) {
          const br = branches[b];
          const p0 = mainPts[clamp(br[0], 1, mainPts.length - 1)];
          const bPts = midpointDisplace2D(
            p0[0], p0[1],
            p0[0] + br[1] * w * br[2], p0[1] + h * br[3],
            3, w * 0.016, seed + 100 + variant * 31 + b * 17
          );
          drawBolt(bPts, 1.1, 6.0, br[4]);
        }
      }
      ctx.restore();
      return;
    }

    // v5.0.1 3-Layer Wind-Angled Fine Cinematic Rain + Bottom Mist
    if (mode === 'rain' || mode === 'storm') {
      const rng = createRng(seed + 19);
      ctx.globalCompositeOperation = 'screen';
      const mistG = ctx.createLinearGradient(0, h * 0.74, 0, h);
      mistG.addColorStop(0, 'rgba(136, 158, 190, 0)');
      mistG.addColorStop(1, `rgba(154, 178, 210, ${(0.14 * intensity).toFixed(3)})`);
      ctx.fillStyle = mistG;
      ctx.fillRect(0, h * 0.74, w, h * 0.26);

      const layerSpecs = [
        { count: 105, spd: 520, len: 26, lw: 0.9, a: 0.18 },
        { count: 68, spd: 860, len: 46, lw: 1.35, a: 0.32 },
        { count: 18, spd: 1240, len: 76, lw: 3.0, a: 0.18 },
      ];
      ctx.lineCap = 'round';
      for (let li = 0; li < layerSpecs.length; li++) {
        const ls = layerSpecs[li];
        const slant = 0.22 + li * 0.03;
        for (let i = 0; i < ls.count; i++) {
          const x0 = rng() * w;
          const y0 = rng() * (h + 140);
          const py = posMod(y0 + time * ls.spd * speed, h + 140) - 70;
          const px = posMod(x0 - time * ls.spd * slant * 0.45 * speed, w);
          const dropLen = ls.len * (0.75 + rng() * 0.5);
          const dx = -dropLen * slant;
          const dy = dropLen;
          const a = ls.a * (0.6 + rng() * 0.5) * intensity;
          const rg = ctx.createLinearGradient(px, py, px + dx, py + dy);
          rg.addColorStop(0, 'rgba(182, 208, 240, 0)');
          rg.addColorStop(0.76, `rgba(192, 218, 246, ${clamp01(a * 0.85).toFixed(3)})`);
          rg.addColorStop(1, `rgba(222, 238, 255, ${clamp01(a).toFixed(3)})`);
          ctx.strokeStyle = rg;
          ctx.lineWidth = ls.lw;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dx, py + dy);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    // v5.0.1 Rising Organic FBM Smoke / Incense Plumes
    if (mode === 'smoke' || mode === 'incense') {
      const rng = createRng(seed + 41);
      const smokeRgb = parseColorRgb(opts.color, [212, 194, 168]);
      const count = clamp(Math.round(Number(opts.count ?? 22)), 6, 48);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const bx = rng() * w;
        const yOff = rng();
        const period = 5.5 + rng() * 3.5;
        const prog = posMod(yOff + (time * speed) / period, 1);
        const phase = rng() * Math.PI * 2;
        const sway = 48 + rng() * 75;
        const cx = posMod(bx + Math.sin(prog * Math.PI * 2 + phase) * sway + prog * 70, w + 240) - 120;
        const cy = (1.06 - prog * 0.96) * h;
        const rx = (95 + rng() * 140) * (0.76 + prog * 0.58);
        const ry = rx * (0.54 + 0.14 * Math.sin(phase + prog * 3));
        const a = Math.pow(Math.sin(Math.PI * prog), 1.3) * (0.065 + rng() * 0.065) * intensity;
        if (a <= 0.005) continue;
        for (let lobe = -1; lobe <= 1; lobe++) {
          const lx = cx + lobe * rx * 0.34 + fbm1D(prog * 3 + i + lobe, seed) * 22;
          const ly = cy + Math.abs(lobe) * ry * 0.16;
          const lrx = rx * (lobe === 0 ? 1.0 : 0.72);
          const lry = ry * (lobe === 0 ? 1.0 : 0.76);
          ctx.save();
          ctx.translate(lx, ly);
          ctx.scale(1, lry / lrx);
          const g = ctx.createRadialGradient(0, -lrx * 0.1, lrx * 0.06, 0, 0, lrx);
          g.addColorStop(0, rgbaStr(smokeRgb, a));
          g.addColorStop(0.5, rgbaStr(smokeRgb, a * 0.42));
          g.addColorStop(1, rgbaStr(smokeRgb, 0));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, lrx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
      return;
    }

    // v5.0.1 Depth-of-Field Bokeh Embers
    if (mode === 'embers') {
      drawTorchFireAndEmbers(ctx, time * speed, {
        ...opts,
        style: 'embers_only',
        y: opts.y ?? 1.02,
        emberCount: opts.count ?? 68,
        intensity,
      });
      ctx.restore();
      return;
    }

    // v5.0.1 Drifting Mist & Wind Dust Ribbons
    if (mode === 'mist_wind') {
      const rng = createRng(seed + 63);
      const mistRgb = parseColorRgb(opts.color, [202, 194, 178]);
      const bands = clamp(Math.round(Number(opts.count ?? 16)), 6, 32);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < bands; i++) {
        const x0 = rng() * (w + 760);
        const y0 = h * (0.22 + rng() * 0.68);
        const rx = 260 + rng() * 420;
        const ry = 42 + rng() * 76;
        const spd = (34 + rng() * 44) * speed;
        const cx = posMod(x0 + spd * time, w + 760) - 380;
        const cy = y0 + Math.sin(time * 0.65 + i) * 18;
        const a = (0.05 + rng() * 0.075) * intensity;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        const g = ctx.createRadialGradient(0, 0, 8, 0, 0, rx);
        g.addColorStop(0, rgbaStr(mistRgb, a));
        g.addColorStop(0.55, rgbaStr(mistRgb, a * 0.42));
        g.addColorStop(1, rgbaStr(mistRgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      for (let i = 0; i < 48; i++) {
        const px = posMod(rng() * w + time * (75 + rng() * 95) * speed, w);
        const py = h * (0.1 + rng() * 0.82) + Math.sin(time * 1.4 + i) * 14;
        const pr = 1.2 + rng() * 2.2;
        ctx.fillStyle = rgbaStr([228, 212, 182], (0.20 + rng() * 0.30) * intensity);
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (mode === 'clouds') {
      const rng = createRng(seed);
      const count = clamp(Math.round(Number(opts.count ?? 9)), 3, 20);
      const dir = resolveDirection(opts.direction);
      const tintRgb = parseColorRgb(opts.color, [238, 232, 222]);
      for (let i = 0; i < count; i++) {
        const cx0 = rng() * (w + 640) - 320;
        const cy = h * (0.06 + rng() * 0.34);
        const rx = 180 + rng() * 240;
        const ry = 55 + rng() * 70;
        const spd = (14 + rng() * 24) * speed * dir;
        const cx = posMod(cx0 + spd * time + 320, w + 640) - 320;
        const a = (0.07 + rng() * 0.11) * intensity;

        // Multi-lobe volumetric cloud puff
        for (let lobe = -1; lobe <= 1; lobe++) {
          const lx = cx + lobe * rx * 0.42;
          const ly = cy + Math.abs(lobe) * ry * 0.22;
          const lrx = rx * (lobe === 0 ? 1.0 : 0.72);
          const lry = ry * (lobe === 0 ? 1.0 : 0.78);
          const g = ctx.createRadialGradient(lx, ly - lry * 0.15, lrx * 0.08, lx, ly, lrx);
          g.addColorStop(0, rgbaStr(tintRgb, a));
          g.addColorStop(0.55, rgbaStr(tintRgb, a * 0.42));
          g.addColorStop(1, rgbaStr(tintRgb, 0));
          ctx.save();
          ctx.translate(lx, ly);
          ctx.scale(1, lry / lrx);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, lrx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
      return;
    }

    if (mode === 'mist' || mode === 'fog') {
      const rng = createRng(seed + 31);
      const mistRgb = parseColorRgb(opts.color, [198, 218, 232]);
      const baseY = resolveCoord(opts.y, h, 0.74);
      const bands = clamp(Math.round(Number(opts.count ?? 14)), 4, 28);
      for (let i = 0; i < bands; i++) {
        const x0 = rng() * (w + 700);
        const y = baseY + (rng() - 0.5) * h * 0.42;
        const rx = 240 + rng() * 420;
        const ry = 42 + rng() * 82;
        const spd = (i % 2 === 0 ? 1 : -1) * (16 + rng() * 28) * speed;
        const cx = posMod(x0 + spd * time, w + 700) - 350;
        const cy = y + Math.sin(time * 0.5 + i) * 16;
        const a = (0.045 + rng() * 0.075) * intensity;
        const g = ctx.createRadialGradient(cx, cy, 8, cx, cy, rx);
        g.addColorStop(0, rgbaStr(mistRgb, a));
        g.addColorStop(0.55, rgbaStr(mistRgb, a * 0.4));
        g.addColorStop(1, rgbaStr(mistRgb, 0));
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    if (mode === 'water_shimmer') {
      const rng = createRng(seed + 53);
      const waterTop = resolveCoord(opts.y, h, 0.68);
      const shimmerRgb = parseColorRgb(opts.color, [255, 228, 166]);
      const count = clamp(Math.round(Number(opts.count ?? 72)), 16, 160);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const depth = rng(); // 0 near horizon, 1 foreground
        const y = lerp(waterTop, h * 0.98, depth * depth);
        const x0 = rng() * w;
        const x = posMod(x0 + Math.sin(time * (1.2 + depth) * speed + i) * (24 + depth * 36), w);
        const len = lerp(22, 130, depth) * (0.7 + 0.3 * Math.sin(time * 2.8 + i));
        const thick = lerp(1.2, 4.0, depth);
        const glisten = Math.max(0, Math.sin(time * (2.6 + rng() * 3.4) * speed + i * 1.7));
        const a = glisten * glisten * lerp(0.14, 0.36, depth) * intensity;
        if (a <= 0.01) continue;
        const g = ctx.createLinearGradient(x - len * 0.5, y, x + len * 0.5, y);
        g.addColorStop(0, rgbaStr(shimmerRgb, 0));
        g.addColorStop(0.5, rgbaStr(shimmerRgb, a));
        g.addColorStop(1, rgbaStr(shimmerRgb, 0));
        ctx.fillStyle = g;
        ctx.fillRect(x - len * 0.5, y - thick * 0.5, len, thick);
      }
      ctx.restore();
      return;
    }

    if (mode === 'starfall' || mode === 'stars') {
      const rng = createRng(seed + 77);
      const starCount = clamp(Math.round(Number(opts.count ?? 140)), 24, 280);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < starCount; i++) {
        const sx = posMod(rng() * w - time * 4 * speed, w);
        const sy = rng() * h * 0.68;
        const sr = 0.7 + rng() * 2.1;
        const tw = 0.4 + 0.6 * Math.sin(time * (1.2 + rng() * 2.6) * speed + rng() * 6.28);
        const warm = rng() > 0.62;
        ctx.fillStyle = `rgba(${warm ? '255, 236, 194' : '206, 228, 255'}, ${(tw * 0.82 * intensity).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }
      // Deterministic periodic shooting stars (2 staggered tracks)
      for (let m = 0; m < 2; m++) {
        const period = 3.2 + m * 1.9;
        const local = posMod(time * speed + m * 1.65, period);
        const streakDur = 0.75;
        if (local < streakDur) {
          const mp = local / streakDur;
          const sx = w * (0.78 - m * 0.22) - mp * 480;
          const sy = h * (0.10 + m * 0.08) + mp * 195;
          const fade = Math.sin(mp * Math.PI);
          const mg = ctx.createLinearGradient(sx, sy, sx + 150, sy - 60);
          mg.addColorStop(0, `rgba(255, 250, 230, ${(fade * 0.92 * intensity).toFixed(3)})`);
          mg.addColorStop(1, 'rgba(255, 250, 230, 0)');
          ctx.strokeStyle = mg;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + 150, sy - 60);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    // v5.2.4: 'god_rays' / 'dust_rays' — 3-Layer Cinema Sun Optics (ZERO hard sharp triangle cones):
    //  1) Soft upper golden-amber radial sun bloom
    //  2) Feather-edged volumetric sunbeams (rotated soft radial ellipses, Gaussian-like falloff)
    //  3) Slow-drifting golden bokeh dust motes concentrated inside the beam corridor
    const rayRgb = parseColorRgb(opts.color, [252, 212, 126]);
    const bloomRgb = [255, 224, 156];
    ctx.globalCompositeOperation = 'screen';

    // Layer 1: Upper sky radial golden-amber sun bloom
    const sunX = w * (0.20 + 0.02 * Math.sin(time * 0.25 * speed));
    const sunY = -h * 0.06;
    const bloomBreath = 0.84 + 0.16 * Math.sin(time * 0.55 * speed);
    const bloomR = Math.max(w, h) * 0.58;
    const sunBloom = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, bloomR);
    sunBloom.addColorStop(0, rgbaStr(bloomRgb, 0.28 * intensity * bloomBreath));
    sunBloom.addColorStop(0.32, rgbaStr(rayRgb, 0.16 * intensity * bloomBreath));
    sunBloom.addColorStop(0.70, rgbaStr(rayRgb, 0.05 * intensity * bloomBreath));
    sunBloom.addColorStop(1, rgbaStr(rayRgb, 0));
    ctx.fillStyle = sunBloom;
    ctx.fillRect(0, 0, w, h);

    // Layer 2: Feather-edged volumetric sunbeams radiating softly from upper sun origin
    const rayCount = clamp(Math.round(Number(opts.rayCount ?? 6)), 3, 9);
    for (let i = 0; i < rayCount; i++) {
      const frac = i / Math.max(1, rayCount - 1);
      const baseAngle = 0.42 + frac * 0.88; // radians from +X downward-right
      const swayAng = Math.sin(time * 0.38 * speed + i * 1.35) * 0.032;
      const angle = baseAngle + swayAng;
      const beamLen = h * (0.98 + (i % 3) * 0.16);
      const beamSpread = (115 + (i % 3) * 42) * (w / 1920);
      const pulse = 0.72 + 0.28 * Math.sin(time * 0.75 * speed + i * 1.9);
      const peakA = (0.095 + (i % 2) * 0.025) * intensity * pulse;

      ctx.save();
      ctx.translate(sunX + (frac - 0.3) * w * 0.14, sunY);
      ctx.rotate(angle);
      ctx.scale(1, beamSpread / Math.max(1, beamLen * 0.55));
      const rg = ctx.createRadialGradient(beamLen * 0.36, 0, 0, beamLen * 0.42, 0, beamLen * 0.62);
      rg.addColorStop(0, rgbaStr(bloomRgb, peakA * 1.25));
      rg.addColorStop(0.45, rgbaStr(rayRgb, peakA * 0.68));
      rg.addColorStop(0.78, rgbaStr(rayRgb, peakA * 0.18));
      rg.addColorStop(1, rgbaStr(rayRgb, 0));
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(beamLen * 0.42, 0, beamLen * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Layer 3: Slow-drifting golden bokeh dust motes inside the beam corridor
    const rng = createRng(seed + 109);
    const moteCount = clamp(Math.round(Number(opts.moteCount ?? 72)), 16, 140);
    for (let i = 0; i < moteCount; i++) {
      const x0 = rng() * w;
      const y0 = rng() * h * 0.92;
      const vx = (rng() - 0.35) * 20 * speed;
      const vy = -(6 + rng() * 18) * speed;
      const phase = rng() * Math.PI * 2;
      const amp = 12 + rng() * 24;
      const isBokeh = i % 4 === 0;
      const r = isBokeh ? 3.2 + rng() * 4.4 : 1.1 + rng() * 2.4;
      const x = posMod(x0 + vx * time + Math.sin(time * 0.62 + phase) * amp, w);
      const y = posMod(y0 + vy * time, h);
      const tw = 0.44 + 0.56 * Math.sin(time * 1.45 + phase);
      const a = (isBokeh ? 0.18 + rng() * 0.24 : 0.28 + rng() * 0.46) * tw * intensity;
      const mg = ctx.createRadialGradient(x, y, 0, x, y, r * 3.0);
      mg.addColorStop(0, rgbaStr(bloomRgb, a));
      mg.addColorStop(0.55, rgbaStr(rayRgb, a * 0.45));
      mg.addColorStop(1, rgbaStr(rayRgb, 0));
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(x, y, r * 3.0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 9. drawGuide(ctx, t, duration, opts) — Documentary Professor / Guide (v3.6)
  // ---------------------------------------------------------------------------
  // Elegant TED-Ed / Vox style miniature professor-archaeologist: navy tweed jacket,
  // warm ivory skin & gold contour, silver hair & beard, small round gold glasses and a
  // thin telescopic gold pointer. Walks between `waypoints` (target points), stands at a
  // safe side offset that never covers the target, turns to face it and extends the
  // pointer exactly toward the target (x, y) with a soft gold tip glow.
  // 100% deterministic in `t` (no Math.random, no rAF).
  const GUIDE_PALETTE = {
    jacket: '#1F2B48',
    jacketDeep: '#141B30',
    jacketLight: '#2E3E63',
    patch: '#5B4A36',
    trousers: '#2B2F3A',
    trousersBack: '#1C1F28',
    shoe: '#3B2718',
    skin: '#EFD9BC',
    skinShade: '#D6B892',
    hair: '#DEDAD1',
    hairShade: '#B8B2A6',
    shirt: '#F7F0DF',
    tie: '#8C2E29',
    gold: '#E6BE68',
    goldBright: '#FCE6A6',
    goldDeep: '#B3842E',
    contour: 'rgba(232, 192, 108, 0.92)',
    lens: 'rgba(214, 236, 255, 0.18)',
    eye: '#1A1B22',
  };

  function resolveGuidePoint(val, dim) {
    const n = Number(val);
    if (!Number.isFinite(n)) return dim * 0.5;
    if (n >= 0 && n <= 1) return n * dim;
    return n;
  }

  function vFromDown(angle, len) {
    return { x: Math.sin(angle) * len, y: Math.cos(angle) * len };
  }

  function lerpAngle(a, b, k) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * k;
  }

  function guideSize(h, opts) {
    const o = opts || {};
    return clamp(Number(o.size) || h * 0.17, 60, h * 0.5);
  }

  /**
   * Computes where the guide stands for a target (screen px): on the side facing the frame
   * center (target on the right -> guide on its left and vice versa), never over the target.
   * Returns { x, y (feet), facing, side, bbox }.
   */
  function guideLayout(target, rawOpts) {
    const opts = rawOpts || {};
    const w = Number(opts.width) || 1920;
    const h = Number(opts.height) || 1080;
    const size = guideSize(h, opts);
    const tx = resolveGuidePoint(target && target.x, w);
    const ty = resolveGuidePoint(target && target.y, h);
    let side = tx > w * 0.5 ? -1 : 1;
    const forced = (target && target.side) || opts.side;
    if (forced === 'left') side = -1;
    else if (forced === 'right') side = 1;
    const offsetX = Number(opts.offsetX) || size * 0.62 + 64;
    const halfW = size * 0.3;
    const minX = halfW + 24;
    const maxX = w - halfW - 24;
    let gx = tx + side * offsetX;
    if (gx < minX || gx > maxX) {
      const alt = tx - side * offsetX;
      if (alt >= minX && alt <= maxX) {
        side = -side;
        gx = alt;
      } else {
        gx = clamp(gx, minX, maxX);
      }
    }
    const gy = clamp(ty + size * 0.56, size * 1.05 + 16, h - 22);
    const facing = tx >= gx ? 1 : -1;
    const bw = halfW + size * 0.08;
    return {
      x: gx,
      y: gy,
      facing,
      side,
      size,
      bbox: { x: gx - bw, y: gy - size * 1.05, w: bw * 2, h: size * 1.09 },
    };
  }

  /** Pure deterministic choreography state for the guide at time t. */
  function computeGuideState(t, duration, rawOpts) {
    const opts = rawOpts || {};
    const w = Number(opts.width) || 1920;
    const h = Number(opts.height) || 1080;
    const dur = Math.max(0.5, Number(duration) || Number(opts.duration) || 6);
    const time = clamp(Number(t) || 0, 0, dur);
    const size = guideSize(h, opts);
    const rawWps = Array.isArray(opts.waypoints) ? opts.waypoints.filter((wp) => wp && typeof wp === 'object') : [];
    const n = rawWps.length;
    if (n === 0) return null;

    const layoutOpts = { width: w, height: h, size, offsetX: opts.offsetX };
    const wps = [];
    for (let i = 0; i < n; i++) {
      const wp = rawWps[i];
      const tx = resolveGuidePoint(wp.x, w);
      const ty = resolveGuidePoint(wp.y, h);
      let sf = Number(wp.startFrac);
      let ef = Number(wp.endFrac);
      if (!Number.isFinite(sf)) sf = 0.08 + (0.84 * i) / n;
      if (!Number.isFinite(ef)) ef = 0.08 + (0.84 * (i + 1)) / n;
      sf = clamp(sf, 0, 1);
      ef = clamp(Math.max(ef, sf + 0.02), 0, 1);
      const stand = guideLayout({ x: tx, y: ty, side: wp.side }, layoutOpts);
      wps.push({ tx, ty, s: sf * dur, e: ef * dur, stand });
    }

    // Entry: rises in from the bottom edge, approaching the first target from behind.
    const first = wps[0].stand;
    const entry = {
      x: clamp(first.x - first.facing * size * 0.9, size * 0.3, w - size * 0.3),
      y: h + size * 0.35,
    };

    const walkSpeed = Number(opts.walkSpeed) || size * 3.2;
    const LOWER = 0.25;
    const segs = [];
    let pos = entry;
    for (let i = 0; i < n; i++) {
      const P = wps[i].stand;
      const dist = Math.hypot(P.x - pos.x, P.y - pos.y);
      const slotDur = Math.max(0.4, wps[i].e - wps[i].s);
      const maxWd = Math.min(1.15, slotDur * 0.42);
      const wd = dist < 2 ? 0.001 : clamp(dist / walkSpeed, Math.min(0.4, maxWd), maxWd);
      let ws;
      if (i === 0) {
        ws = Math.max(0, wps[0].s - wd * 0.7);
      } else {
        const prev = segs[i - 1];
        const minWs = prev.we + Math.min(0.45, Math.max(0.25, (wps[i - 1].e - prev.we) * 0.45));
        ws = Math.max(minWs, wps[i].s - wd * 0.45);
      }
      const we = Math.min(Math.max(ws + 0.01, dur - 0.25), ws + wd);
      const pe = Math.min(dur, Math.max(we + 0.35, wps[i].e));
      segs.push({ i, from: pos, to: P, dist, ws, we, pe });
      pos = P;
    }

    let k = 0;
    for (let i = 0; i < segs.length; i++) {
      if (time >= segs[i].ws) k = i;
    }
    const sg = segs[k];
    const wp = wps[sg.i];
    const targetFacing = wp.tx >= sg.to.x ? 1 : -1;
    const dxWalk = sg.to.x - sg.from.x;
    const walkFacing = Math.abs(dxWalk) > size * 0.1 ? (dxWalk > 0 ? 1 : -1) : targetFacing;

    let x;
    let y;
    let walkAmt = 0;
    let travel = 0;
    let facing = walkFacing;
    let pointAmt = 0;

    if (time < sg.ws) {
      x = sg.from.x;
      y = sg.from.y;
    } else if (time < sg.we) {
      const u0 = (time - sg.ws) / Math.max(0.001, sg.we - sg.ws);
      const e = 0.5 - 0.5 * Math.cos(Math.PI * clamp01(u0));
      x = lerp(sg.from.x, sg.to.x, e);
      y = lerp(sg.from.y, sg.to.y, e);
      travel = sg.dist * e;
      walkAmt = clamp01(Math.sin(Math.PI * clamp01(u0)) * 1.7);
    } else {
      x = sg.to.x;
      y = sg.to.y;
      const turnK = easeInOutCubic((time - sg.we) / 0.22);
      facing = lerp(walkFacing, targetFacing, turnK);
      const nextWs = k + 1 < segs.length ? segs[k + 1].ws : Infinity;
      const raise = easeOutCubic((time - sg.we - 0.14) / 0.30);
      const lower = Number.isFinite(nextWs) ? easeInOutCubic((time - (nextWs - LOWER)) / LOWER) : 0;
      pointAmt = clamp01(raise * (1 - lower));
    }

    // Opacity: soft fade-in during the entry walk, graceful fade-out at the end.
    const fadeIn = smoothstep(segs[0].ws, segs[0].ws + 0.6, time);
    const lastPe = segs[segs.length - 1].pe;
    const fadeOutStart = Math.max(0, Math.min(dur - 0.45, Math.max(lastPe, dur - 0.9)));
    const fadeOut = 1 - smoothstep(fadeOutStart, fadeOutStart + 0.45, time);
    const alpha = clamp01(fadeIn * fadeOut * clamp01(Number(opts.opacity ?? 1)));
    y += (1 - fadeOut) * size * 0.05;

    return {
      x,
      y,
      size,
      facing,
      walkAmt,
      phase: (travel / (size * 0.7)) * Math.PI * 2,
      pointAmt,
      activeIndex: sg.i,
      target: { x: wp.tx, y: wp.ty },
      alpha,
      time,
    };
  }

  function drawGuideFigure(ctx, st, opts) {
    const P = GUIDE_PALETTE;
    const size = st.size;
    const u = size / 100;
    const f = st.facing;
    const fs = (f < 0 ? -1 : 1) * Math.max(0.12, Math.abs(f));
    const time = st.time;
    const walkAmt = st.walkAmt;
    const phase = st.phase;
    const point = st.pointAmt;
    const tipGap = Number(opts.tipGap ?? 26);

    // Target in feet-local units (facing +x)
    const fsAim = (f < 0 ? -1 : 1) * Math.max(0.3, Math.abs(f));
    const tLocal = { x: (st.target.x - st.x) / (u * fsAim), y: (st.target.y - st.y) / u };

    const swing = Math.abs(Math.sin(phase)) * 0.44 * walkAmt;
    const hipDrop = 45 * (1 - Math.cos(swing));
    const breathe = Math.sin(time * 2.1) * 0.35 * (1 - walkAmt);
    const hipY = -45 + hipDrop + breathe * 0.3;
    const lean = 0.05 * walkAmt + 0.025 * point;

    ctx.save();
    ctx.translate(st.x, st.y);
    ctx.scale(u * fs, u);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Soft warm backlight halo (separates the figure from dark photos)
    const halo = ctx.createRadialGradient(0, -52, 4, 0, -52, 64);
    halo.addColorStop(0, 'rgba(255, 234, 186, 0.13)');
    halo.addColorStop(1, 'rgba(255, 234, 186, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -52, 64, 0, Math.PI * 2);
    ctx.fill();

    // Ground contact shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.beginPath();
    ctx.ellipse(1, 0.8, 17 - hipDrop * 0.6, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();

    function drawLeg(shift, color) {
      const sw = Math.sin(phase + shift) * 0.44 * walkAmt;
      const bend = Math.max(0, Math.sin(phase + shift + Math.PI / 2)) * 0.55 * walkAmt;
      const thigh = 22.5;
      const shin = 22.5;
      const kx = Math.sin(sw) * thigh;
      const ky = hipY + Math.cos(sw) * thigh;
      const sa = sw - bend;
      const ax = kx + Math.sin(sa) * shin;
      const ay = Math.min(0, ky + Math.cos(sa) * shin);
      ctx.strokeStyle = color;
      ctx.lineWidth = 6.2;
      ctx.beginPath();
      ctx.moveTo(0, hipY);
      ctx.lineTo(kx, ky);
      ctx.lineTo(ax, ay);
      ctx.stroke();
      // Polished leather shoe with a thin gold highlight
      ctx.fillStyle = P.shoe;
      ctx.beginPath();
      ctx.moveTo(ax - 2.6, ay - 1.6);
      ctx.quadraticCurveTo(ax + 6.4, ay - 2.8, ax + 7.4, ay + 0.4);
      ctx.lineTo(ax + 7.0, ay + 1.1);
      ctx.lineTo(ax - 2.8, ay + 1.1);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(232, 192, 108, 0.55)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(ax - 1.4, ay - 1.7);
      ctx.quadraticCurveTo(ax + 4.6, ay - 2.6, ax + 6.6, ay - 0.6);
      ctx.stroke();
    }

    // Back (far) leg, then far arm, behind the torso
    drawLeg(Math.PI, P.trousersBack);

    ctx.save();
    ctx.translate(0, hipY);
    ctx.rotate(lean);

    // Far arm: swings while walking, rests elegantly behind the back while pointing
    {
      const sh = { x: -3.2, y: -31 };
      const swingA = Math.sin(phase) * 0.38 * walkAmt;
      const upperA = lerp(swingA - 0.04, -0.42, point);
      const foreA = lerp(upperA + 0.22, -1.65, point);
      const el = { x: sh.x + vFromDown(upperA, 14.5).x, y: sh.y + vFromDown(upperA, 14.5).y };
      const hd = { x: el.x + vFromDown(foreA, 12.5).x, y: el.y + vFromDown(foreA, 12.5).y };
      ctx.strokeStyle = P.jacketDeep;
      ctx.lineWidth = 5.4;
      ctx.beginPath();
      ctx.moveTo(sh.x, sh.y);
      ctx.lineTo(el.x, el.y);
      ctx.lineTo(hd.x, hd.y);
      ctx.stroke();
      ctx.fillStyle = P.skinShade;
      ctx.beginPath();
      ctx.arc(hd.x, hd.y, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Near leg (feet space)
    drawLeg(0, P.trousers);

    // Torso / upper body in hip space
    ctx.save();
    ctx.translate(0, hipY);
    ctx.rotate(lean);
    const sway = Math.sin(phase) * 0.9 * walkAmt;

    // Neck
    ctx.fillStyle = P.skinShade;
    ctx.fillRect(1.0, -38.5, 3.6, 6);

    // Tweed jacket
    ctx.beginPath();
    ctx.moveTo(-8.6, -34);
    ctx.quadraticCurveTo(-11.8, -14, -11.2 - sway * 0.5, 5.2);
    ctx.quadraticCurveTo(0, 7.8, 11.2 - sway, 4.2);
    ctx.quadraticCurveTo(12.4, -14, 9.0, -34);
    ctx.quadraticCurveTo(0.2, -37.6, -8.6, -34);
    ctx.closePath();
    const jg = ctx.createLinearGradient(-11, -34, 12, 6);
    jg.addColorStop(0, P.jacketLight);
    jg.addColorStop(0.55, P.jacket);
    jg.addColorStop(1, P.jacketDeep);
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = jg;
    ctx.fill();
    ctx.restore();

    // Subtle herringbone tweed texture (clipped)
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(214, 188, 132, 0.085)';
    ctx.lineWidth = 0.45;
    for (let yy = -38; yy < 10; yy += 2.6) {
      ctx.beginPath();
      for (let xx = -13; xx < 14; xx += 2.6) {
        const zig = ((Math.round((xx + 13) / 2.6) % 2) === 0) ? 0 : 1.1;
        if (xx === -13) ctx.moveTo(xx, yy + zig);
        else ctx.lineTo(xx, yy + zig);
      }
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = P.contour;
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Shirt V, tie, lapels, buttons, pocket square
    ctx.fillStyle = P.shirt;
    ctx.beginPath();
    ctx.moveTo(1.0, -34.6);
    ctx.lineTo(7.6, -34.2);
    ctx.lineTo(4.4, -21.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = P.tie;
    ctx.beginPath();
    ctx.moveTo(3.5, -33.4);
    ctx.lineTo(5.3, -33.4);
    ctx.lineTo(5.7, -25.0);
    ctx.lineTo(4.4, -22.6);
    ctx.lineTo(3.1, -25.0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = P.jacketDeep;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(0.6, -34.2);
    ctx.lineTo(4.2, -19.5);
    ctx.lineTo(8.2, -34.0);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 192, 108, 0.55)';
    ctx.lineWidth = 0.45;
    ctx.beginPath();
    ctx.moveTo(0.2, -33.8);
    ctx.lineTo(3.9, -18.8);
    ctx.stroke();
    ctx.fillStyle = P.gold;
    ctx.beginPath();
    ctx.arc(4.9, -14.5, 0.8, 0, Math.PI * 2);
    ctx.arc(5.1, -7.6, 0.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = P.goldBright;
    ctx.beginPath();
    ctx.moveTo(7.6, -24.6);
    ctx.lineTo(10.0, -24.9);
    ctx.lineTo(8.6, -22.6);
    ctx.closePath();
    ctx.fill();

    // Head (slightly turned/tilted toward the target while pointing)
    const headAim = Math.atan2(tLocal.y - (hipY - 44.5), Math.max(8, tLocal.x));
    const headTilt = clamp(headAim * 0.22, -0.2, 0.16) * point + Math.sin(phase * 2) * 0.015 * walkAmt;
    ctx.save();
    ctx.translate(2.8, -44.5 + breathe * 0.2);
    ctx.rotate(headTilt);

    ctx.fillStyle = P.skin;
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = P.contour;
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // Ear
    ctx.fillStyle = P.skinShade;
    ctx.beginPath();
    ctx.ellipse(-1.6, 0.8, 1.5, 2.3, 0, 0, Math.PI * 2);
    ctx.fill();

    // Swept-back silver hair
    ctx.fillStyle = P.hair;
    ctx.beginPath();
    ctx.moveTo(-7.7, 3.4);
    ctx.bezierCurveTo(-10.4, -6.2, -3.2, -11.6, 5.6, -7.0);
    ctx.quadraticCurveTo(1.2, -6.6, -1.2, -3.4);
    ctx.quadraticCurveTo(-3.6, 0.4, -4.0, 4.6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = P.hairShade;
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.moveTo(-6.4, -1.6);
    ctx.quadraticCurveTo(-3.6, -6.6, 2.6, -7.0);
    ctx.stroke();

    // Neat short beard & moustache
    ctx.fillStyle = P.hair;
    ctx.beginPath();
    ctx.moveTo(-3.6, 2.6);
    ctx.quadraticCurveTo(-2.0, 8.8, 4.4, 8.5);
    ctx.quadraticCurveTo(8.7, 6.8, 8.5, 3.0);
    ctx.quadraticCurveTo(5.6, 5.0, 2.6, 4.4);
    ctx.quadraticCurveTo(-0.4, 3.8, -3.6, 2.6);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(6.4, 2.9, 2.3, 0.85, -0.08, 0, Math.PI * 2);
    ctx.fill();

    // Nose
    ctx.fillStyle = P.skinShade;
    ctx.beginPath();
    ctx.moveTo(7.6, -1.8);
    ctx.quadraticCurveTo(10.3, 1.0, 7.9, 1.7);
    ctx.closePath();
    ctx.fill();

    // Eyes, brows and small round gold glasses
    ctx.fillStyle = P.eye;
    ctx.beginPath();
    ctx.arc(3.9, -1.1, 0.62, 0, Math.PI * 2);
    ctx.arc(8.1, -1.2, 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = P.hairShade;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(2.0, -4.3);
    ctx.lineTo(5.1, -4.6);
    ctx.moveTo(7.0, -4.5);
    ctx.lineTo(9.0, -4.1);
    ctx.stroke();
    ctx.fillStyle = P.lens;
    ctx.strokeStyle = P.gold;
    ctx.lineWidth = 0.62;
    ctx.beginPath();
    ctx.arc(3.7, -1.2, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(8.0, -1.3, 1.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(6.0, -1.5);
    ctx.lineTo(6.2, -1.5);
    ctx.moveTo(1.4, -1.0);
    ctx.lineTo(-1.0, -0.2);
    ctx.stroke();
    ctx.restore(); // head

    // Near arm + telescopic gold pointer
    const sh = { x: 4.4, y: -31 };
    const tHip = (() => {
      const dx = tLocal.x;
      const dy = tLocal.y - hipY;
      const c = Math.cos(-lean);
      const s = Math.sin(-lean);
      return { x: dx * c - dy * s, y: dx * s + dy * c };
    })();
    const swingN = -Math.sin(phase) * 0.38 * walkAmt;
    const restUpper = swingN + 0.12;
    const restFore = restUpper + 0.62;
    const aimRaw = Math.atan2(tHip.x - sh.x, tHip.y - sh.y);
    const aim = clamp(aimRaw, 0.5, 2.6);
    const upperA = lerp(restUpper, aim - 0.24, point);
    const foreA = lerp(restFore, aim - 0.04, point);
    const elbow = { x: sh.x + vFromDown(upperA, 14).x, y: sh.y + vFromDown(upperA, 14).y };
    const hand = { x: elbow.x + vFromDown(foreA, 12.5).x, y: elbow.y + vFromDown(foreA, 12.5).y };

    const restPointer = 0.92 + swingN * 0.5;
    const toTarget = Math.atan2(tHip.x - hand.x, tHip.y - hand.y);
    const pAng = lerpAngle(restPointer, toTarget, easeInOutCubic(point));
    const need = Math.hypot(tHip.x - hand.x, tHip.y - hand.y) - tipGap / u;
    const pLen = lerp(30, clamp(need, 22, 190), easeInOutCubic(point));
    const pv = vFromDown(pAng, 1);
    const tip = { x: hand.x + pv.x * pLen, y: hand.y + pv.y * pLen };

    // Pointer shaft
    const shaftStart = { x: hand.x + pv.x * 5.5, y: hand.y + pv.y * 5.5 };
    const pg = ctx.createLinearGradient(shaftStart.x, shaftStart.y, tip.x, tip.y);
    pg.addColorStop(0, P.goldDeep);
    pg.addColorStop(0.5, P.gold);
    pg.addColorStop(1, P.goldBright);
    ctx.strokeStyle = 'rgba(20, 14, 8, 0.45)';
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    ctx.moveTo(shaftStart.x, shaftStart.y + 0.4);
    ctx.lineTo(tip.x, tip.y + 0.4);
    ctx.stroke();
    ctx.strokeStyle = pg;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(shaftStart.x, shaftStart.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
    // Ebony handle + gold ferrule
    ctx.strokeStyle = '#17110C';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(hand.x - pv.x * 3, hand.y - pv.y * 3);
    ctx.lineTo(shaftStart.x, shaftStart.y);
    ctx.stroke();
    ctx.fillStyle = P.gold;
    ctx.beginPath();
    ctx.arc(shaftStart.x, shaftStart.y, 1.05, 0, Math.PI * 2);
    ctx.fill();

    // Tip glow
    if (point > 0.02) {
      const pulse = 0.65 + 0.35 * Math.sin(time * 5.2);
      const gr = 5 + 2.4 * pulse;
      const tg = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, gr);
      tg.addColorStop(0, `rgba(255, 240, 196, ${(0.85 * point).toFixed(3)})`);
      tg.addColorStop(0.4, `rgba(246, 204, 102, ${(0.42 * point * pulse).toFixed(3)})`);
      tg.addColorStop(1, 'rgba(246, 204, 102, 0)');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, gr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = P.shirt;
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 0.95, 0, Math.PI * 2);
    ctx.fill();

    // Near arm (gold-contoured tweed sleeve, ivory cuff, hand gripping the pointer)
    ctx.strokeStyle = 'rgba(232, 192, 108, 0.6)';
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.moveTo(sh.x, sh.y);
    ctx.lineTo(elbow.x, elbow.y);
    ctx.lineTo(hand.x, hand.y);
    ctx.stroke();
    ctx.strokeStyle = P.jacket;
    ctx.lineWidth = 5.3;
    ctx.stroke();
    // Suede elbow patch
    ctx.fillStyle = P.patch;
    ctx.beginPath();
    ctx.ellipse(elbow.x, elbow.y, 1.9, 1.3, upperA, 0, Math.PI * 2);
    ctx.fill();
    const cuff = { x: lerp(elbow.x, hand.x, 0.82), y: lerp(elbow.y, hand.y, 0.82) };
    ctx.strokeStyle = P.shirt;
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(cuff.x, cuff.y);
    ctx.lineTo(lerp(elbow.x, hand.x, 0.9), lerp(elbow.y, hand.y, 0.9));
    ctx.stroke();
    ctx.fillStyle = P.skin;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = P.contour;
    ctx.lineWidth = 0.45;
    ctx.stroke();

    ctx.restore(); // hip space
    ctx.restore(); // root

    // Tip in world space (for callers)
    const c = Math.cos(lean);
    const s = Math.sin(lean);
    const tipFeetX = tip.x * c - tip.y * s;
    const tipFeetY = tip.x * s + tip.y * c + hipY;
    return { x: st.x + tipFeetX * u * fs, y: st.y + tipFeetY * u };
  }

  /**
   * drawGuide(ctx, t, duration, opts)
   *   opts.waypoints: [{ x, y, startFrac, endFrac, side? }] (px or 0..1 normalized)
   *   opts.size (figure height px, default 17% of frame height), opts.opacity, opts.tipGap,
   *   opts.walkSpeed, opts.offsetX, opts.width / opts.height.
   * Also accepts drawGuide(ctx, t, opts) with opts.duration.
   * Returns the guide state (+ `tip` world point) or null when nothing is drawn.
   */
  function drawGuide(ctx, t, durationArg, rawOpts) {
    if (!ctx) return null;
    let duration = durationArg;
    let opts = rawOpts;
    if (durationArg && typeof durationArg === 'object') {
      opts = durationArg;
      duration = durationArg.duration;
    }
    opts = Object.assign({}, opts || {});
    const { w, h } = resolveDims(ctx, opts);
    opts.width = w;
    opts.height = h;
    const st = computeGuideState(t, duration, opts);
    if (!st || st.alpha <= 0.002) return st;
    ctx.save();
    try {
      ctx.globalAlpha = (ctx.globalAlpha || 1) * st.alpha;
      st.tip = drawGuideFigure(ctx, st, opts);
    } finally {
      ctx.restore();
    }
    return st;
  }

  const guide = function guideActor(ctx, t, duration, opts) {
    return drawGuide(ctx, t, duration, opts);
  };
  guide.draw = drawGuide;
  guide.layout = guideLayout;
  guide.state = computeGuideState;

  // ---------------------------------------------------------------------------
  // 10. drawRunningDeer(ctx, t, opts) — Realistic Leaping Gazelle / Deer Herd
  //     100% deterministic (zero Math.random()), sculpted 4-leg articulated
  //     anatomy, warm translucent bronze/gold silhouette for photo integration.
  // ---------------------------------------------------------------------------
  function drawRunningDeer(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const count = clamp(Math.round(Number(opts.count ?? 5)), 1, 16);
    const baseY = resolveCoord(opts.y, h, 0.81);
    const dir = resolveDirection(opts.direction);
    const baseScale = clamp(Number(opts.scale ?? 1.0), 0.3, 3.0);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 3.5);
    const seed = Number(opts.seed ?? 808);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.78)');
    const baseRgb = sil.baseRgb;
    const highlightRgb = sil.bellyRgb;
    const rimColor = sil.rimColor;
    const dustColor = sil.dustColor;
    const opacity = clamp01(Number(opts.opacity ?? (sil.theme === 'light' || sil.theme === 'dark' ? sil.defaultOpacity : 0.86)));
    const time = Number(t) || 0;

    const rng = createRng(seed);
    const herd = [];
    for (let i = 0; i < count; i++) {
      const depth = 0.54 + rng() * 0.60; // 0.54 (distant horizon) .. 1.14 (mid-foreground)
      const spacing = (w * 0.76) / Math.max(1, count);
      herd.push({
        depth,
        x0: w * 0.08 + i * spacing + (rng() - 0.5) * spacing * 0.56,
        yOff: (depth - 0.84) * 56,
        phase: rng() * Math.PI * 2,
        strideFreq: (5.0 + rng() * 1.2) * Math.sqrt(speed),
        leapAmp: 0.74 + rng() * 0.46,
        isStag: rng() > 0.46,
        sizeMul: 0.86 + rng() * 0.26,
        speedMul: 0.88 + rng() * 0.22,
      });
    }
    herd.sort((a, b) => a.depth - b.depth);

    const spanX = w + 540;

    // Helper: draws a sculpted tapered limb segment polygon between (x0,y0) and (x1,y1)
    function fillTaperedSegment(x0, y0, x1, y1, r0, r1, fillStyle) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      ctx.fillStyle = fillStyle;
      ctx.beginPath();
      ctx.moveTo(x0 + nx * r0, y0 + ny * r0);
      ctx.lineTo(x1 + nx * r1, y1 + ny * r1);
      ctx.arc(x1, y1, r1, Math.atan2(ny, nx), Math.atan2(-ny, -nx), false);
      ctx.lineTo(x0 - nx * r0, y0 - ny * r0);
      ctx.arc(x0, y0, r0, Math.atan2(-ny, -nx), Math.atan2(ny, nx), false);
      ctx.closePath();
      ctx.fill();
    }

    ctx.save();
    for (let i = 0; i < herd.length; i++) {
      const d = herd[i];
      const runVx = 144 * speed * d.depth * d.speedMul;
      const x = posMod(d.x0 + dir * runVx * time + 270, spanX) - 270;
      const groundY = baseY + d.yOff;
      const s = baseScale * d.depth * d.sizeMul;

      const cycle = time * d.strideFreq + d.phase;
      const sinC = Math.sin(cycle);
      const cosC = Math.cos(cycle);
      // Graceful bounding suspension arc
      const leapHeight = Math.pow(Math.max(0, sinC), 1.35) * 24 * d.leapAmp;
      // Forward pitch on takeoff, level at apex, slight dip on landing
      const bodyPitch = -cosC * 0.135;
      const haze = clamp01(1 - (d.depth - 0.50) * 1.45);
      const alpha = opacity * lerp(0.95, 0.50, haze);

      const fillRgb = [
        Math.round(lerp(baseRgb[0], sil.hazeRgb[0], haze * 0.42)),
        Math.round(lerp(baseRgb[1], sil.hazeRgb[1], haze * 0.42)),
        Math.round(lerp(baseRgb[2], sil.hazeRgb[2], haze * 0.42)),
      ];
      const farRgb = [
        Math.max(0, fillRgb[0] - 10),
        Math.max(0, fillRgb[1] - 8),
        Math.max(0, fillRgb[2] - 6),
      ];
      const farFill = rgbaStr(farRgb, alpha * 0.78);
      const nearFill = rgbaStr(fillRgb, alpha * 0.94);

      ctx.save();
      ctx.translate(x, groundY);
      ctx.scale(dir * s, s);

      // 1. Soft elliptical ground contact shadow
      const shadowScale = clamp(1 - leapHeight / 68, 0.42, 1);
      ctx.fillStyle = `rgba(10, 7, 4, ${(0.28 * alpha * shadowScale).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(-2, 3, 39 * shadowScale, 5.4 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();

      // 2. Fine golden hoof dust puffs & micro-sparks kicked up behind hooves
      for (let pIdx = 0; pIdx < 4; pIdx++) {
        const life = posMod(cycle / (Math.PI * 2) + pIdx * 0.25, 1);
        if (life < 0.78) {
          const k = life / 0.78;
          const dx = -28 - k * 58 - pIdx * 8;
          const dy = -1 - k * 18 - Math.sin(k * Math.PI) * 5;
          const dr = 4.5 + k * 15;
          const da = (1 - k) * 0.34 * alpha;
          const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, dr);
          dg.addColorStop(0, dustColor);
          dg.addColorStop(1, 'rgba(226, 184, 118, 0)');
          ctx.save();
          ctx.globalAlpha = da * 2.0;
          ctx.fillStyle = dg;
          ctx.beginPath();
          ctx.arc(dx, dy, dr, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // Tiny golden dust motes/sparks launched off the hoof
          const spX = dx + 10 - k * 14;
          const spY = dy - 3 - Math.sin(k * Math.PI) * 10;
          ctx.fillStyle = `rgba(255, 224, 152, ${((1 - k) * 0.42 * alpha).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(spX, spY, 1.3 * (1 - k * 0.4), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Elevated bounding gazelle/deer body rig
      ctx.translate(0, -leapHeight);
      ctx.rotate(bodyPitch);

      // True 3-part articulated leg: muscular upper thigh/shoulder -> knee/hock joint -> slender lower shin -> hoof
      function drawArticulatedLeg(hipX, hipY, legPhase, isFront, fillCol) {
        const swing = Math.sin(cycle + legPhase);
        const tuck = Math.max(0, Math.cos(cycle + legPhase));

        // Front leg: shoulder swings forward (+ang) & bends back at carpal knee
        // Hind leg: femur drives backward (-ang), hock angles backward then cannon sweeps forward/back
        const upperLen = isFront ? 20 : 23;
        const lowerLen = isFront ? 24 : 25;
        const upperAng = isFront
          ? 0.08 + swing * 0.74
          : -0.22 + swing * 0.70;

        const kneeX = hipX + Math.sin(upperAng) * upperLen;
        const kneeY = hipY + Math.cos(upperAng) * upperLen;

        // Anatomically accurate joint bend direction (front knee folds backward; hind hock flexes forward/down)
        const lowerBend = isFront
          ? -(0.14 + tuck * 0.96 + Math.max(0, -swing) * 0.35)
          : 0.30 - tuck * 0.72 + Math.max(0, swing) * 0.18;
        const lowerAng = upperAng + lowerBend;
        const fetlockX = kneeX + Math.sin(lowerAng) * (lowerLen * 0.84);
        const fetlockY = kneeY + Math.cos(lowerAng) * (lowerLen * 0.84);
        const hoofAng = lowerAng + (isFront ? -0.18 : 0.14);
        const hoofX = fetlockX + Math.sin(hoofAng) * (lowerLen * 0.22);
        const hoofY = fetlockY + Math.cos(hoofAng) * (lowerLen * 0.22);

        // Muscular upper segment (wider at hip/shoulder, tapering to joint)
        fillTaperedSegment(
          hipX,
          hipY,
          kneeX,
          kneeY,
          isFront ? 4.4 : 6.4,
          isFront ? 2.4 : 2.9,
          fillCol
        );

        // Slender articulated cannon/shin bone
        fillTaperedSegment(
          kneeX,
          kneeY,
          fetlockX,
          fetlockY,
          isFront ? 2.1 : 2.4,
          1.35,
          fillCol
        );

        // Pastern & small pointed hoof
        fillTaperedSegment(fetlockX, fetlockY, hoofX, hoofY, 1.3, 1.2, fillCol);
        ctx.fillStyle = fillCol;
        ctx.beginPath();
        ctx.moveTo(hoofX - 1.5, hoofY - 0.8);
        ctx.lineTo(hoofX + 3.2, hoofY + 1.0);
        ctx.lineTo(hoofX - 0.8, hoofY + 2.2);
        ctx.closePath();
        ctx.fill();
      }

      // 3. Far-side legs (hind far + front far, slightly offset in phase for authentic rotary gallop)
      drawArticulatedLeg(-26, -45, Math.PI * 0.18, false, farFill);
      drawArticulatedLeg(23, -46, Math.PI * 1.15, true, farFill);

      // 4. Sculpted warm bronze-gold translucent torso (sleek waist, deep chest, muscular haunch)
      const bodyGrad = ctx.createLinearGradient(-34, -64, 34, -34);
      bodyGrad.addColorStop(
        0,
        rgbaStr(
          [
            Math.min(255, fillRgb[0] + 22),
            Math.min(255, fillRgb[1] + 16),
            Math.min(255, fillRgb[2] + 9),
          ],
          alpha * 0.94
        )
      );
      bodyGrad.addColorStop(0.55, rgbaStr(fillRgb, alpha * 0.94));
      bodyGrad.addColorStop(1, rgbaStr(highlightRgb, alpha * 0.78));

      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      // Rump crest -> gentle dip of back -> defined withers at shoulder
      ctx.moveTo(-33, -51);
      ctx.bezierCurveTo(-22, -57, -6, -54, 12, -56);
      ctx.quadraticCurveTo(22, -58, 29, -53);
      // Deep athletic chest curving down to brisket
      ctx.bezierCurveTo(36, -48, 35, -39, 25, -37);
      // Graceful tucked slender gazelle waist / flank
      ctx.bezierCurveTo(10, -37, -4, -39, -18, -38);
      // Rounded thigh/haunch sweep back to rump
      ctx.bezierCurveTo(-30, -38, -37, -43, -33, -51);
      ctx.closePath();
      ctx.fill();

      // 5. Short alert deer/gazelle tail
      const tailFlick = Math.sin(cycle * 1.35) * 4.5;
      ctx.fillStyle = rgbaStr(fillRgb, alpha * 0.92);
      ctx.beginPath();
      ctx.moveTo(-32, -50);
      ctx.quadraticCurveTo(-40, -55 + tailFlick * 0.4, -42, -46 + tailFlick);
      ctx.quadraticCurveTo(-37, -45, -31, -47);
      ctx.closePath();
      ctx.fill();

      // 6. Long, gracefully angled slender neck + sculpted head + muzzle + jaw
      const neckReach = Math.sin(cycle - 0.45) * 3.0;
      const headX = 43 + neckReach;
      const headY = -86;
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      // Base of withers smoothly sweeping up long graceful neck
      ctx.moveTo(19, -56);
      ctx.bezierCurveTo(26, -66, 33 + neckReach * 0.6, -77, headX - 3, headY);
      // Crown & forehead -> sleek tapering bridge of nose -> crisp muzzle
      ctx.quadraticCurveTo(headX + 3, headY - 2, headX + 8, headY + 1);
      ctx.lineTo(headX + 18, headY + 5);
      ctx.quadraticCurveTo(headX + 19, headY + 8.5, headX + 14, headY + 9.5);
      // Lower jaw & throat curve sweeping cleanly into deep chest
      ctx.lineTo(headX + 4, headY + 9.5);
      ctx.quadraticCurveTo(headX - 1, headY + 10, headX - 2, headY + 13);
      ctx.bezierCurveTo(37 + neckReach * 0.4, -64, 34, -52, 29, -40);
      ctx.closePath();
      ctx.fill();

      // 7. Two distinct alert leaf-shaped ears (back ear + near ear)
      ctx.fillStyle = farFill;
      ctx.beginPath();
      ctx.moveTo(headX - 1, headY - 1);
      ctx.quadraticCurveTo(headX - 5, headY - 12, headX - 10, headY - 13);
      ctx.quadraticCurveTo(headX - 7, headY - 5, headX - 3, headY);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = nearFill;
      ctx.beginPath();
      ctx.moveTo(headX - 2, headY);
      ctx.quadraticCurveTo(headX - 8, headY - 10, headX - 13, headY - 10);
      ctx.quadraticCurveTo(headX - 9, headY - 2, headX - 3, headY + 2);
      ctx.closePath();
      ctx.fill();

      // 8. Delicate branching stag antlers OR elegant S-curved gazelle horns
      ctx.strokeStyle = rgbaStr(sil.antlerRgb, alpha * 0.92);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (d.isStag) {
        // Main swept antler beam
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.moveTo(headX + 1, headY - 1);
        ctx.bezierCurveTo(headX - 2, headY - 14, headX - 11, headY - 22, headX - 19, headY - 26);
        ctx.stroke();

        // Fine forked tines
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.moveTo(headX - 1, headY - 9);
        ctx.lineTo(headX + 7, headY - 15);
        ctx.moveTo(headX - 7, headY - 17);
        ctx.lineTo(headX - 2, headY - 26);
        ctx.moveTo(headX - 13, headY - 22);
        ctx.lineTo(headX - 11, headY - 31);
        ctx.moveTo(headX - 17, headY - 25);
        ctx.lineTo(headX - 24, headY - 30);
        ctx.stroke();
      } else {
        // Graceful curved Anatolian gazelle lyre horns (pair)
        ctx.lineWidth = 1.65;
        ctx.beginPath();
        ctx.moveTo(headX + 1, headY - 1);
        ctx.bezierCurveTo(headX - 2, headY - 12, headX - 10, headY - 17, headX - 8, headY - 25);
        ctx.stroke();

        ctx.lineWidth = 1.2;
        ctx.strokeStyle = rgbaStr([46, 32, 18], alpha * 0.65);
        ctx.beginPath();
        ctx.moveTo(headX + 2.5, headY - 1);
        ctx.bezierCurveTo(headX, headY - 11, headX - 7, headY - 16, headX - 5, headY - 23);
        ctx.stroke();
      }

      // 9. Near-side articulated legs (hind near + front near)
      drawArticulatedLeg(-24, -44, 0, false, nearFill);
      drawArticulatedLeg(25, -45, Math.PI * 0.94, true, nearFill);

      // 10. Subtle warm sunlit bronze-gold rim glow along spine, neck & forehead (never harsh white wire)
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-31, -51);
      ctx.bezierCurveTo(-20, -56.5, -5, -53.8, 12, -55.8);
      ctx.quadraticCurveTo(21, -57.5, 25, -55);
      ctx.bezierCurveTo(30, -66, 35 + neckReach * 0.6, -77, headX - 2, headY - 0.5);
      ctx.quadraticCurveTo(headX + 4, headY - 1.5, headX + 16, headY + 5);
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 11. drawFallingWheat(ctx, t, opts) — Swaying Golden Wheat & Drifting Grains
  // ---------------------------------------------------------------------------
  function drawFallingWheat(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const stalkCount = clamp(Math.round(Number(opts.stalkCount ?? opts.count ?? 34)), 8, 80);
    const grainCount = clamp(Math.round(Number(opts.grainCount ?? 46)), 8, 120);
    const baseY = resolveCoord(opts.y, h, 1.03);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.35, 2.5);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 3.0);
    const wind = clamp(Number(opts.wind ?? 1.0), -2.5, 2.5);
    const seed = Number(opts.seed ?? 909);
    const wheatTheme = resolveActorTheme(opts);
    const isLightWheat = wheatTheme === 'light';
    const opacity = clamp01(Number(opts.opacity ?? 0.94));
    const time = Number(t) || 0;

    const rng = createRng(seed);

    // Pre-generate deterministic golden wheat stalks along the lower edge
    const stalks = [];
    for (let i = 0; i < stalkCount; i++) {
      const depth = 0.45 + rng() * 0.65; // back amber .. front sunlit gold
      const slotW = (w + 120) / stalkCount;
      stalks.push({
        depth,
        x0: -60 + i * slotW + (rng() - 0.5) * slotW * 0.85,
        height: (125 + rng() * 140) * depth * scale,
        lean: (rng() - 0.35) * 32 * scale,
        phase: rng() * Math.PI * 2,
        kernels: 6 + Math.floor(rng() * 4),
        leafSide: rng() > 0.5 ? 1 : -1,
        warmShift: rng(),
      });
    }
    stalks.sort((a, b) => a.depth - b.depth);

    // Pre-generate deterministic falling & drifting luminous wheat grains/seeds
    const grains = [];
    for (let i = 0; i < grainCount; i++) {
      grains.push({
        x0: rng() * (w + 260) - 130,
        y0: rng() * (h + 220) - 110,
        vy: 38 + rng() * 68,
        vx: (24 + rng() * 44) * (wind >= 0 ? 1 : -1),
        flutterAmp: 12 + rng() * 28,
        flutterFreq: 1.1 + rng() * 1.9,
        phase: rng() * Math.PI * 2,
        rot0: rng() * Math.PI * 2,
        rotSpeed: (rng() - 0.5) * 2.4,
        size: (3.2 + rng() * 4.4) * scale,
        alpha: 0.42 + rng() * 0.5,
        isSpark: rng() > 0.62,
      });
    }

    ctx.save();

    // Part A: Gently falling / wind-drifting luminous golden wheat grains & harvest seeds across screen
    const spanW = w + 260;
    const spanH = h + 220;
    for (let i = 0; i < grains.length; i++) {
      const g = grains[i];
      const gx =
        posMod(g.x0 + g.vx * speed * time + Math.sin(time * g.flutterFreq + g.phase) * g.flutterAmp + 130, spanW) -
        130;
      const gy = posMod(g.y0 + g.vy * speed * time + 110, spanH) - 110;
      const shimmer = 0.62 + 0.38 * Math.sin(time * 2.6 + g.phase);
      const ga = g.alpha * shimmer * opacity;

      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(g.rot0 + time * g.rotSpeed);

      if (g.isSpark) {
        // Warm floating sunlit harvest pollen / chaff mote
        const rad = g.size * 2.1;
        const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
        rg.addColorStop(0, `rgba(255, 236, 168, ${ga.toFixed(3)})`);
        rg.addColorStop(0.5, `rgba(235, 178, 56, ${(ga * 0.45).toFixed(3)})`);
        rg.addColorStop(1, 'rgba(235, 178, 56, 0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(0, 0, rad, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Soft sunlit glow behind falling wheat seed
        const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, g.size * 2.4);
        halo.addColorStop(0, `rgba(255, 224, 128, ${(ga * 0.38).toFixed(3)})`);
        halo.addColorStop(1, 'rgba(245, 184, 46, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, g.size * 2.4, 0, Math.PI * 2);
        ctx.fill();

        // Sculpted golden wheat kernel teardrop
        ctx.fillStyle = `rgba(246, 202, 88, ${ga.toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, g.size * 1.25, g.size * 0.56, 0, 0, Math.PI * 2);
        ctx.fill();

        // Bright sunlit crease highlight
        ctx.strokeStyle = `rgba(255, 246, 204, ${(ga * 0.85).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(-g.size * 0.75, 0);
        ctx.lineTo(g.size * 0.75, 0);
        ctx.stroke();
      }

      ctx.restore();
    }

    // Part B: Swaying golden wheat stalks & detailed ears along bottom foreground edge
    for (let i = 0; i < stalks.length; i++) {
      const st = stalks[i];
      const windWave =
        Math.sin(time * 1.55 * speed - st.x0 * 0.0042 + st.phase) * 28 * wind * st.depth +
        Math.sin(time * 2.75 * speed + st.phase * 1.6) * 7 * wind * st.depth;
      const tipX = st.x0 + st.lean + windWave;
      const tipY = baseY - st.height;
      const ctrlX = st.x0 + (tipX - st.x0) * 0.38;
      const ctrlY = baseY - st.height * 0.58;

      const stAlpha = opacity * lerp(0.62, 0.98, clamp01((st.depth - 0.42) / 0.68));
      const stemR = Math.round(lerp(isLightWheat ? 74 : 138, isLightWheat ? 148 : 212, st.depth * 0.78));
      const stemG = Math.round(lerp(isLightWheat ? 50 : 94, isLightWheat ? 104 : 158, st.depth * 0.78));
      const stemB = Math.round(lerp(isLightWheat ? 16 : 28, isLightWheat ? 26 : 46, st.depth * 0.78));

      // Stalk stem
      ctx.strokeStyle = `rgba(${stemR}, ${stemG}, ${stemB}, ${stAlpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(1.4, 2.8 * st.depth * scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(st.x0, baseY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      ctx.stroke();

      // Slender arching wheat blade leaf midway up the stalk
      const leafU = 0.45;
      const invL = 1 - leafU;
      const lx = invL * invL * st.x0 + 2 * invL * leafU * ctrlX + leafU * leafU * tipX;
      const ly = invL * invL * baseY + 2 * invL * leafU * ctrlY + leafU * leafU * tipY;
      ctx.strokeStyle = `rgba(${stemR + 14}, ${stemG + 12}, ${stemB + 6}, ${(stAlpha * 0.78).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.1, 2.0 * st.depth * scale);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.quadraticCurveTo(
        lx + st.leafSide * 26 * st.depth + windWave * 0.3,
        ly - 22 * st.depth,
        lx + st.leafSide * 44 * st.depth + windWave * 0.45,
        ly + 6 * st.depth
      );
      ctx.stroke();

      // Wheat ear (paired golden kernels + delicate sunlit awns along top 34% of stalk)
      for (let k = 0; k < st.kernels; k++) {
        const frac = k / Math.max(1, st.kernels - 1);
        const u = 0.66 + frac * 0.34;
        const inv = 1 - u;
        const kx = inv * inv * st.x0 + 2 * inv * u * ctrlX + u * u * tipX;
        const ky = inv * inv * baseY + 2 * inv * u * ctrlY + u * u * tipY;

        // Tangent angle along Bezier curve
        const dx = 2 * inv * (ctrlX - st.x0) + 2 * u * (tipX - ctrlX);
        const dy = 2 * inv * (ctrlY - baseY) + 2 * u * (tipY - ctrlY);
        const ang = Math.atan2(dy, dx);

        const taper = 1 - frac * 0.32;
        const krX = 7.2 * st.depth * scale * taper;
        const krY = 3.2 * st.depth * scale * taper;

        for (let side = -1; side <= 1; side += 2) {
          const kernAng = ang + side * 0.42;
          const offX = Math.cos(ang + side * (Math.PI / 2)) * (3.2 * st.depth * scale);
          const offY = Math.sin(ang + side * (Math.PI / 2)) * (3.2 * st.depth * scale);

          // Delicate golden wheat awn (whisker) extending past kernel
          ctx.strokeStyle = `rgba(255, 228, 138, ${(stAlpha * 0.46).toFixed(3)})`;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(kx + offX, ky + offY);
          ctx.lineTo(
            kx + offX + Math.cos(kernAng) * (krX * 2.8),
            ky + offY + Math.sin(kernAng) * (krX * 2.8)
          );
          ctx.stroke();

          // Plump golden grain kernel (rich warm bronze on light backdrops, luminous gold on dark)
          const kCol = isLightWheat
            ? st.warmShift > 0.5
              ? `rgba(146, 94, 22, ${stAlpha.toFixed(3)})`
              : `rgba(116, 72, 16, ${stAlpha.toFixed(3)})`
            : st.warmShift > 0.5
              ? `rgba(246, 198, 78, ${stAlpha.toFixed(3)})`
              : `rgba(232, 176, 54, ${stAlpha.toFixed(3)})`;
          ctx.save();
          ctx.translate(kx + offX, ky + offY);
          ctx.rotate(kernAng);
          ctx.fillStyle = kCol;
          ctx.beginPath();
          ctx.ellipse(krX * 0.45, 0, krX, krY, 0, 0, Math.PI * 2);
          ctx.fill();

          // Sunlit golden rim on upper kernels
          if (st.depth > 0.72) {
            ctx.fillStyle = `rgba(255, 242, 186, ${(stAlpha * 0.42).toFixed(3)})`;
            ctx.beginPath();
            ctx.ellipse(krX * 0.5, -krY * 0.25, krX * 0.65, krY * 0.36, 0, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 12. drawSoaringVultures(ctx, t, opts) — Large Circling Thermal Vultures
  // ---------------------------------------------------------------------------
  function drawSoaringVultures(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const count = clamp(Math.round(Number(opts.count ?? 5)), 1, 14);
    const baseY = resolveCoord(opts.y, h, 0.24);
    const baseScale = clamp(Number(opts.scale ?? 0.72), 0.30, 1.45);
    const speed = clamp(Number(opts.speed ?? 0.85), 0.12, 3.0);
    const seed = Number(opts.seed ?? 707);
    const sil = resolveSilhouetteStyle(opts, [34, 24, 16], 'rgba(248, 216, 156, 0.78)');
    const baseRgb = sil.baseRgb;
    const rimColor = sil.rimColor;
    const opacity = clamp01(Number(opts.opacity ?? Math.min(0.76, sil.defaultOpacity)));
    const time = Number(t) || 0;

    const rng = createRng(seed);
    const vultures = [];
    for (let i = 0; i < count; i++) {
      const orbitDir = rng() > 0.35 ? 1 : -1;
      vultures.push({
        cx: w * (0.2 + rng() * 0.6),
        cy: baseY + (rng() - 0.5) * h * 0.18,
        rx: 240 + rng() * 340,
        ry: 42 + rng() * 72,
        angle0: rng() * Math.PI * 2,
        omega: (0.22 + rng() * 0.16) * speed * orbitDir,
        orbitDir,
        sizeMul: 0.78 + rng() * 0.44,
        flapPhase: rng() * 14.0,
        thermalPhase: rng() * Math.PI * 2,
      });
    }

    // Compute live orbital positions & sort back-to-front by orbital depth sin(angle)
    const rendered = vultures.map((v) => {
      const ang = v.angle0 + time * v.omega;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const depthNorm = (sinA + 1) * 0.5; // 0 (far arc) .. 1 (near arc)
      const x = v.cx + cosA * v.rx;
      const y = v.cy + sinA * v.ry + Math.sin(time * 0.42 + v.thermalPhase) * 14;
      return { v, ang, cosA, sinA, depthNorm, x, y };
    });
    rendered.sort((a, b) => a.depthNorm - b.depthNorm);

    ctx.save();
    for (let i = 0; i < rendered.length; i++) {
      const item = rendered[i];
      const { v, cosA, sinA, depthNorm, x, y } = item;

      const depthScale = lerp(0.62, 1.24, depthNorm);
      const s = baseScale * depthScale * v.sizeMul;
      const haze = clamp01(1 - depthNorm * 0.92);
      const vAlpha = opacity * lerp(0.97, 0.54, haze);

      // Horizontal velocity direction along ellipse: dx/dt = -sin(ang) * rx * omega
      const vxSign = -sinA * v.orbitDir >= 0 ? 1 : -1;
      // Natural soaring dihedral bank tilt as raptor turns around thermal
      const bankAngle = cosA * 0.34 * v.orbitDir;
      // Rare heavy slow wingbeat (90% locked broad-wing glide)
      const beatCycle = Math.sin(time * 0.62 + v.flapPhase);
      const flapAmt = beatCycle > 0.76 ? smoothstep(0.76, 0.96, beatCycle) * Math.sin(time * 3.1 + v.flapPhase) : 0;
      const wingLift = 8 + flapAmt * 18;
      const tipLift = 14 + flapAmt * 26;

      const fillCol = rgbaStr(
        [
          Math.round(lerp(baseRgb[0], sil.hazeRgb[0], haze * 0.44)),
          Math.round(lerp(baseRgb[1], sil.hazeRgb[1], haze * 0.44)),
          Math.round(lerp(baseRgb[2], sil.hazeRgb[2], haze * 0.44)),
        ],
        vAlpha
      );
      const farWingCol = rgbaStr(
        [Math.max(0, baseRgb[0] - 8), Math.max(0, baseRgb[1] - 8), Math.max(0, baseRgb[2] - 8)],
        vAlpha * 0.85
      );

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(vxSign * s, s);
      ctx.rotate(bankAngle);

      // Helper to draw broad vulture plank-wing with 6 deeply slotted primary finger feathers
      function drawSlottedWing(signY, wingLen, wingChord, liftAmt, col) {
        const tipX = signY < 0 ? -wingLen * 0.24 : -wingLen * 0.14;
        const tipY = signY * wingLen - liftAmt;
        const leadMidX = 14;
        const leadMidY = signY * (wingLen * 0.54) - liftAmt * 0.55;
        const trailMidX = -wingChord;
        const trailMidY = signY * (wingLen * 0.5) - liftAmt * 0.45;

        ctx.fillStyle = col;
        ctx.beginPath();
        // Leading shoulder -> broad wingtip
        ctx.moveTo(14, signY * 4);
        ctx.bezierCurveTo(18, leadMidY * 0.45, leadMidX, leadMidY, tipX + 6, tipY);

        // 6 distinct slotted primary wingtip finger feathers (signature griffon vulture silhouette)
        const fingerCount = 6;
        for (let f = 0; f < fingerCount; f++) {
          const frac = f / (fingerCount - 1);
          const fBaseX = lerp(tipX + 6, tipX - wingChord * 0.72, frac);
          const fBaseY = lerp(tipY, tipY - signY * 10, frac);
          const fLen = (11 + (1 - Math.abs(frac - 0.35)) * 7) * (signY < 0 ? 0.9 : 1);
          const fAngle = signY * (1.28 + frac * 0.46);
          const fx = fBaseX - Math.sin(frac * 1.2) * 5 + Math.cos(fAngle) * 4;
          const fy = fBaseY + signY * fLen * 0.82;
          ctx.lineTo(fx, fy);
          ctx.lineTo(fBaseX - 3.6, fBaseY - signY * 1.2);
        }

        // Broad scalloped trailing edge back to body
        ctx.bezierCurveTo(trailMidX, trailMidY, -wingChord * 0.82, signY * 12, -16, signY * 4);
        ctx.closePath();
        ctx.fill();
      }

      // 1. Far (upper/inner) sweeping broad wing with slotted primary feathers
      drawSlottedWing(-1, 66, 23, wingLift * 0.35, farWingCol);

      // 2. Heavy vulture torso + hunched neck/head + broad squared fan tail
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      // Hooked raptor beak & hunched bare head
      ctx.moveTo(31, 3);
      ctx.quadraticCurveTo(28, -4, 21, -4.5);
      // Heavy feathered shoulder ruff & broad back
      ctx.quadraticCurveTo(12, -9.5, -6, -6.5);
      ctx.lineTo(-22, -4);
      // Broad short squared vulture fan tail
      ctx.lineTo(-37, -11);
      ctx.lineTo(-40, 0);
      ctx.lineTo(-37, 11);
      ctx.lineTo(-22, 5.5);
      // Deep chest & throat
      ctx.quadraticCurveTo(6, 9.5, 22, 4);
      ctx.quadraticCurveTo(27, 4, 31, 3);
      ctx.closePath();
      ctx.fill();

      // 3. Near (foreground) massive plank wing with 6 deeply slotted wingtip feathers
      drawSlottedWing(1, 78, 27, -tipLift * 0.35, fillCol);

      // 4. Warm golden sunlight catching upper wing camber & head during thermal bank
      const sunCatch = clamp01(0.45 + 0.55 * Math.abs(cosA));
      ctx.strokeStyle = rimColor;
      ctx.globalAlpha = vAlpha * 0.72 * sunCatch;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(28, -1.5);
      ctx.quadraticCurveTo(18, -6.5, 10, -5);
      ctx.bezierCurveTo(16, -24, 14, -44, -10, -64 - wingLift * 0.35);
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 13. renderActorList(ctx, t, actors, width, height, duration)
  // ---------------------------------------------------------------------------
  const ACTOR_ALIASES = {
    bird_flock: 'bird_flock',
    birds: 'bird_flock',
    vultures: 'vultures',
    soaring_vultures: 'vultures',
    raptors: 'vultures',
    akbaba: 'vultures',
    akbabalar: 'vultures',
    deer: 'deer',
    running_deer: 'deer',
    gazelle: 'deer',
    ceylan: 'deer',
    geyik: 'deer',
    wheat: 'wheat',
    falling_wheat: 'wheat',
    golden_wheat: 'wheat',
    grain: 'wheat',
    bugday: 'wheat',
    'buğday': 'wheat',
    walking_caravan: 'walking_caravan',
    caravan: 'walking_caravan',
    humans: 'walking_caravan',
    explorers: 'walking_caravan',
    sailing_ship: 'sailing_ship',
    ship: 'sailing_ship',
    vessel: 'sailing_ship',
    aircraft_route: 'aircraft_route',
    aircraft: 'aircraft_route',
    plane: 'aircraft_route',
    running_animals: 'running_animals',
    animals: 'running_animals',
    herd: 'running_animals',
    torch_fire: 'torch_fire',
    torch_fire_and_embers: 'torch_fire',
    fire: 'torch_fire',
    campfire: 'torch_fire',
    embers: 'torch_fire',
    monument_rise: 'monument_rise',
    monument: 'monument_rise',
    architecture: 'monument_rise',
    atmosphere: 'atmosphere',
    atmosphere_layer: 'atmosphere',
    god_rays: 'atmosphere',
    clouds: 'atmosphere',
    mist: 'atmosphere',
    water_shimmer: 'atmosphere',
    starfall: 'atmosphere',
    guide: 'guide',
    professor: 'guide',
    rehber: 'guide',
    profesor: 'guide',
  };

  const FORBID_SKY_BIRDS_CONTEXT_RE =
    /(?:(?:^|[^a-zçğıöşü])(?:close[\s-]?up|closeup|yak[ıi]n\s?plan|relief|kabartma|oyma|carving|ta[sş](?:lar|ta|ı|tan)?|stone|pillar|dikilita[sş]|s[üu]tun|statue|heyk(?:el|eli|eller)?|b[üu]st|bust|mosque|cathedral|church|synagogue|cami(?:i|si|de)?|kilise(?:si|de)?|sinagog|havra|mabet|tap[ıi]nak\s+i[cç]i|temple\s+interior|interior|i[cç]\s?mek[aâ]n|ev\s+i[cç]i|indoor|room|oda(?:s[ıi]|da)?|hall|nave|altar|dome|kubbe|kapan[ıi][sş]|te[sş]ekk[üu]r|veda|outro|farewell|abone\s+ol|izledi[gğ]iniz|kafatas[ıi]|skull|portre|portrait|y[üu]z[üu]?|face|artifact|bulgu|tablet|yaz[ıi]t|seramik|m[üu]ze|museum)(?=$|[^a-zçğıöşü]))/i;

  function isSkyBirdsForbiddenForContext(contextText) {
    const clean = String(contextText || '').trim().toLocaleLowerCase('tr-TR');
    return Boolean(clean && FORBID_SKY_BIRDS_CONTEXT_RE.test(clean));
  }

  function renderActorList(ctx, t, actors, width, height, duration, renderOpts) {
    if (!ctx || !Array.isArray(actors) || actors.length === 0) return;
    const w = Number(width) || (ctx.canvas && ctx.canvas.width) || 1920;
    const h = Number(height) || (ctx.canvas && ctx.canvas.height) || 1080;
    const dur = Number(duration) || 6.0;
    const defaultTheme =
      typeof renderOpts === 'string'
        ? renderOpts
        : renderOpts && typeof renderOpts === 'object' && renderOpts.theme
          ? renderOpts.theme
          : '';
    const sceneContext =
      renderOpts && typeof renderOpts === 'object' && typeof renderOpts.sceneContext === 'string'
        ? renderOpts.sceneContext
        : '';
    const forbidSkyBirds = isSkyBirdsForbiddenForContext(sceneContext);

    for (let i = 0; i < actors.length; i++) {
      const raw = actors[i];
      if (!raw || typeof raw !== 'object') continue;
      const rawType = String(raw.type || '').trim().toLowerCase();
      const canonical = ACTOR_ALIASES[rawType];
      if (!canonical) continue;
      if (
        (canonical === 'vultures' || canonical === 'bird_flock') &&
        (forbidSkyBirds || isSkyBirdsForbiddenForContext(raw.sceneContext))
      ) {
        continue;
      }

      const opts = Object.assign(
        { width: w, height: h, duration: dur, seed: 100 + i * 73 },
        defaultTheme ? { theme: defaultTheme } : {},
        raw
      );
      if (rawType === 'campfire' && !opts.style) opts.style = 'campfire';
      if (rawType === 'embers' && !opts.style) opts.style = 'embers_only';
      if (
        (rawType === 'god_rays' ||
          rawType === 'clouds' ||
          rawType === 'mist' ||
          rawType === 'water_shimmer' ||
          rawType === 'starfall') &&
        !opts.mode
      ) {
        opts.mode = rawType;
      }

      ctx.save();
      try {
        switch (canonical) {
          case 'bird_flock':
            drawBirdFlock(ctx, t, opts);
            break;
          case 'vultures':
            drawSoaringVultures(ctx, t, opts);
            break;
          case 'deer':
            drawRunningDeer(ctx, t, opts);
            break;
          case 'wheat':
            drawFallingWheat(ctx, t, opts);
            break;
          case 'walking_caravan':
            drawWalkingCaravan(ctx, t, opts);
            break;
          case 'sailing_ship':
            drawSailingShip(ctx, t, opts);
            break;
          case 'aircraft_route':
            drawAircraftRoute(ctx, t, opts);
            break;
          case 'running_animals':
            drawRunningAnimals(ctx, t, opts);
            break;
          case 'torch_fire':
            drawTorchFireAndEmbers(ctx, t, opts);
            break;
          case 'monument_rise':
            drawMonumentRise(ctx, t, opts);
            break;
          case 'atmosphere':
            drawAtmosphereLayer(ctx, t, opts);
            break;
          case 'swaying_foliage':
          case 'foliage':
          case 'olive':
          case 'reeds':
            drawSwayingFoliage(ctx, t, opts);
            break;
          case 'guide':
            drawGuide(ctx, t, dur, opts);
            break;
        }
      } finally {
        ctx.restore();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 13. drawSwayingFoliage(ctx, t, opts) — v5.0.1 Wind-Physics Botanical Silhouettes
  // ---------------------------------------------------------------------------
  /**
   * Renders wind-physics organic swaying olive branches, wheat stalks, reeds, or meadow
   * silhouettes with multi-layer Bezier stems, articulated leaf sway, warm sunlit rim-light,
   * and drifting micro-pollen motes. 100% deterministic in `t` (0 Math.random).
   *
   * Supported `opts.style`: `'olive'` (default) | `'wheat'` | `'reeds'` | `'meadow'`
   */
  function drawSwayingFoliage(ctx, t, rawOpts) {
    if (!ctx) return;
    const opts = rawOpts || {};
    const { w, h } = resolveDims(ctx, opts);
    const style = String(opts.style || 'olive').trim().toLowerCase();
    const count = clamp(Math.round(Number(opts.count ?? (style === 'olive' ? 14 : 26))), 4, 64);
    const baseY = resolveCoord(opts.y, h, 1.02);
    const scale = clamp(Number(opts.scale ?? 1.0), 0.35, 2.5);
    const wind = clamp(Number(opts.wind ?? 1.0), -2.5, 2.5);
    const speed = clamp(Number(opts.speed ?? 1.0), 0.15, 3.5);
    const seed = Number(opts.seed ?? 909);
    const sil = resolveSilhouetteStyle(opts, [30, 38, 22], 'rgba(248, 220, 152, 0.72)');
    const baseRgb = opts.color ? parseColorRgb(opts.color, sil.baseRgb) : sil.baseRgb;
    const rimColor = sil.rimColor;
    const opacity = clamp01(Number(opts.opacity ?? sil.defaultOpacity));
    const time = Number(t) || 0;

    const rng = createRng(seed);
    const stems = [];
    for (let i = 0; i < count; i++) {
      const depth = 0.52 + rng() * 0.62;
      const sideBias = opts.side === 'left' ? rng() * 0.38 : opts.side === 'right' ? 0.62 + rng() * 0.38 : rng();
      stems.push({
        depth,
        x0: sideBias * w,
        stemH: (style === 'olive' ? 185 + rng() * 145 : style === 'reeds' ? 210 + rng() * 160 : 150 + rng() * 125) * scale * depth,
        lean: (rng() - 0.5) * 44,
        phase: rng() * Math.PI * 2,
        freq: (1.1 + rng() * 0.7) * speed,
        leafPairs: style === 'olive' ? 6 + Math.floor(rng() * 5) : 5 + Math.floor(rng() * 4),
        thick: (style === 'olive' ? 3.2 : 2.4) * scale * depth,
      });
    }
    stems.sort((a, b) => a.depth - b.depth);

    ctx.save();
    for (let i = 0; i < stems.length; i++) {
      const st = stems[i];
      const haze = clamp01(1 - (st.depth - 0.48) * 1.4);
      const a = opacity * lerp(0.95, 0.46, haze);
      const col = rgbaStr(
        [
          Math.round(lerp(baseRgb[0], sil.hazeRgb[0], haze * 0.45)),
          Math.round(lerp(baseRgb[1], sil.hazeRgb[1], haze * 0.45)),
          Math.round(lerp(baseRgb[2], sil.hazeRgb[2], haze * 0.45)),
        ],
        a
      );

      // Travelling wind gust wave across x0 + local FBM turbulence
      const gust = Math.sin(time * st.freq - st.x0 * 0.004 + st.phase) + 0.42 * fbm1D(time * 1.3 + st.phase, i);
      const bendX = (wind * 26 + gust * 28 * Math.abs(wind || 0.7)) * st.depth * scale;
      const xBase = st.x0;
      const yBase = baseY + (st.depth - 0.75) * 18;
      const cp1x = xBase + st.lean * 0.35 + bendX * 0.25;
      const cp1y = yBase - st.stemH * 0.38;
      const cp2x = xBase + st.lean * 0.75 + bendX * 0.68;
      const cp2y = yBase - st.stemH * 0.74;
      const tipX = xBase + st.lean + bendX;
      const tipY = yBase - st.stemH;

      // Primary curved Bezier stem
      ctx.strokeStyle = col;
      ctx.lineCap = 'round';
      ctx.lineWidth = st.thick;
      ctx.beginPath();
      ctx.moveTo(xBase, yBase);
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, tipX, tipY);
      ctx.stroke();

      // Sunlit golden rim highlight along upper stem edge
      ctx.strokeStyle = rimColor;
      ctx.globalAlpha = a * 0.45;
      ctx.lineWidth = Math.max(0.9, st.thick * 0.38);
      ctx.beginPath();
      ctx.moveTo(xBase + 1, yBase - st.stemH * 0.2);
      ctx.quadraticCurveTo(cp2x + 1.2, cp2y, tipX + 1, tipY);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Sample cubic Bezier points for leaves / wheat grains / reed plumes
      const sampleBezier = (u) => {
        const inv = 1 - u;
        const bx =
          inv * inv * inv * xBase +
          3 * inv * inv * u * cp1x +
          3 * inv * u * u * cp2x +
          u * u * u * tipX;
        const by =
          inv * inv * inv * yBase +
          3 * inv * inv * u * cp1y +
          3 * inv * u * u * cp2y +
          u * u * u * tipY;
        const tx =
          3 * inv * inv * (cp1x - xBase) +
          6 * inv * u * (cp2x - cp1x) +
          3 * u * u * (tipX - cp2x);
        const ty =
          3 * inv * inv * (cp1y - yBase) +
          6 * inv * u * (cp2y - cp1y) +
          3 * u * u * (tipY - cp2y);
        return { x: bx, y: by, ang: Math.atan2(ty, tx) };
      };

      if (style === 'wheat') {
        // Golden wheat ear kernels + delicate awns along top 38% of stalk
        for (let k = 0; k < 8; k++) {
          const u = 0.62 + (k / 8) * 0.36;
          const pt = sampleBezier(u);
          for (let side = -1; side <= 1; side += 2) {
            const kAng = pt.ang + side * 0.48 + Math.sin(time * 2.8 + k + i) * 0.05;
            const kLen = (11 + (1 - k / 10) * 5) * scale * st.depth;
            ctx.save();
            ctx.translate(pt.x, pt.y);
            ctx.rotate(kAng);
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.ellipse(kLen * 0.5, 0, kLen * 0.55, kLen * 0.22, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = rimColor;
            ctx.globalAlpha = a * 0.55;
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(kLen * 0.8, 0);
            ctx.lineTo(kLen * 1.9, side * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      } else if (style === 'reeds') {
        // Feathered reed plume head + slender ribbon leaves
        const head = sampleBezier(0.92);
        ctx.save();
        ctx.translate(head.x, head.y);
        ctx.rotate(head.ang + Math.PI * 0.5);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, 5.5 * scale * st.depth, 24 * scale * st.depth, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        for (let k = 0; k < 3; k++) {
          const pt = sampleBezier(0.26 + k * 0.22);
          const side = k % 2 === 0 ? 1 : -1;
          ctx.strokeStyle = col;
          ctx.lineWidth = 2.0 * scale * st.depth;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.quadraticCurveTo(
            pt.x + side * 26 * st.depth + bendX * 0.3,
            pt.y - 24 * st.depth,
            pt.x + side * 44 * st.depth + bendX * 0.55,
            pt.y + 8 * st.depth
          );
          ctx.stroke();
        }
      } else {
        // 'olive' / 'meadow' — Paired slender lanceolate leaves with organic flutter & rim light
        for (let k = 0; k < st.leafPairs; k++) {
          const u = 0.24 + (k / Math.max(1, st.leafPairs)) * 0.72;
          const pt = sampleBezier(u);
          const leafLen = (style === 'olive' ? 22 : 18) * (1.12 - u * 0.42) * scale * st.depth;
          const leafW = leafLen * (style === 'olive' ? 0.28 : 0.22);
          for (let side = -1; side <= 1; side += 2) {
            const flutter = Math.sin(time * (3.2 + (k % 3) * 0.6) * speed + i + k * 0.9) * 0.14;
            const lAng = pt.ang + side * 0.72 + flutter;
            ctx.save();
            ctx.translate(pt.x, pt.y);
            ctx.rotate(lAng);
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(leafLen * 0.48, -leafW, leafLen, 0);
            ctx.quadraticCurveTo(leafLen * 0.48, leafW, 0, 0);
            ctx.closePath();
            ctx.fill();
            // Warm sunlit rim on upper leaf edge
            ctx.strokeStyle = rimColor;
            ctx.globalAlpha = a * 0.55;
            ctx.lineWidth = 0.95;
            ctx.beginPath();
            ctx.moveTo(2, 0);
            ctx.quadraticCurveTo(leafLen * 0.48, -leafW, leafLen, 0);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }
    ctx.restore();
  }

  globalScope.CinemaActors = {
    __version: '5.0.1',
    ACTOR_TYPES: [
      'bird_flock',
      'vultures',
      'deer',
      'wheat',
      'swaying_foliage',
      'walking_caravan',
      'sailing_ship',
      'aircraft_route',
      'running_animals',
      'torch_fire',
      'monument_rise',
      'atmosphere',
      'guide',
    ],
    createRng,
    drawBirdFlock,
    drawSoaringVultures,
    drawRunningDeer,
    drawFallingWheat,
    drawSwayingFoliage,
    drawWalkingCaravan,
    drawSailingShip,
    drawAircraftRoute,
    drawRunningAnimals,
    drawTorchFireAndEmbers,
    drawMonumentRise,
    drawAtmosphereLayer,
    drawGuide,
    guide,
    guideLayout,
    computeGuideState,
    isSkyBirdsForbiddenForContext,
    renderActorList,
  };
})(typeof window !== 'undefined' ? window : globalThis);
