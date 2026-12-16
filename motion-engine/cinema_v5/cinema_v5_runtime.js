/* ============================================================================
 * Belgesel Stüdyosu — Cinema v5 / CinemaV6 Deterministic Cinema Core
 * Runtime Version: v5.0.0 (backwards-compatible) + CinemaV6 v6.0.0
 *
 * Purely deterministic clock (zero nondeterministic RNG, zero setInterval),
 * 100% frame-accurate via window.setTime(t, duration), window.__renderAt(t, d),
 * and window.__CINEMA_V5_TICK(t, duration).
 * ============================================================================ */
(function () {
  if (typeof window === "undefined") return;
  if (window.__CINEMA_V5_RUNTIME_INSTALLED__) return;
  window.__CINEMA_V5_RUNTIME_INSTALLED__ = true;
  window.__CINEMA_V5_VERSION = "5.0.0";
  window.__CINEMA_V6_VERSION = "6.0.0";

  var liveRafId = 0;
  var manualClockActive = false;
  var livePreviewStartMs = 0;
  var lastKnownDuration = 8.0;
  var activeTickCounter = 0;

  /* --------------------------------------------------------------------------
   * 1. Core Deterministic Math & Easing Primitives (purely seeded)
   * -------------------------------------------------------------------------- */
  function clamp01(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : n > 1 ? 1 : n;
  }

  function lerp(a, b, k) {
    return a + (b - a) * k;
  }

  function smoothstep(edge0, edge1, x) {
    var denom = edge1 - edge0;
    var t = clamp01(denom === 0 ? 0 : (x - edge0) / denom);
    return t * t * (3 - 2 * t);
  }

  function easeInOutSine(x) {
    var t = clamp01(x);
    return -(Math.cos(Math.PI * t) - 1) * 0.5;
  }

  function easeOutExpo(u) {
    var x = clamp01(u);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return 1 - Math.pow(2, -10 * x);
  }

  function easeInOutCubic(u) {
    var x = clamp01(u);
    if (x < 0.5) return 4 * x * x * x;
    return 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  /* Controlled cinema spring: crisp editorial arrival with subtle ~5% overshoot, settles to exact 1.0 */
  function springOut(u, damping, freq) {
    var x = clamp01(u);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var d = typeof damping === "number" && Number.isFinite(damping) ? damping : 7.6;
    var f = typeof freq === "number" && Number.isFinite(freq) ? freq : 9.8;
    var raw = 1 - Math.exp(-d * x) * Math.cos(f * x);
    var settle = smoothstep(0.84, 1.0, x);
    return lerp(raw, 1, settle);
  }

  function posMod(v, m) {
    return ((v % m) + m) % m;
  }

  /* Pure deterministic trigonometric hash (0..1) — zero non-deterministic RNG */
  function detNoise(seed) {
    var s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
    return s - Math.floor(s);
  }

  /* Deterministic seeded PRNG (Mulberry32) for repeatable particle & layout generation */
  function seededRng(seed) {
    var a = (Number(seed) || 1337) >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parseNum(raw, fallback) {
    if (raw === null || raw === undefined || raw === "") return fallback;
    var n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  function resolveEaseFn(easeFn) {
    if (typeof easeFn === "function") return easeFn;
    var name = String(easeFn || "expo").trim().toLowerCase();
    if (name === "cubic" || name === "easeinoutcubic") return easeInOutCubic;
    if (name === "spring" || name === "springout") return springOut;
    if (name === "sine" || name === "easeinoutsine") return easeInOutSine;
    if (name === "smooth" || name === "smoothstep") {
      return function (u) {
        return smoothstep(0, 1, u);
      };
    }
    if (name === "linear") return clamp01;
    return easeOutExpo;
  }

  /* 3-Act multi-beat choreography helper */
  function beat(t, start, end, easeFn) {
    var s = parseNum(start, 0);
    var e = parseNum(end, s + 1);
    var span = Math.max(0.0001, e - s);
    var u = clamp01((parseNum(t, 0) - s) / span);
    var fn = resolveEaseFn(easeFn);
    return fn(u);
  }

  /* Deterministic Turkish locale number formatter (dot thousands, comma decimal) */
  function formatNumber(val, decimals) {
    var n = Number(val);
    if (!Number.isFinite(n)) return "0";
    var dec = typeof decimals === "number" && decimals > 0 ? Math.min(6, Math.floor(decimals)) : 0;
    var sign = n < 0 ? "-" : "";
    var abs = Math.abs(n);
    var fixed = dec > 0 ? abs.toFixed(dec) : String(Math.round(abs));
    var parts = fixed.split(".");
    var intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return dec > 0 ? sign + intPart + "," + parts[1] : sign + intPart;
  }

  /* Smooth editorial countUp helper for numeric years, distances, and statistics.
   * v6.1: Defaults to decimals = 0 (strict Math.round) so raw floating-point tails
   * like "M.Ö. 1399.788843551976" are NEVER emitted — even when a custom formatter
   * concatenates the value directly (e.g. (v) => "M.Ö. " + v).
   */
  function countUp(t, start, end, fromVal, toVal, formatter, decimals) {
    var fromN = parseNum(fromVal, 0);
    var toN = parseNum(toVal, 0);
    var k = beat(t, start, end, easeOutExpo);
    var rawCur = k >= 0.999 ? toN : lerp(fromN, toN, k);

    var dec = 0;
    var fmt = formatter;
    if (typeof formatter === "number" && Number.isFinite(formatter)) {
      dec = Math.max(0, Math.min(6, Math.floor(formatter)));
      fmt = undefined;
    } else if (typeof decimals === "number" && Number.isFinite(decimals)) {
      dec = Math.max(0, Math.min(6, Math.floor(decimals)));
    } else if (typeof formatter === "string") {
      if (formatter === "tr-1" || formatter === "dec-1") dec = 1;
      else if (formatter === "tr-2" || formatter === "dec-2") dec = 2;
    }

    var safeCur = dec > 0 ? Number(rawCur.toFixed(dec)) : Math.round(rawCur);
    if (safeCur === 0) safeCur = 0; // avoid -0

    if (typeof fmt === "function") {
      return String(fmt(safeCur, k));
    }
    if (typeof fmt === "string" && fmt) {
      if (fmt === "tr" || fmt === "tr-int") {
        return formatNumber(Math.round(rawCur), 0);
      }
      if (fmt === "tr-1") {
        return formatNumber(rawCur, 1);
      }
      if (fmt === "tr-2") {
        return formatNumber(rawCur, 2);
      }
      if (fmt === "int") {
        return String(Math.round(rawCur));
      }
      return formatNumber(Math.round(rawCur), 0) + fmt;
    }
    return dec > 0 ? safeCur.toFixed(dec) : String(Math.round(safeCur));
  }

  /* --------------------------------------------------------------------------
   * 2. CinemaV6 Flat 2D Broadcast Camera Rig (v4.9.8: 0deg flat 2D, 0 warp/tilt)
   *    Presets: dolly_push | orbital_drift | aerial_tilt | doc_sweep | dramatic_reveal
   *    Smooth micro-pan + subtle scale (1.000 -> 1.018), zero perspective/rotate/skew.
   * -------------------------------------------------------------------------- */
  function camera3D(el, t, preset, intensity, duration) {
    var time = Math.max(0, parseNum(t, 0));
    var dur = Math.max(1.0, parseNum(duration, lastKnownDuration));
    var p = clamp01(time / dur);
    var c1 = easeInOutSine(p);
    var cubic = easeInOutCubic(p);
    var amp = Math.max(0, Math.min(1.5, parseNum(intensity, 1.0)));
    var mode = String(preset || "dolly_push").trim().toLowerCase();

    // Subtle flat 2D micro-breathing (never freezes, never tilts or warps)
    var breatheX = Math.sin(time * 0.42) * 1.8 * amp;
    var breatheY = Math.cos(time * 0.34) * 1.2 * amp;

    var tx = 0;
    var ty = 0;
    var tz = 0;
    var rx = 0;
    var ry = 0;
    var rz = 0;
    var sc = 1.0;

    if (mode === "orbital_drift") {
      tx = lerp(-10, 10, c1) * amp + breatheX;
      ty = Math.sin(p * Math.PI) * -5 * amp + breatheY;
      sc = 1.0 + Math.min(0.018, 0.014 * c1 * amp);
    } else if (mode === "aerial_tilt") {
      tx = lerp(-8, 8, c1) * amp + breatheX;
      ty = lerp(8, -8, cubic) * amp + breatheY;
      sc = 1.0 + Math.min(0.018, 0.016 * c1 * amp);
    } else if (mode === "doc_sweep") {
      tx = lerp(-8, 8, cubic) * amp + breatheX * 0.6;
      ty = lerp(5, -6, c1) * amp + breatheY * 0.6;
      sc = 1.0 + Math.min(0.018, 0.015 * c1 * amp);
    } else if (mode === "dramatic_reveal") {
      var act1 = easeOutExpo(clamp01(p / 0.34));
      var act3 = smoothstep(0.68, 1.0, p);
      tx = lerp(8, -6, c1) * amp + breatheX;
      ty = lerp(6, -4, act1) * amp + breatheY;
      sc = 1.0 + Math.min(0.018, (0.010 * act1 + 0.008 * act3) * amp);
    } else {
      // dolly_push (default)
      tx = lerp(-7, 7, c1) * amp + breatheX;
      ty = lerp(4, -4, c1) * amp + breatheY;
      sc = 1.0 + Math.min(0.018, 0.018 * cubic * amp);
    }

    // Clamp scale strictly inside crisp broadcast range [1.000, 1.018]
    sc = Math.max(1.0, Math.min(1.018, sc));

    var transform =
      "translate3d(" + tx.toFixed(3) + "px, " + ty.toFixed(3) + "px, 0px) " +
      "scale(" + sc.toFixed(5) + ")";

    if (el && el.style) {
      el.style.transform = transform;
    }

    return {
      preset: mode,
      transform: transform,
      tx: Number(tx.toFixed(3)),
      ty: Number(ty.toFixed(3)),
      tz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      scale: Number(sc.toFixed(5)),
    };
  }

  /* --------------------------------------------------------------------------
   * 3. Deterministic Atmosphere & Volumetric Light Engine (purely seeded)
   *    Moods: golden | ember | storm | lightning | archival | cosmos | none
   * -------------------------------------------------------------------------- */
  function resolveMood(hint) {
    var raw = String(hint || "").trim().toLowerCase();
    if (!raw || raw === "auto") return "golden";
    if (
      raw === "none" ||
      raw === "off" ||
      raw === "yok" ||
      raw === "kapali" ||
      raw === "kapalı" ||
      raw === "disabled"
    ) {
      return "none";
    }
    if (
      raw === "golden" ||
      raw === "ember" ||
      raw === "storm" ||
      raw === "lightning" ||
      raw === "archival" ||
      raw === "cosmos"
    ) {
      return raw;
    }
    if (/(lightning|thunder|thunderbolt|şimşek|simsek|yıldırım|yildirim|gök\s*gürültü|gok\s*gurultu)/i.test(raw)) {
      return "lightning";
    }
    if (/(ember|fire|flame|torch|battle|war|lava|volcan|bronze|forge|alev|kıvılcım|yangın|ateş)/i.test(raw)) {
      return "ember";
    }
    if (/(storm|rain|fog|mist|cold|frost|noir|night|shadow|fırtına|sis|gece|yağmur|soğuk)/i.test(raw)) {
      return "storm";
    }
    if (/(archiv|museum|paper|parchment|manuscript|sepia|document|letter|arşiv|müze|belge|parşömen|yazıt)/i.test(raw)) {
      return "archival";
    }
    if (/(cosmos|space|star|nebula|galaxy|astron|celestial|planet|uzay|yıldız|kozm|evren|gökyüzü)/i.test(raw)) {
      return "cosmos";
    }
    return "golden";
  }

  /* v5.0.9: Deterministic Midpoint-Displacement Fractal Bolt Generator (zero Math.random, >= 16 fracture points) */
  function midpointDisplaceBolt(x0, y0, x1, y1, depth, dispScale, seed) {
    var pts = [
      { x: x0, y: y0 },
      { x: x1, y: y1 },
    ];
    var curDisp = dispScale;
    var levels = Math.max(1, Math.min(6, Math.floor(depth)));
    for (var lvl = 0; lvl < levels; lvl++) {
      var next = [pts[0]];
      for (var i = 0; i < pts.length - 1; i++) {
        var a = pts[i];
        var b = pts[i + 1];
        var mx = (a.x + b.x) * 0.5;
        var my = (a.y + b.y) * 0.5;
        var dx = b.x - a.x;
        var dy = b.y - a.y;
        var len = Math.sqrt(dx * dx + dy * dy);
        if (len > 0.0001) {
          var px = -dy / len;
          var py = dx / len;
          var jitter = (detNoise(seed * 31.7 + lvl * 19.3 + i * 7.13 + 3.1) - 0.5) * 2.0;
          mx += px * jitter * curDisp;
          my += py * jitter * curDisp * 0.32;
        }
        next.push({ x: mx, y: my }, b);
      }
      pts = next;
      curDisp *= 0.54;
    }
    return pts;
  }

  function safeRadialGlow(ctx, x, y, r0, r1, stops) {
    if (typeof ctx.createRadialGradient === "function") {
      var g = ctx.createRadialGradient(x, y, r0, x, y, r1);
      for (var i = 0; i < stops.length; i++) {
        g.addColorStop(stops[i][0], stops[i][1]);
      }
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = stops[0][1];
    }
    ctx.beginPath();
    ctx.arc(x, y, r1, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderAtmosphere(canvas, t, mood, options) {
    var opts = options && typeof options === "object" ? options : {};
    var globalOverride =
      !opts.ignoreOverride &&
      typeof window !== "undefined" &&
      typeof window.__CINEMA_V6_ATMOSPHERE_OVERRIDE__ === "string"
        ? window.__CINEMA_V6_ATMOSPHERE_OVERRIDE__.trim().toLowerCase()
        : "";
    var effectiveMoodInput = globalOverride && globalOverride !== "auto" ? globalOverride : mood;
    var resolvedMood = resolveMood(effectiveMoodInput);
    var time = Math.max(0, parseNum(t, 0));
    if (!canvas || typeof canvas.getContext !== "function") {
      return { mood: resolvedMood, particleCount: 0, t: time };
    }
    var ctx = canvas.getContext("2d");
    if (!ctx) return { mood: resolvedMood, particleCount: 0, t: time };

    var w = parseNum(canvas.width, 1920);
    var h = parseNum(canvas.height, 1080);
    var intensity = Math.max(0.15, Math.min(2.0, parseNum(opts.intensity, 1.0)));
    var seedOffset = parseNum(opts.seed, 0);

    if (typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, w, h);
    }
    if (resolvedMood === "none") {
      return { mood: "none", particleCount: 0, t: Number(time.toFixed(4)) };
    }
    if (typeof ctx.save === "function") ctx.save();

    var particleCount = 0;

    if (resolvedMood === "golden") {
      // Warm diagonal volumetric sunbeams + drifting golden dust motes
      if (typeof ctx.createLinearGradient === "function") {
        var beamShift = Math.sin(time * 0.28 + seedOffset) * 110;
        var beamGrad = ctx.createLinearGradient(w * 0.08 + beamShift, 0, w * 0.72 + beamShift, h * 0.92);
        beamGrad.addColorStop(0, "rgba(255, 224, 148, 0)");
        beamGrad.addColorStop(0.32, "rgba(248, 210, 126, " + (0.095 * intensity).toFixed(4) + ")");
        beamGrad.addColorStop(0.55, "rgba(255, 232, 174, " + (0.14 * intensity).toFixed(4) + ")");
        beamGrad.addColorStop(0.78, "rgba(217, 160, 67, " + (0.06 * intensity).toFixed(4) + ")");
        beamGrad.addColorStop(1, "rgba(217, 160, 67, 0)");
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(w * 0.02 + beamShift, 0);
        ctx.lineTo(w * 0.46 + beamShift, 0);
        ctx.lineTo(w * 0.92 + beamShift, h);
        ctx.lineTo(w * 0.34 + beamShift, h);
        ctx.closePath();
        ctx.fill();
      }
      particleCount = Math.max(18, Math.min(72, parseNum(opts.count, 42)));
      for (var g = 0; g < particleCount; g++) {
        var gn1 = detNoise(g * 3.17 + 1.1 + seedOffset);
        var gn2 = detNoise(g * 5.41 + 2.3 + seedOffset);
        var gn3 = detNoise(g * 7.83 + 4.7 + seedOffset);
        var gn4 = detNoise(g * 11.13 + 8.9 + seedOffset);
        var depth = 0.35 + gn3 * 0.9;
        var gx = posMod(gn1 * w + (11 + gn4 * 16) * depth * time + Math.sin(time * 0.55 + gn4 * 6.283) * 18 * depth, w);
        var gy = posMod(gn2 * h - (7 + gn3 * 12) * depth * time + Math.cos(time * 0.44 + gn1 * 6.283) * 10 * depth, h);
        var twinkle = 0.42 + 0.58 * Math.sin(time * (1.1 + gn2 * 1.4) + gn4 * 6.283);
        var alpha = (0.09 + gn3 * 0.19) * twinkle * intensity;
        var rad = (1.3 + gn4 * 2.8) * depth;
        ctx.fillStyle = gn1 > 0.3 ? "rgba(248, 214, 138, " + alpha.toFixed(4) + ")" : "rgba(255, 244, 214, " + (alpha * 0.85).toFixed(4) + ")";
        ctx.beginPath();
        ctx.arc(gx, gy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedMood === "ember") {
      // Warm bottom hearth glow + soft rising embers/sparks
      safeRadialGlow(ctx, w * (0.48 + Math.sin(time * 0.3) * 0.08), h * 1.04, 40, h * 0.72, [
        [0, "rgba(255, 132, 46, " + (0.20 * intensity).toFixed(4) + ")"],
        [0.45, "rgba(214, 82, 28, " + (0.085 * intensity).toFixed(4) + ")"],
        [1, "rgba(180, 50, 18, 0)"],
      ]);
      particleCount = Math.max(20, Math.min(80, parseNum(opts.count, 48)));
      for (var e = 0; e < particleCount; e++) {
        var en1 = detNoise(e * 4.19 + 0.7 + seedOffset);
        var en2 = detNoise(e * 6.31 + 3.1 + seedOffset);
        var en3 = detNoise(e * 8.77 + 5.9 + seedOffset);
        var en4 = detNoise(e * 13.07 + 7.3 + seedOffset);
        var speedY = 26 + en3 * 46;
        var ey = posMod(en2 * h - speedY * time, h);
        var heightFade = smoothstep(0.0, 0.25, ey / h) * (1 - 0.55 * smoothstep(0.82, 1.0, 1 - ey / h));
        var ex = posMod(en1 * w + Math.sin(time * (1.2 + en4 * 1.6) + en2 * 6.283) * (24 + en3 * 28) + (en4 - 0.45) * 18 * time, w);
        var pulse = 0.5 + 0.5 * Math.sin(time * (2.6 + en1 * 3.0) + en3 * 6.283);
        var eAlpha = (0.16 + en4 * 0.34) * pulse * heightFade * intensity;
        var eRad = 1.2 + en3 * 2.5;
        ctx.fillStyle = en4 > 0.45
          ? "rgba(255, 168, 76, " + eAlpha.toFixed(4) + ")"
          : "rgba(255, 112, 52, " + (eAlpha * 0.9).toFixed(4) + ")";
        ctx.beginPath();
        ctx.arc(ex, ey, eRad, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedMood === "storm") {
      // Drifting layered atmospheric mist + cool lightning/moonlight shimmer
      var flashWave = Math.pow(Math.max(0, Math.sin(time * 0.85 + 0.4) * Math.sin(time * 2.35 + 1.1)), 6);
      if (flashWave > 0.02) {
        safeRadialGlow(ctx, w * 0.68, h * 0.16, 20, w * 0.65, [
          [0, "rgba(186, 214, 255, " + (0.18 * flashWave * intensity).toFixed(4) + ")"],
          [0.5, "rgba(120, 158, 218, " + (0.07 * flashWave * intensity).toFixed(4) + ")"],
          [1, "rgba(90, 120, 175, 0)"],
        ]);
      }
      var mistBands = 10;
      for (var m = 0; m < mistBands; m++) {
        var mn1 = detNoise(m * 9.11 + 1.5 + seedOffset);
        var mn2 = detNoise(m * 14.3 + 4.2 + seedOffset);
        var mx = posMod(mn1 * (w + 600) + (28 + mn2 * 36) * time, w + 600) - 300;
        var my = h * (0.28 + mn2 * 0.64) + Math.sin(time * 0.4 + m) * 18;
        var mr = 210 + mn1 * 240;
        var mAlpha = (0.045 + mn2 * 0.045) * intensity;
        safeRadialGlow(ctx, mx, my, 10, mr, [
          [0, "rgba(164, 192, 224, " + mAlpha.toFixed(4) + ")"],
          [0.6, "rgba(122, 148, 184, " + (mAlpha * 0.42).toFixed(4) + ")"],
          [1, "rgba(88, 112, 148, 0)"],
        ]);
      }
      // Fine slanting rain/mist droplets (purely geometric atmospheric streaks)
      particleCount = Math.max(24, Math.min(72, parseNum(opts.count, 38)));
      ctx.strokeStyle = "rgba(188, 212, 240, " + (0.12 * intensity).toFixed(4) + ")";
      ctx.lineWidth = 1.1;
      for (var st = 0; st < particleCount; st++) {
        var sn1 = detNoise(st * 5.71 + 2.1 + seedOffset);
        var sn2 = detNoise(st * 7.13 + 6.4 + seedOffset);
        var sx = posMod(sn1 * w + time * (42 + sn2 * 38), w);
        var sy = posMod(sn2 * h + time * (135 + sn1 * 90), h);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + 6, sy + 16 + sn2 * 10);
        ctx.stroke();
      }
      particleCount += mistBands;
    } else if (resolvedMood === "lightning") {
      // v5.0.9: Cinema-Quality Volumetric Fractal Lightning (0 blur(), 0deg/0px flat 2D broadcast safe)
      // 75% Upper-Cloud Sheet Flash (cold blue-silver organic radial cloud glow) +
      // 25% Midpoint-Displacement Fractal Bolt Channel (depth >= 4, 16+ fine fracture points, core <= 1.5px)
      var lCycleSec = 3.2;
      var lTimeShift = time + seedOffset * 0.65;
      var lCycleIdx = Math.floor(lTimeShift / lCycleSec);
      var lCycleT = posMod(lTimeShift, lCycleSec);

      // Realistic double-flash envelope: leader pulse -> dark inter-stroke dip -> return-stroke peak -> smooth optical decay
      var primaryPulse =
        beat(lCycleT, 0.28, 0.33, "expo") * (1 - beat(lCycleT, 0.34, 0.42, "sine")) * 0.68;
      var restrikePulse =
        beat(lCycleT, 0.44, 0.51, "expo") * (1 - beat(lCycleT, 0.52, 0.84, "sine"));
      var lStrike = clamp01(Math.max(primaryPulse, restrikePulse));

      // Subtle dark storm mist layers across upper-mid atmosphere
      var lMistBands = 8;
      for (var lm = 0; lm < lMistBands; lm++) {
        var lmn1 = detNoise(lm * 9.37 + 1.9 + seedOffset);
        var lmn2 = detNoise(lm * 13.7 + 4.8 + seedOffset);
        var lmx = posMod(lmn1 * (w + 600) + (34 + lmn2 * 40) * time, w + 600) - 300;
        var lmy = h * (0.16 + lmn2 * 0.54) + Math.sin(time * 0.48 + lm) * 14;
        var lmr = 220 + lmn1 * 230;
        var lmAlpha = (0.040 + lmn2 * 0.036) * intensity;
        safeRadialGlow(ctx, lmx, lmy, 12, lmr, [
          [0, "rgba(138, 168, 212, " + lmAlpha.toFixed(4) + ")"],
          [0.55, "rgba(96, 124, 168, " + (lmAlpha * 0.42).toFixed(4) + ")"],
          [1, "rgba(62, 82, 118, 0)"],
        ]);
      }

      if (lStrike > 0.015) {
        var boltSeed = lCycleIdx * 17.31 + seedOffset * 3.1;
        var anchorFrac = 0.24 + detNoise(boltSeed + 1.1) * 0.52;
        var anchorX = w * anchorFrac;

        // 75% Upper-Cloud Sheet Flash: multi-layered organic cold blue-silver radial glow
        // Strictly localized to upper cloud canopy (NEVER harsh full-screen white strobe!)
        var cloudPrimaryAlpha = Math.min(0.32, 0.26 * lStrike * intensity);
        safeRadialGlow(ctx, anchorX, h * 0.09, 14, w * 0.36, [
          [0, "rgba(226, 236, 255, " + cloudPrimaryAlpha.toFixed(4) + ")"],
          [0.38, "rgba(168, 198, 252, " + (cloudPrimaryAlpha * 0.52).toFixed(4) + ")"],
          [0.72, "rgba(118, 152, 224, " + (cloudPrimaryAlpha * 0.18).toFixed(4) + ")"],
          [1, "rgba(88, 122, 192, 0)"],
        ]);
        var scatterX = w * (0.5 + (anchorFrac - 0.5) * 0.42);
        var cloudScatterAlpha = Math.min(0.20, 0.16 * lStrike * intensity);
        safeRadialGlow(ctx, scatterX, h * 0.15, 24, w * 0.48, [
          [0, "rgba(198, 220, 255, " + cloudScatterAlpha.toFixed(4) + ")"],
          [0.48, "rgba(138, 174, 238, " + (cloudScatterAlpha * 0.42).toFixed(4) + ")"],
          [1, "rgba(86, 118, 186, 0)"],
        ]);
        var sideLobeX = anchorX + (detNoise(boltSeed + 4.9) > 0.5 ? 1 : -1) * w * 0.14;
        var cloudLobeAlpha = Math.min(0.16, 0.13 * lStrike * intensity);
        safeRadialGlow(ctx, sideLobeX, h * 0.12, 10, w * 0.26, [
          [0, "rgba(210, 226, 255, " + cloudLobeAlpha.toFixed(4) + ")"],
          [0.52, "rgba(146, 180, 242, " + (cloudLobeAlpha * 0.38).toFixed(4) + ")"],
          [1, "rgba(92, 126, 194, 0)"],
        ]);

        // 25% Midpoint-Displacement Fractal Bolt Channel (depth=5 -> 33 points, razor-fine core <= 1.5px)
        var driftSign = detNoise(boltSeed + 2.1) > 0.5 ? 1 : -1;
        var endX = anchorX + driftSign * w * (0.03 + detNoise(boltSeed + 2.4) * 0.045);
        var totalDrop = h * (0.34 + detNoise(boltSeed + 2.7) * 0.13);
        var fractalPts = midpointDisplaceBolt(
          anchorX,
          0,
          endX,
          totalDrop,
          5,
          w * 0.032,
          boltSeed + 7.3
        );

        var strokeFractalChannel = function (pathPts, coreW, haloW, gain) {
          if (!pathPts || pathPts.length < 2) return;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          // Soft translucent blue-silver outer atmospheric halo
          ctx.strokeStyle =
            "rgba(156, 194, 255, " +
            Math.min(0.24, 0.21 * lStrike * intensity * gain).toFixed(4) +
            ")";
          ctx.lineWidth = haloW;
          ctx.beginPath();
          ctx.moveTo(pathPts[0].x, pathPts[0].y);
          for (var hi = 1; hi < pathPts.length; hi++) ctx.lineTo(pathPts[hi].x, pathPts[hi].y);
          ctx.stroke();

          // Inner silver-blue corona
          ctx.strokeStyle =
            "rgba(206, 228, 255, " +
            Math.min(0.42, 0.36 * lStrike * intensity * gain).toFixed(4) +
            ")";
          ctx.lineWidth = Math.max(coreW * 1.9, haloW * 0.38);
          ctx.beginPath();
          ctx.moveTo(pathPts[0].x, pathPts[0].y);
          for (var mi = 1; mi < pathPts.length; mi++) ctx.lineTo(pathPts[mi].x, pathPts[mi].y);
          ctx.stroke();

          // Razor-fine electric-white core (strictly <= 1.5px)
          ctx.strokeStyle =
            "rgba(250, 252, 255, " +
            Math.min(0.92, 0.88 * lStrike * intensity * gain).toFixed(4) +
            ")";
          ctx.lineWidth = Math.min(1.5, coreW);
          ctx.beginPath();
          ctx.moveTo(pathPts[0].x, pathPts[0].y);
          for (var ci = 1; ci < pathPts.length; ci++) ctx.lineTo(pathPts[ci].x, pathPts[ci].y);
          ctx.stroke();
        };

        strokeFractalChannel(fractalPts, 1.35, 8.5, 1.0);

        // 3 natural tapering capillary side branches (midpoint-displaced depth=3)
        var lastIdx = fractalPts.length - 1;
        var branchDefs = [
          { frac: 0.24, sign: driftSign, wf: 0.095, hf: 0.125, core: 0.85, halo: 4.4, gain: 0.64 },
          { frac: 0.48, sign: -driftSign, wf: 0.082, hf: 0.110, core: 0.72, halo: 3.6, gain: 0.50 },
          { frac: 0.68, sign: driftSign, wf: 0.062, hf: 0.085, core: 0.60, halo: 2.8, gain: 0.36 },
        ];
        for (var bi = 0; bi < branchDefs.length; bi++) {
          var bd = branchDefs[bi];
          var bIdx = Math.max(1, Math.min(lastIdx - 1, Math.floor(lastIdx * bd.frac)));
          var originPt = fractalPts[bIdx];
          var bPts = midpointDisplaceBolt(
            originPt.x,
            originPt.y,
            originPt.x + bd.sign * w * (bd.wf * (0.85 + detNoise(boltSeed + bi * 11.7) * 0.3)),
            originPt.y + h * (bd.hf * (0.85 + detNoise(boltSeed + bi * 15.3) * 0.3)),
            3,
            w * 0.014,
            boltSeed + 41.0 + bi * 19.7
          );
          strokeFractalChannel(bPts, bd.core, bd.halo, bd.gain);
        }
      }

      // Fine slanting storm rain streaks
      particleCount = Math.max(28, Math.min(80, parseNum(opts.count, 44)));
      ctx.strokeStyle = "rgba(182, 208, 238, " + (0.12 * intensity).toFixed(4) + ")";
      ctx.lineWidth = 0.95;
      for (var lst = 0; lst < particleCount; lst++) {
        var lsn1 = detNoise(lst * 5.91 + 2.7 + seedOffset);
        var lsn2 = detNoise(lst * 7.33 + 6.1 + seedOffset);
        var lsx = posMod(lsn1 * w + time * (52 + lsn2 * 44), w);
        var lsy = posMod(lsn2 * h + time * (165 + lsn1 * 105), h);
        ctx.beginPath();
        ctx.moveTo(lsx, lsy);
        ctx.lineTo(lsx + 6, lsy + 16 + lsn2 * 10);
        ctx.stroke();
      }
      particleCount += lMistBands;
    } else if (resolvedMood === "archival") {
      // Warm museum overhead spotlight + slow delicate archival dust
      var spotX = w * (0.5 + Math.sin(time * 0.22 + seedOffset) * 0.08);
      var spotY = h * (0.42 + Math.cos(time * 0.18 + seedOffset) * 0.05);
      safeRadialGlow(ctx, spotX, spotY, 20, w * 0.56, [
        [0, "rgba(255, 236, 198, " + (0.145 * intensity).toFixed(4) + ")"],
        [0.45, "rgba(224, 186, 124, " + (0.055 * intensity).toFixed(4) + ")"],
        [1, "rgba(180, 140, 88, 0)"],
      ]);
      particleCount = Math.max(16, Math.min(54, parseNum(opts.count, 30)));
      for (var a = 0; a < particleCount; a++) {
        var an1 = detNoise(a * 3.73 + 1.9 + seedOffset);
        var an2 = detNoise(a * 6.07 + 4.1 + seedOffset);
        var an3 = detNoise(a * 9.41 + 7.7 + seedOffset);
        var ax = posMod(an1 * w + Math.sin(time * 0.32 + an3 * 6.283) * 26 + 5 * time * (0.4 + an3), w);
        var ay = posMod(an2 * h + Math.cos(time * 0.27 + an1 * 6.283) * 18 - 3.5 * time * (0.4 + an2), h);
        var aTwinkle = 0.35 + 0.65 * Math.sin(time * (0.8 + an2 * 0.9) + an3 * 6.283);
        var aAlpha = (0.06 + an3 * 0.12) * aTwinkle * intensity;
        ctx.fillStyle = "rgba(244, 224, 184, " + aAlpha.toFixed(4) + ")";
        ctx.beginPath();
        ctx.arc(ax, ay, 0.9 + an3 * 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // cosmos: Deep multi-layer parallax starfield + subtle nebula glow
      safeRadialGlow(ctx, w * (0.36 + Math.sin(time * 0.12) * 0.04), h * 0.34, 20, w * 0.45, [
        [0, "rgba(104, 146, 224, " + (0.11 * intensity).toFixed(4) + ")"],
        [0.55, "rgba(72, 92, 168, " + (0.045 * intensity).toFixed(4) + ")"],
        [1, "rgba(28, 38, 72, 0)"],
      ]);
      safeRadialGlow(ctx, w * 0.72, h * 0.66, 20, w * 0.36, [
        [0, "rgba(214, 168, 108, " + (0.075 * intensity).toFixed(4) + ")"],
        [1, "rgba(60, 44, 34, 0)"],
      ]);
      particleCount = Math.max(36, Math.min(120, parseNum(opts.count, 72)));
      for (var c = 0; c < particleCount; c++) {
        var cn1 = detNoise(c * 2.93 + 0.5 + seedOffset);
        var cn2 = detNoise(c * 5.23 + 3.7 + seedOffset);
        var cn3 = detNoise(c * 8.11 + 6.1 + seedOffset);
        var cn4 = detNoise(c * 12.47 + 9.3 + seedOffset);
        var layer = 0.25 + cn3 * 0.95;
        var cx = posMod(cn1 * w - 4.5 * layer * time, w);
        var cy = posMod(cn2 * h + 1.2 * layer * time, h);
        var cTwinkle = 0.45 + 0.55 * Math.sin(time * (1.4 + cn4 * 2.2) + cn1 * 6.283);
        var cAlpha = (0.18 + cn3 * 0.56) * cTwinkle * intensity;
        var cRad = 0.7 + cn4 * 1.9 * layer;
        ctx.fillStyle = cn4 > 0.75
          ? "rgba(255, 228, 178, " + cAlpha.toFixed(4) + ")"
          : cn4 < 0.25
            ? "rgba(176, 208, 255, " + cAlpha.toFixed(4) + ")"
            : "rgba(240, 244, 255, " + cAlpha.toFixed(4) + ")";
        ctx.beginPath();
        ctx.arc(cx, cy, cRad, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (typeof ctx.restore === "function") ctx.restore();
    return { mood: resolvedMood, particleCount: particleCount, t: Number(time.toFixed(4)) };
  }

  /* --------------------------------------------------------------------------
   * 4. SVG Path Drawing Helper (stroke-dasharray/dashoffset + glowing tip)
   * -------------------------------------------------------------------------- */
  function drawSvgPath(pathEl, progress, options) {
    var p = clamp01(progress);
    var opts = options && typeof options === "object" ? options : {};
    if (!pathEl) {
      return { length: 0, offset: 0, progress: p, point: null };
    }

    var len = 0;
    if (typeof pathEl.getTotalLength === "function") {
      try {
        len = Number(pathEl.getTotalLength());
      } catch (_e) {
        len = 0;
      }
    }
    if (!Number.isFinite(len) || len <= 0) {
      var attrLen = pathEl.getAttribute ? pathEl.getAttribute("data-path-length") : null;
      len = parseNum(opts.length, parseNum(opts.fallbackLength, parseNum(attrLen, 1000)));
    }

    var offset = len * (1 - p);
    if (pathEl.style) {
      pathEl.style.strokeDasharray = len.toFixed(2) + " " + len.toFixed(2);
      pathEl.style.strokeDashoffset = offset.toFixed(2);
    } else if (typeof pathEl.setAttribute === "function") {
      pathEl.setAttribute("stroke-dasharray", len.toFixed(2));
      pathEl.setAttribute("stroke-dashoffset", offset.toFixed(2));
    }

    var point = null;
    if (typeof pathEl.getPointAtLength === "function") {
      try {
        var pt = pathEl.getPointAtLength(len * p);
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          point = { x: Number(pt.x), y: Number(pt.y) };
        }
      } catch (_e2) {
        point = null;
      }
    }

    var tipOpacity = p <= 0.002 ? 0 : smoothstep(0.0, 0.06, p) * (opts.keepTipAtEnd === false ? (1 - smoothstep(0.95, 1.0, p)) : 1);
    var tipEls = [];
    if (opts.tipEl) tipEls.push(opts.tipEl);
    if (opts.haloEl) tipEls.push(opts.haloEl);

    for (var i = 0; i < tipEls.length; i++) {
      var tel = tipEls[i];
      if (!tel) continue;
      if (point && typeof tel.setAttribute === "function") {
        var tag = String(tel.tagName || "").toLowerCase();
        if (tag === "circle" || tag === "ellipse") {
          tel.setAttribute("cx", point.x.toFixed(2));
          tel.setAttribute("cy", point.y.toFixed(2));
        } else {
          tel.setAttribute("transform", "translate(" + point.x.toFixed(2) + ", " + point.y.toFixed(2) + ")");
        }
      }
      if (tel.style) {
        tel.style.opacity = tipOpacity.toFixed(4);
      }
    }

    return {
      length: Number(len.toFixed(2)),
      offset: Number(offset.toFixed(2)),
      progress: Number(p.toFixed(6)),
      point: point,
    };
  }

  /* --------------------------------------------------------------------------
   * 5. Motion Engine v6.1 — 5 Broadcast Theme Palettes & Expose window.CinemaV6
   * -------------------------------------------------------------------------- */
  var BROADCAST_THEMES = {
    gold_obsidian: {
      id: "gold_obsidian",
      nameTr: "Antik Altın & Obsidyen",
      bg: "#080B11",
      surface: "#121824",
      accent: "#D9A043",
      accent2: "#F5CD78",
      paper: "#1A1510",
      ink: "#F4EEE1",
      muted: "#9E9484",
      glow: "#E8B85C",
    },
    terracotta_sand: {
      id: "terracotta_sand",
      nameTr: "Kızıl Terracotta & Kumtaşı",
      bg: "#120B09",
      surface: "#211511",
      accent: "#C95D3A",
      accent2: "#E9A678",
      paper: "#261A14",
      ink: "#F6ECE2",
      muted: "#B29A8C",
      glow: "#E07A52",
    },
    slate_silver: {
      id: "slate_silver",
      nameTr: "Soğuk Arduvaz & Gümüş",
      bg: "#0A0F16",
      surface: "#151E2B",
      accent: "#8FA8C8",
      accent2: "#C8D8EC",
      paper: "#1A222E",
      ink: "#EEF3F9",
      muted: "#8E9CAE",
      glow: "#A9C2E0",
    },
    emerald_papyrus: {
      id: "emerald_papyrus",
      nameTr: "Zümrüt & Papirüs",
      bg: "#081210",
      surface: "#11221E",
      accent: "#2E9E7A",
      accent2: "#7AD4B4",
      paper: "#1B231D",
      ink: "#EEF5F0",
      muted: "#8FA89D",
      glow: "#49BA94",
    },
    royal_copper: {
      id: "royal_copper",
      nameTr: "Kraliyet Laciverti & Bakır",
      bg: "#0A0E1B",
      surface: "#141B30",
      accent: "#C87643",
      accent2: "#E8A87C",
      paper: "#1C1924",
      ink: "#F4EFE6",
      muted: "#9A98AC",
      glow: "#DC8D59",
    },
  };

  function getTheme(themeId) {
    var key = String(themeId || "gold_obsidian").trim().toLowerCase();
    return BROADCAST_THEMES[key] || BROADCAST_THEMES.gold_obsidian;
  }

  function applyTheme(themeIdOrObj) {
    var pal =
      themeIdOrObj && typeof themeIdOrObj === "object" && themeIdOrObj.bg
        ? themeIdOrObj
        : getTheme(themeIdOrObj);
    if (typeof document !== "undefined" && document.documentElement && document.documentElement.style) {
      var st = document.documentElement.style;
      st.setProperty("--theme-bg", pal.bg);
      st.setProperty("--theme-surface", pal.surface);
      st.setProperty("--theme-accent", pal.accent);
      st.setProperty("--theme-accent-2", pal.accent2);
      st.setProperty("--theme-paper", pal.paper);
      st.setProperty("--theme-ink", pal.ink);
      st.setProperty("--theme-muted", pal.muted);
      st.setProperty("--theme-glow", pal.glow);
      st.setProperty("--cv5-bg-obsidian", pal.bg);
      st.setProperty("--cv5-bg-slate", pal.surface);
      st.setProperty("--cv5-bg-parchment", pal.paper);
      st.setProperty("--cv5-accent", pal.accent);
      st.setProperty("--cv5-accent-bright", pal.accent2);
      st.setProperty("--cv5-ink-primary", pal.ink);
      st.setProperty("--cv5-ink-muted", pal.muted);
    }
    return pal;
  }

  var CinemaV6 = {
    version: "6.0.0",
    engineRelease: "6.1.0",
    v5Version: "5.0.0",
    themes: BROADCAST_THEMES,
    getTheme: getTheme,
    applyTheme: applyTheme,
    clamp01: clamp01,
    lerp: lerp,
    smoothstep: smoothstep,
    easeInOutSine: easeInOutSine,
    easeOutExpo: easeOutExpo,
    easeInOutCubic: easeInOutCubic,
    springOut: springOut,
    beat: beat,
    countUp: countUp,
    formatNumber: formatNumber,
    detNoise: detNoise,
    seededRng: seededRng,
    camera3D: camera3D,
    renderAtmosphere: renderAtmosphere,
    resolveMood: resolveMood,
    drawSvgPath: drawSvgPath,
  };
  window.CinemaV6 = CinemaV6;

  /* --------------------------------------------------------------------------
   * 6. Cinema v5/v6.1 Optical, Parallax & Dust Frame Driver
   *    v4.9.8: Strictly 0px Razor-Sharp Broadcast Focus — ZERO blur on foreground,
   *    text, cards, or graphics across all timestamps (`fg` and `all` = 0px).
   * -------------------------------------------------------------------------- */
  function computeRackBlur(mode, p, maxBlur) {
    var m = String(mode || "").trim().toLowerCase();
    if (m === "fg" || m === "all" || m === "in" || m.indexOf("focus-at:") === 0) {
      return 0;
    }
    // v4.9.8: Never blur cards/text/scene layers during playback
    return 0;
  }

  function drawDeterministicDust(canvas, t, duration) {
    if (!canvas || typeof canvas.getContext !== "function") return;
    var ctx = canvas.getContext("2d");
    if (!ctx) return;

    var w = parseNum(canvas.width, 1920);
    var h = parseNum(canvas.height, 1080);
    ctx.clearRect(0, 0, w, h);

    var count = Math.max(12, Math.min(64, parseNum(canvas.getAttribute("data-dust-count"), 34)));
    var p = clamp01(t / Math.max(0.5, duration));
    var masterFade = smoothstep(0.0, 0.14, p) * (1 - 0.35 * smoothstep(0.86, 1.0, p));

    ctx.save();
    for (var i = 0; i < count; i++) {
      var n1 = detNoise(i * 3.17 + 1.1);
      var n2 = detNoise(i * 5.41 + 2.3);
      var n3 = detNoise(i * 7.83 + 4.7);
      var n4 = detNoise(i * 11.13 + 8.9);

      var depth = 0.35 + n3 * 0.85;
      var x0 = n1 * w;
      var y0 = n2 * h;
      var vx = (0.35 + n4 * 0.65) * 14 * depth;
      var vy = -(6 + n3 * 12) * depth;

      var x = posMod(x0 + vx * t + Math.sin(t * 0.55 + n4 * 6.28318) * (14 * depth), w);
      var y = posMod(y0 + vy * t + Math.cos(t * 0.42 + n1 * 6.28318) * (8 * depth), h);

      var twinkle = 0.45 + 0.55 * Math.sin(t * (1.2 + n2 * 1.4) + n4 * 6.28318);
      var alpha = (0.06 + n3 * 0.14) * twinkle * masterFade;
      var radius = (1.1 + n4 * 2.4) * depth;

      ctx.fillStyle = n1 > 0.35
        ? "rgba(245, 214, 150, " + alpha.toFixed(4) + ")"
        : "rgba(232, 236, 244, " + (alpha * 0.82).toFixed(4) + ")";
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function applyCinemaV5Frame(t, duration) {
    var dur = Math.max(0.5, parseNum(duration, lastKnownDuration));
    lastKnownDuration = dur;
    var time = Math.max(0, parseNum(t, 0));
    var p = clamp01(time / dur);
    var smoothP = smoothstep(0, 1, p);
    var sineP = easeInOutSine(p);
    var camBlend = lerp(smoothP, sineP, 0.5);

    var stage = typeof document !== "undefined"
      ? (document.querySelector(".cv5-stage") || document.documentElement)
      : null;

    var panX = stage && stage.getAttribute ? parseNum(stage.getAttribute("data-cam-pan-x"), 64) : 64;
    var panY = stage && stage.getAttribute ? parseNum(stage.getAttribute("data-cam-y") || stage.getAttribute("data-cam-pan-y"), 18) : 18;
    var zoomDelta = stage && stage.getAttribute ? parseNum(stage.getAttribute("data-cam-zoom"), 0.045) : 0.045;

    var camX = lerp(-panX * 0.5, panX * 0.5, camBlend);
    var camY = lerp(panY * 0.5, -panY * 0.5, camBlend);
    var camZoom = 1 + zoomDelta * camBlend;

    var bgBlurGlobal = computeRackBlur("bg", p, 4.6);
    var fgBlurGlobal = computeRackBlur("fg", p, 3.8);
    var lightX = lerp(-140, 180, sineP);
    var lightOpacity = 0.16 + 0.12 * Math.sin(p * Math.PI);

    if (typeof document !== "undefined" && document.documentElement && document.documentElement.style) {
      var rootStyle = document.documentElement.style;
      rootStyle.setProperty("--cv5-p", p.toFixed(6));
      rootStyle.setProperty("--cv5-t", time.toFixed(4));
      rootStyle.setProperty("--cv5-ease", camBlend.toFixed(6));
      rootStyle.setProperty("--cv5-cam-x", camX.toFixed(3) + "px");
      rootStyle.setProperty("--cv5-cam-y", camY.toFixed(3) + "px");
      rootStyle.setProperty("--cv5-cam-scale", camZoom.toFixed(5));
      rootStyle.setProperty("--cv5-rack-bg-blur", bgBlurGlobal.toFixed(3) + "px");
      rootStyle.setProperty("--cv5-rack-fg-blur", fgBlurGlobal.toFixed(3) + "px");
      rootStyle.setProperty("--cv5-light-x", lightX.toFixed(3) + "px");
      rootStyle.setProperty("--cv5-light-opacity", lightOpacity.toFixed(4));
    }

    if (stage && stage !== document.documentElement && stage.style) {
      stage.style.setProperty("--cv5-p", p.toFixed(6));
      stage.style.setProperty("--cv5-t", time.toFixed(4));
      stage.style.setProperty("--cv5-ease", camBlend.toFixed(6));
      stage.style.setProperty("--cv5-cam-x", camX.toFixed(3) + "px");
      stage.style.setProperty("--cv5-cam-y", camY.toFixed(3) + "px");
      stage.style.setProperty("--cv5-cam-scale", camZoom.toFixed(5));
      stage.style.setProperty("--cv5-rack-bg-blur", bgBlurGlobal.toFixed(3) + "px");
      stage.style.setProperty("--cv5-rack-fg-blur", fgBlurGlobal.toFixed(3) + "px");
      stage.style.setProperty("--cv5-light-x", lightX.toFixed(3) + "px");
      stage.style.setProperty("--cv5-light-opacity", lightOpacity.toFixed(4));
    }

    var layerCount = 0;
    var rackCount = 0;

    if (typeof document !== "undefined" && document.querySelectorAll) {
      // 1. 2.5D Parallax Layers ([data-depth])
      var depthNodes = document.querySelectorAll("[data-depth]");
      layerCount = depthNodes.length;
      for (var i = 0; i < depthNodes.length; i++) {
        var el = depthNodes[i];
        var depth = Math.max(0, Math.min(1.5, parseNum(el.getAttribute("data-depth"), 0.5)));
        var dirAttr = String(el.getAttribute("data-parallax-dir") || "normal").toLowerCase();
        var sign = dirAttr === "reverse" ? -1 : 1;
        var tx = camX * depth * 1.45 * sign;
        var ty = camY * depth * 1.15 * sign;
        var sc = 1 + (camZoom - 1) * (0.45 + depth * 0.85);
        el.style.transform =
          "translate3d(" + tx.toFixed(3) + "px, " + ty.toFixed(3) + "px, 0) scale(" + sc.toFixed(5) + ")";
      }

      // 2. Optical Rack-Focus ([data-rack-focus], .cv5-rack-bg, .cv5-rack-fg)
      var rackNodes = document.querySelectorAll("[data-rack-focus], .cv5-rack-bg, .cv5-rack-fg");
      rackCount = rackNodes.length;
      for (var r = 0; r < rackNodes.length; r++) {
        var rel = rackNodes[r];
        var mode = rel.getAttribute("data-rack-focus");
        if (!mode) {
          var cls = typeof rel.className === "string" ? rel.className : "";
          if (cls.indexOf("cv5-rack-bg") >= 0) mode = "bg";
          else if (cls.indexOf("cv5-rack-fg") >= 0) mode = "fg";
          else mode = "bg";
        }
        var maxBlur = rel.getAttribute("data-rack-max-blur");
        var blurPx = computeRackBlur(mode, p, maxBlur);
        var baseFilter = String(rel.getAttribute("data-base-filter") || "").trim();
        if (blurPx > 0.001) {
          var blurStr = "blur(" + blurPx.toFixed(3) + "px)";
          rel.style.filter = baseFilter ? baseFilter + " " + blurStr : blurStr;
        } else {
          rel.style.filter = baseFilter || "none";
        }
      }

      // 3. Volumetric Light Shafts (.cv5-light-shaft)
      var shafts = document.querySelectorAll(".cv5-light-shaft");
      for (var s = 0; s < shafts.length; s++) {
        var shaft = shafts[s];
        var offsetMul = 1 + s * 0.25;
        var sx = lightX * offsetMul;
        var rot = -18 + Math.sin(p * Math.PI) * 2.4;
        shaft.style.transform = "translate3d(" + sx.toFixed(3) + "px, 0, 0) rotate(" + rot.toFixed(3) + "deg)";
        shaft.style.opacity = lightOpacity.toFixed(4);
      }

      // 4. Deterministic Atmospheric Dust Canvases (.cv5-dust-canvas)
      var dustCanvases = document.querySelectorAll(".cv5-dust-canvas");
      for (var d = 0; d < dustCanvases.length; d++) {
        var dc = dustCanvases[d];
        var moodAttr = dc.getAttribute ? dc.getAttribute("data-cv6-mood") : null;
        if (moodAttr) {
          renderAtmosphere(dc, time, moodAttr, { intensity: parseNum(dc.getAttribute("data-cv6-intensity"), 0.85) });
        } else {
          drawDeterministicDust(dc, time, dur);
        }
      }

      // 5. Declarative CinemaV6 Atmosphere Canvases (.cv6-atmosphere-canvas[data-cv6-mood])
      var atmoCanvases = document.querySelectorAll(".cv6-atmosphere-canvas[data-cv6-mood]");
      for (var ac = 0; ac < atmoCanvases.length; ac++) {
        var acEl = atmoCanvases[ac];
        renderAtmosphere(acEl, time, acEl.getAttribute("data-cv6-mood"), {
          intensity: parseNum(acEl.getAttribute("data-cv6-intensity"), 0.9),
        });
      }
    }

    activeTickCounter += 1;

    return {
      t: Number(time.toFixed(4)),
      duration: Number(dur.toFixed(4)),
      progress: Number(p.toFixed(6)),
      camX: Number(camX.toFixed(3)),
      camY: Number(camY.toFixed(3)),
      camZoom: Number(camZoom.toFixed(5)),
      rackBgBlur: Number(bgBlurGlobal.toFixed(3)),
      rackFgBlur: Number(fgBlurGlobal.toFixed(3)),
      layerCount: layerCount,
      rackCount: rackCount,
    };
  }

  function stopLivePreview() {
    manualClockActive = true;
    if (liveRafId && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(liveRafId);
      liveRafId = 0;
    }
  }

  // Public deterministic Cinema v5/v6 clock API
  window.__CINEMA_V5_TICK = function (t, duration) {
    stopLivePreview();
    return applyCinemaV5Frame(t, duration);
  };
  CinemaV6.tick = window.__CINEMA_V5_TICK;

  // Wrap any setTime function idempotently (works whether runtime loads BEFORE or AFTER scene <script>)
  function wrapSetTimeFn(fn) {
    if (typeof fn !== "function") return null;
    if (fn.__cv5Wrapped) return fn;
    var wrapped = function (t, duration) {
      stopLivePreview();
      if (Number.isFinite(Number(duration)) && Number(duration) > 0) {
        lastKnownDuration = Number(duration);
      }
      var beforeCount = activeTickCounter;
      var res = fn.apply(this, arguments);
      if (activeTickCounter === beforeCount) {
        applyCinemaV5Frame(t, duration);
      }
      return res;
    };
    wrapped.__cv5Wrapped = true;
    return wrapped;
  }

  var fallbackSetTime = function (t, duration) {
    stopLivePreview();
    return applyCinemaV5Frame(t, duration);
  };
  fallbackSetTime.__cv5Wrapped = true;

  var currentSetTime = typeof window.setTime === "function" ? wrapSetTimeFn(window.setTime) : fallbackSetTime;

  function installSetTimeInterceptor() {
    try {
      var desc = Object.getOwnPropertyDescriptor(window, "setTime");
      if (!desc || desc.configurable) {
        Object.defineProperty(window, "setTime", {
          configurable: true,
          enumerable: true,
          get: function () {
            return currentSetTime;
          },
          set: function (nextFn) {
            currentSetTime = typeof nextFn === "function" ? wrapSetTimeFn(nextFn) : fallbackSetTime;
          },
        });
        return;
      }
    } catch (_e) {
      // Fallback for non-configurable host environments
    }
    window.setTime = currentSetTime;
  }

  function bindSetTimeHook() {
    if (typeof window.setTime === "function" && !window.setTime.__cv5Wrapped) {
      window.setTime = wrapSetTimeFn(window.setTime);
    }
  }

  installSetTimeInterceptor();

  // Backwards-compatible alias for window.__renderAt(t, duration)
  if (typeof window.__renderAt !== "function") {
    window.__renderAt = function (t, duration) {
      return window.setTime(t, duration);
    };
  }

  function maybeStartLivePreview() {
    var isHeadless = Boolean(
      window.__CV5_HEADLESS__ ||
      window.__MOTION_DATA__ ||
      (typeof navigator !== "undefined" && navigator && navigator.webdriver)
    );
    if (isHeadless || manualClockActive || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    var stage = typeof document !== "undefined" ? document.querySelector(".cv5-stage") : null;
    if (!stage) return;
    var previewDur = parseNum(stage.getAttribute("data-duration"), 6.0);
    livePreviewStartMs = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();

    function step(nowMs) {
      if (manualClockActive) {
        liveRafId = 0;
        return;
      }
      var elapsed = Math.max(0, (nowMs - livePreviewStartMs) / 1000);
      var loopedT = elapsed % previewDur;
      applyCinemaV5Frame(loopedT, previewDur);
      liveRafId = window.requestAnimationFrame(step);
    }
    liveRafId = window.requestAnimationFrame(step);
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("DOMContentLoaded", function () {
      bindSetTimeHook();
      applyCinemaV5Frame(0, 6.0);
    });
    window.addEventListener("load", function () {
      bindSetTimeHook();
      maybeStartLivePreview();
    });
  }
})();
