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
   * 2. CinemaV6 3D Camera Rig (perspective(1400px), C1 smooth cosine/sine curves)
   *    Presets: dolly_push | orbital_drift | aerial_tilt | doc_sweep | dramatic_reveal
   * -------------------------------------------------------------------------- */
  function camera3D(el, t, preset, intensity, duration) {
    var time = Math.max(0, parseNum(t, 0));
    var dur = Math.max(1.0, parseNum(duration, lastKnownDuration));
    var p = clamp01(time / dur);
    var c1 = easeInOutSine(p);
    var cubic = easeInOutCubic(p);
    var amp = Math.max(0, Math.min(2.5, parseNum(intensity, 1.0)));
    var mode = String(preset || "dolly_push").trim().toLowerCase();

    // Continuous subtle micro-breathing so screen never appears frozen at any timestamp
    var breatheX = Math.sin(time * 0.42) * 3.5 * amp;
    var breatheY = Math.cos(time * 0.34) * 2.4 * amp;
    var breatheRotY = Math.sin(time * 0.38) * 0.28 * amp;
    var breatheRotX = Math.cos(time * 0.31) * 0.22 * amp;

    var tx = 0;
    var ty = 0;
    var tz = 0;
    var rx = 0;
    var ry = 0;
    var rz = 0;
    var sc = 1.04;

    if (mode === "orbital_drift") {
      tx = lerp(-28, 28, c1) * amp + breatheX;
      ty = Math.sin(p * Math.PI) * -12 * amp + breatheY;
      tz = lerp(0, 32, c1) * amp;
      rx = (1.1 - 1.9 * c1) * amp + breatheRotX;
      ry = lerp(-2.6, 2.6, c1) * amp + breatheRotY;
      rz = Math.sin(p * Math.PI) * 0.45 * amp;
      sc = 1.055 + 0.045 * c1 * amp;
    } else if (mode === "aerial_tilt") {
      tx = lerp(-20, 24, c1) * amp + breatheX;
      ty = lerp(22, -20, cubic) * amp + breatheY;
      tz = lerp(8, 44, c1) * amp;
      rx = lerp(3.4, 0.7, cubic) * amp + breatheRotX;
      ry = lerp(-1.4, 1.8, c1) * amp + breatheRotY;
      rz = lerp(-0.35, 0.3, c1) * amp;
      sc = 1.07 + 0.055 * c1 * amp;
    } else if (mode === "doc_sweep") {
      tx = lerp(-34, 34, cubic) * amp + breatheX * 0.7;
      ty = lerp(16, -24, c1) * amp + breatheY * 0.7;
      tz = lerp(6, 36, c1) * amp;
      rx = lerp(5.4, 2.8, c1) * amp + breatheRotX * 0.8;
      ry = lerp(-3.6, 2.6, cubic) * amp + breatheRotY * 0.8;
      rz = lerp(-0.85, 0.55, c1) * amp;
      sc = 1.045 + 0.055 * c1 * amp;
    } else if (mode === "dramatic_reveal") {
      var act1 = easeOutExpo(clamp01(p / 0.34));
      var act3 = smoothstep(0.68, 1.0, p);
      tx = lerp(26, -16, c1) * amp + breatheX;
      ty = lerp(18, -10, act1) * amp + breatheY;
      tz = (lerp(-24, 28, act1) + act3 * 22) * amp;
      rx = lerp(2.8, 0.4, act1) * amp + breatheRotX;
      ry = lerp(2.4, -1.5, c1) * amp + breatheRotY;
      rz = lerp(0.55, -0.25, c1) * amp;
      sc = 1.045 + (0.045 * act1 + 0.035 * act3) * amp;
    } else {
      // dolly_push (default)
      tx = lerp(-16, 18, c1) * amp + breatheX;
      ty = lerp(10, -10, c1) * amp + breatheY;
      tz = lerp(0, 48, cubic) * amp;
      rx = lerp(1.2, -0.5, c1) * amp + breatheRotX;
      ry = lerp(-1.3, 1.4, c1) * amp + breatheRotY;
      rz = lerp(-0.22, 0.24, c1) * amp;
      sc = 1.04 + 0.068 * cubic * amp;
    }

    var transform =
      "perspective(1400px) " +
      "translate3d(" + tx.toFixed(3) + "px, " + ty.toFixed(3) + "px, " + tz.toFixed(3) + "px) " +
      "rotateX(" + rx.toFixed(3) + "deg) " +
      "rotateY(" + ry.toFixed(3) + "deg) " +
      "rotateZ(" + rz.toFixed(3) + "deg) " +
      "scale(" + sc.toFixed(5) + ")";

    if (el && el.style) {
      el.style.transform = transform;
    }

    return {
      preset: mode,
      transform: transform,
      tx: Number(tx.toFixed(3)),
      ty: Number(ty.toFixed(3)),
      tz: Number(tz.toFixed(3)),
      rx: Number(rx.toFixed(3)),
      ry: Number(ry.toFixed(3)),
      rz: Number(rz.toFixed(3)),
      scale: Number(sc.toFixed(5)),
    };
  }

  /* --------------------------------------------------------------------------
   * 3. Deterministic Atmosphere & Volumetric Light Engine (purely seeded)
   *    Moods: golden | ember | storm | lightning | archival | cosmos
   * -------------------------------------------------------------------------- */
  function resolveMood(hint) {
    var raw = String(hint || "").trim().toLowerCase();
    if (!raw) return "golden";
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
    var resolvedMood = resolveMood(mood);
    var time = Math.max(0, parseNum(t, 0));
    if (!canvas || typeof canvas.getContext !== "function") {
      return { mood: resolvedMood, particleCount: 0, t: time };
    }
    var ctx = canvas.getContext("2d");
    if (!ctx) return { mood: resolvedMood, particleCount: 0, t: time };

    var opts = options && typeof options === "object" ? options : {};
    var w = parseNum(canvas.width, 1920);
    var h = parseNum(canvas.height, 1080);
    var intensity = Math.max(0.15, Math.min(2.0, parseNum(opts.intensity, 1.0)));
    var seedOffset = parseNum(opts.seed, 0);

    if (typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, w, h);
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
      // v4.9.5: Dark storm atmosphere + deterministic ~3.2s beat()-timed branched natural sky lightning
      // Strictly localized upper-sky glow (NEVER harsh strobe full-screen white flash!)
      var lCycleSec = 3.2;
      var lTimeShift = time + seedOffset * 0.65;
      var lCycleIdx = Math.floor(lTimeShift / lCycleSec);
      var lCycleT = posMod(lTimeShift, lCycleSec);
      var primaryPulse =
        beat(lCycleT, 0.30, 0.38, "expo") * (1 - beat(lCycleT, 0.40, 0.60, "sine"));
      var restrikePulse =
        beat(lCycleT, 0.52, 0.58, "expo") * (1 - beat(lCycleT, 0.60, 0.78, "sine")) * 0.64;
      var lStrike = clamp01(Math.max(primaryPulse, restrikePulse));

      // Subtle dark storm mist layers
      var lMistBands = 8;
      for (var lm = 0; lm < lMistBands; lm++) {
        var lmn1 = detNoise(lm * 9.37 + 1.9 + seedOffset);
        var lmn2 = detNoise(lm * 13.7 + 4.8 + seedOffset);
        var lmx = posMod(lmn1 * (w + 600) + (34 + lmn2 * 40) * time, w + 600) - 300;
        var lmy = h * (0.18 + lmn2 * 0.56) + Math.sin(time * 0.48 + lm) * 14;
        var lmr = 220 + lmn1 * 230;
        var lmAlpha = (0.042 + lmn2 * 0.04) * intensity;
        safeRadialGlow(ctx, lmx, lmy, 12, lmr, [
          [0, "rgba(138, 168, 212, " + lmAlpha.toFixed(4) + ")"],
          [0.55, "rgba(96, 124, 168, " + (lmAlpha * 0.42).toFixed(4) + ")"],
          [1, "rgba(62, 82, 118, 0)"],
        ]);
      }

      // Deterministic upper-sky localized glow + natural branched lightning bolt
      if (lStrike > 0.015) {
        var boltSeed = lCycleIdx * 17.31 + seedOffset * 3.1;
        var anchorX = w * (0.24 + detNoise(boltSeed + 1.1) * 0.52);
        var glowAlpha = Math.min(0.28, 0.22 * lStrike * intensity);
        safeRadialGlow(ctx, anchorX, h * 0.12, 16, w * 0.46, [
          [0, "rgba(218, 236, 255, " + glowAlpha.toFixed(4) + ")"],
          [0.42, "rgba(150, 192, 245, " + (glowAlpha * 0.45).toFixed(4) + ")"],
          [1, "rgba(96, 134, 196, 0)"],
        ]);

        var pts = [{ x: anchorX, y: 0 }];
        var curX = anchorX;
        var curY = 0;
        var segCount = 7;
        var totalDrop = h * (0.36 + detNoise(boltSeed + 2.7) * 0.14);
        for (var seg = 1; seg <= segCount; seg++) {
          var jitter = (detNoise(boltSeed + seg * 5.13) - 0.5) * (w * 0.055);
          curX += jitter;
          curY = (totalDrop * seg) / segCount;
          pts.push({ x: curX, y: curY });
        }

        // Soft outer lightning halo
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(168, 212, 255, " + Math.min(0.42, 0.36 * lStrike * intensity).toFixed(4) + ")";
        ctx.lineWidth = 7.0;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (var pi = 1; pi < pts.length; pi++) ctx.lineTo(pts[pi].x, pts[pi].y);
        ctx.stroke();

        // Crisp pale silver-white bolt core
        ctx.strokeStyle = "rgba(242, 249, 255, " + Math.min(0.90, 0.85 * lStrike * intensity).toFixed(4) + ")";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (var pj = 1; pj < pts.length; pj++) ctx.lineTo(pts[pj].x, pts[pj].y);
        ctx.stroke();

        // Two natural secondary forks branching from upper/mid trunk
        for (var fk = 0; fk < 2; fk++) {
          var fkIdx = fk === 0 ? 2 : 4;
          var origin = pts[fkIdx];
          var dirSign = fk === 0 ? (detNoise(boltSeed + 31.4) > 0.5 ? 1 : -1) : (detNoise(boltSeed + 41.7) > 0.5 ? -1 : 1);
          var fx1 = origin.x + dirSign * (28 + detNoise(boltSeed + fk * 9.3 + 5.1) * 38);
          var fy1 = origin.y + 34 + detNoise(boltSeed + fk * 9.3 + 7.2) * 32;
          var fx2 = fx1 + dirSign * (22 + detNoise(boltSeed + fk * 9.3 + 11.4) * 34);
          var fy2 = fy1 + 30 + detNoise(boltSeed + fk * 9.3 + 13.8) * 30;
          ctx.strokeStyle = "rgba(218, 238, 255, " + Math.min(0.68, 0.58 * lStrike * intensity).toFixed(4) + ")";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(origin.x, origin.y);
          ctx.lineTo(fx1, fy1);
          ctx.lineTo(fx2, fy2);
          ctx.stroke();
        }
      }

      // Fine slanting storm rain streaks
      particleCount = Math.max(28, Math.min(80, parseNum(opts.count, 44)));
      ctx.strokeStyle = "rgba(182, 208, 238, " + (0.14 * intensity).toFixed(4) + ")";
      ctx.lineWidth = 1.15;
      for (var lst = 0; lst < particleCount; lst++) {
        var lsn1 = detNoise(lst * 5.91 + 2.7 + seedOffset);
        var lsn2 = detNoise(lst * 7.33 + 6.1 + seedOffset);
        var lsx = posMod(lsn1 * w + time * (52 + lsn2 * 44), w);
        var lsy = posMod(lsn2 * h + time * (165 + lsn1 * 105), h);
        ctx.beginPath();
        ctx.moveTo(lsx, lsy);
        ctx.lineTo(lsx + 7, lsy + 18 + lsn2 * 11);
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
   *    v6.1: Crisp 0px Broadcast Opening — ZERO heavy entrance blur on foreground
   *    cards/text; subtle depth-of-field only on deep background after opening.
   * -------------------------------------------------------------------------- */
  function computeRackBlur(mode, p, maxBlur) {
    var m = String(mode || "").trim().toLowerCase();
    var peak = Math.max(0, Math.min(2.2, parseNum(maxBlur, 2.0)));

    if (m === "fg" || m === "in" || m.indexOf("focus-at:") === 0) {
      // v6.1: Razor-sharp 0px foreground from frame 0 (no blurry opening!)
      return 0;
    }
    if (m === "bg" || m === "out") {
      // Crisp 0px at opening (first ~25%), then gentle optical depth softening
      return lerp(0, peak, smoothstep(0.25, 0.88, p));
    }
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
        var blurStr = "blur(" + blurPx.toFixed(3) + "px)";
        rel.style.filter = baseFilter ? baseFilter + " " + blurStr : blurStr;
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
