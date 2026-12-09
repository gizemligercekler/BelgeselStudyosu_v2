/* ============================================================================
 * Belgesel Stüdyosu — Cinema v5 Deterministic Optical & Depth Runtime (v5.0.0)
 * Purely deterministic clock (zero random jitter, zero interval timers),
 * 100% frame-accurate via window.__CINEMA_V5_TICK(t, duration) hooked cleanly
 * into window.setTime(t, d).
 * ============================================================================ */
(function () {
  if (typeof window === "undefined") return;
  if (window.__CINEMA_V5_RUNTIME_INSTALLED__) return;
  window.__CINEMA_V5_RUNTIME_INSTALLED__ = true;
  window.__CINEMA_V5_VERSION = "5.0.0";

  var liveRafId = 0;
  var manualClockActive = false;
  var livePreviewStartMs = 0;

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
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

  function posMod(v, m) {
    return ((v % m) + m) % m;
  }

  /* Pure deterministic trigonometric hash (0..1) — zero non-deterministic RNG */
  function detNoise(seed) {
    var s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
    return s - Math.floor(s);
  }

  function parseNum(raw, fallback) {
    if (raw === null || raw === undefined || raw === "") return fallback;
    var n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  function computeRackBlur(mode, p, maxBlur) {
    var m = String(mode || "").trim().toLowerCase();
    var peak = Math.max(0.5, Math.min(18, parseNum(maxBlur, 4.6)));

    if (m === "bg" || m === "out") {
      // Starts nearly crisp (0.4px), smoothly softens into optical bokeh as focus shifts forward
      return lerp(0.4, peak, smoothstep(0.06, 0.78, p));
    }
    if (m === "fg" || m === "in") {
      // Starts slightly soft (peak), pulls sharply into focus (0.0px) by mid-shot, slight ease at very end
      var pullIn = lerp(peak, 0, smoothstep(0.02, 0.42, p));
      var tailSoft = p > 0.88 ? lerp(0, peak * 0.22, smoothstep(0.88, 1.0, p)) : 0;
      return Math.max(0, pullIn + tailSoft);
    }
    if (m.indexOf("focus-at:") === 0) {
      var targetP = clamp01(parseNum(m.slice(9), 0.5));
      var dist = Math.abs(p - targetP);
      return lerp(0, peak, smoothstep(0.04, 0.48, dist));
    }
    // Default gentle optical breathing rack
    return lerp(0.25, peak * 0.72, easeInOutSine(p));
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
    var dur = Math.max(0.5, parseNum(duration, 6.0));
    var time = Math.max(0, parseNum(t, 0));
    var p = clamp01(time / dur);
    var smoothP = smoothstep(0, 1, p);
    var sineP = easeInOutSine(p);
    var camBlend = lerp(smoothP, sineP, 0.5);

    var stage = typeof document !== "undefined"
      ? (document.querySelector(".cv5-stage") || document.documentElement)
      : null;

    var panX = stage && stage.getAttribute ? parseNum(stage.getAttribute("data-cam-pan-x"), 64) : 64;
    var panY = stage && stage.getAttribute ? parseNum(stage.getAttribute("data-cam-pan-y"), 18) : 18;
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
        drawDeterministicDust(dustCanvases[d], time, dur);
      }
    }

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

  // Public deterministic Cinema v5 clock API
  window.__CINEMA_V5_TICK = function (t, duration) {
    stopLivePreview();
    return applyCinemaV5Frame(t, duration);
  };

  // Idempotently hook into window.setTime(t, duration) so headless render_motion.py drives both scene & Cinema v5
  function bindSetTimeHook() {
    if (typeof window.setTime === "function") {
      if (window.setTime.__cv5Wrapped) return;
      var originalSetTime = window.setTime;
      var wrapped = function (t, duration) {
        stopLivePreview();
        var res = originalSetTime.apply(this, arguments);
        applyCinemaV5Frame(t, duration);
        return res;
      };
      wrapped.__cv5Wrapped = true;
      window.setTime = wrapped;
    } else {
      var fallbackSetTime = function (t, duration) {
        stopLivePreview();
        return applyCinemaV5Frame(t, duration);
      };
      fallbackSetTime.__cv5Wrapped = true;
      window.setTime = fallbackSetTime;
    }
  }

  function maybeStartLivePreview() {
    // Never run requestAnimationFrame under Playwright/headless or when motion-engine virtual clock is present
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
      if (typeof window.setTime === "function" && window.setTime.__cv5Wrapped) {
        // Call without triggering stopLivePreview on self-preview
        applyCinemaV5Frame(loopedT, previewDur);
      } else {
        applyCinemaV5Frame(loopedT, previewDur);
      }
      liveRafId = window.requestAnimationFrame(step);
    }
    liveRafId = window.requestAnimationFrame(step);
  }

  bindSetTimeHook();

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
