// =====================================================================
// SyntheticVideo — deterministic synthetic-camera renderer for the
// A-ring imaging experiments (plan P2). Pure functions, UMD (browser
// global `SyntheticVideo`, module.exports for node tests).
//
// Scene: a textured target rectangle (the structure) translates
// horizontally by the given ground-truth displacement series (in px,
// sub-pixel bilinear resampling) over a textured static background.
// Camera motion (handheld shake) is a common-mode translation of the
// whole image: the target and background move together, so a solver
// must estimate the background shift and subtract it.
//
// Tiers:
//   ideal     — the displacement series mapped to pixels (8-bit sensor
//               quantisation only when quantize8 is on, default true)
//   degraded  — degradationPreset(level) scales: motion blur (exposure
//               integration), rolling shutter (per-row sampling time),
//               auto-exposure gain drift, auto-focus defocus blur +
//               magnification drift, compression noise (Gaussian +
//               JPEG-like 8x8 DCT quantisation), handheld camera shake
//               (high-frequency jitter + low-frequency drift) and
//               texture contrast loss.
//
// API:
//   SyntheticVideo.makeTexture(width, height, opts)
//   SyntheticVideo.renderScene(opts) -> {width, height, fps, frames,
//        truth:{displacementPx, displacementMm}, camera:{shakeX, shakeY},
//        meta}
//   SyntheticVideo.degradePreset(level, {fps}) -> degrade object
// =====================================================================
var SyntheticVideo = (function () {
  'use strict';

  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  function gaussFrom(r) {
    var u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Procedural broadband texture in [0,1] (sum of random sinusoids). */
  function makeTexture(width, height, opts) {
    opts = opts || {};
    var r = rng(opts.seed != null ? opts.seed : 1);
    var nWaves = opts.nWaves || 16;
    var fMin = opts.fMin != null ? opts.fMin : 0.035;
    var fMax = opts.fMax != null ? opts.fMax : 0.34;
    var contrast = opts.contrast != null ? opts.contrast : 1;
    var waves = [];
    var ampSum = 0;
    for (var k = 0; k < nWaves; k++) {
      var f = fMin * Math.pow(fMax / fMin, r());
      var ang = r() * Math.PI;
      var amp = 0.35 + 0.65 * r();
      waves.push({
        kx: 2 * Math.PI * f * Math.cos(ang),
        ky: 2 * Math.PI * f * Math.sin(ang),
        amp: amp,
        phase: r() * 2 * Math.PI
      });
      ampSum += amp;
    }
    var out = new Float32Array(width * height);
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        var s = 0;
        for (var w = 0; w < waves.length; w++) {
          var wv = waves[w];
          s += wv.amp * Math.sin(wv.kx * x + wv.ky * y + wv.phase);
        }
        var v = 0.5 + 0.5 * contrast * (s / ampSum);
        out[y * width + x] = v;
      }
    }
    return out;
  }

  function sampleBilinear(tex, w, h, x, y) {
    if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
    if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var x1 = x0 + 1 < w ? x0 + 1 : x0;
    var y1 = y0 + 1 < h ? y0 + 1 : y0;
    var fx = x - x0, fy = y - y0;
    var a = tex[y0 * w + x0] * (1 - fx) + tex[y0 * w + x1] * fx;
    var b = tex[y1 * w + x0] * (1 - fx) + tex[y1 * w + x1] * fx;
    return a * (1 - fy) + b * fy;
  }

  function interpSeries(arr, fps) {
    var n = arr.length;
    return function (t) {
      var idx = t * fps;
      if (idx <= 0) return arr[0];
      if (idx >= n - 1) return arr[n - 1];
      var i0 = Math.floor(idx), f = idx - i0;
      return arr[i0] * (1 - f) + arr[i0 + 1] * f;
    };
  }

  function gaussianBlur(frame, w, h, sigma) {
    if (!(sigma > 0.05)) return frame;
    var radius = Math.max(1, Math.ceil(3 * sigma));
    var kernel = new Float64Array(2 * radius + 1);
    var sum = 0;
    for (var k = -radius; k <= radius; k++) {
      var v = Math.exp(-(k * k) / (2 * sigma * sigma));
      kernel[k + radius] = v; sum += v;
    }
    for (var kk = 0; kk < kernel.length; kk++) kernel[kk] /= sum;
    var tmp = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var s = 0;
        for (var m = -radius; m <= radius; m++) {
          var xx = x + m; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
          s += kernel[m + radius] * frame[y * w + xx];
        }
        tmp[y * w + x] = s;
      }
    }
    var out = new Float32Array(w * h);
    for (var y2 = 0; y2 < h; y2++) {
      for (var x2 = 0; x2 < w; x2++) {
        var s2 = 0;
        for (var m2 = -radius; m2 <= radius; m2++) {
          var yy = y2 + m2; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
          s2 += kernel[m2 + radius] * tmp[yy * w + x2];
        }
        out[y2 * w + x2] = s2;
      }
    }
    return out;
  }

  // Standard JPEG luminance quantisation table (8x8).
  var JPEG_LUMA = [
    16, 11, 10, 16, 24, 40, 51, 61,
    12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77,
    24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101,
    72, 92, 95, 98, 112, 100, 103, 99
  ];

  function dct1d(v, out) {
    for (var k = 0; k < 8; k++) {
      var s = 0;
      for (var n = 0; n < 8; n++) s += v[n] * Math.cos((2 * n + 1) * k * Math.PI / 16);
      out[k] = s * (k === 0 ? Math.SQRT1_2 : 1);
    }
  }
  function idct1d(v, out) {
    for (var n = 0; n < 8; n++) {
      var s = 0;
      for (var k = 0; k < 8; k++) s += (k === 0 ? Math.SQRT1_2 : 1) * v[k] * Math.cos((2 * n + 1) * k * Math.PI / 16);
      out[n] = s / 2;
    }
  }
  function dct2d(block) {
    var tmp = new Float64Array(64), out = new Float64Array(64);
    var rowIn = new Float64Array(8), rowOut = new Float64Array(8);
    for (var y = 0; y < 8; y++) {
      for (var x = 0; x < 8; x++) rowIn[x] = block[y * 8 + x];
      dct1d(rowIn, rowOut);
      for (var x2 = 0; x2 < 8; x2++) tmp[y * 8 + x2] = rowOut[x2];
    }
    for (var x3 = 0; x3 < 8; x3++) {
      for (var y3 = 0; y3 < 8; y3++) rowIn[y3] = tmp[y3 * 8 + x3];
      dct1d(rowIn, rowOut);
      for (var y4 = 0; y4 < 8; y4++) out[y4 * 8 + x3] = rowOut[y4];
    }
    return out;
  }
  function idct2d(b) {
    var tmp = new Float64Array(64), out = new Float64Array(64);
    var rowIn = new Float64Array(8), rowOut = new Float64Array(8);
    for (var x = 0; x < 8; x++) {
      for (var y = 0; y < 8; y++) rowIn[y] = b[y * 8 + x];
      idct1d(rowIn, rowOut);
      for (var y2 = 0; y2 < 8; y2++) tmp[y2 * 8 + x] = rowOut[y2];
    }
    for (var y3 = 0; y3 < 8; y3++) {
      for (var x2 = 0; x2 < 8; x2++) rowIn[x2] = tmp[y3 * 8 + x2];
      idct1d(rowIn, rowOut);
      for (var x3 = 0; x3 < 8; x3++) out[y3 * 8 + x3] = rowOut[x3];
    }
    return out;
  }
  function jpegQuantize(frame, w, h, quality) {
    var scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;
    var q = new Float64Array(64);
    for (var i = 0; i < 64; i++) {
      var v = Math.floor((JPEG_LUMA[i] * scale + 50) / 100);
      q[i] = v < 1 ? 1 : v;
    }
    for (var by = 0; by < h; by += 8) {
      for (var bx = 0; bx < w; bx += 8) {
        var block = new Float64Array(64);
        for (var y = 0; y < 8; y++) {
          for (var x = 0; x < 8; x++) {
            var yy = by + y < h ? by + y : h - 1;
            var xx = bx + x < w ? bx + x : w - 1;
            block[y * 8 + x] = frame[yy * w + xx] - 128;
          }
        }
        var d = dct2d(block);
        for (var c = 0; c < 64; c++) d[c] = Math.round(d[c] / q[c]) * q[c];
        var rec = idct2d(d);
        for (var y2 = 0; y2 < 8; y2++) {
          for (var x2 = 0; x2 < 8; x2++) {
            var yy2 = by + y2 < h ? by + y2 : h - 1;
            var xx2 = bx + x2 < w ? bx + x2 : w - 1;
            frame[yy2 * w + xx2] = rec[y2 * 8 + x2] + 128;
          }
        }
      }
    }
    return frame;
  }

  /** Degradation preset from a single strength level in [0,1]. */
  function degradePreset(level, opts) {
    opts = opts || {};
    var L = Math.max(0, Math.min(1, Number(level) || 0));
    var fps = opts.fps || 30;
    var d = {
      motionBlurS: 0.6 / fps * L,
      motionBlurSamples: L > 0 ? 4 : 1,
      rollingShutterS: 0.5 / fps * L,
      aeDrift: 0.25 * L,
      focusBlurPx: 1.2 * L,
      focusScaleDrift: 0.004 * L,
      shakeJitterPx: 0.8 * L,
      shakeDriftPx: 2.0 * L,
      shakeSeed: opts.shakeSeed != null ? opts.shakeSeed : 4242,
      noiseSigma: 2.5 * L,
      jpegQuality: L > 0 ? Math.max(10, Math.round(95 - 70 * L)) : 0,
      textureContrast: 1 - 0.45 * L
    };
    if (opts.overrides) for (var k in opts.overrides) d[k] = opts.overrides[k];
    return d;
  }

  function renderScene(opts) {
    opts = opts || {};
    if (!opts.displacementPx || !opts.displacementPx.length) throw new Error('displacementPx array required');
    var width = opts.width || 96, height = opts.height || 64;
    var fps = opts.fps || 30;
    var nFrames = opts.displacementPx.length;
    var seed = opts.seed != null ? opts.seed : 20261215;
    var dg = opts.degrade || {};
    var motionBlurS = dg.motionBlurS || 0;
    var motionBlurSamples = Math.max(1, Math.round(dg.motionBlurSamples || 4));
    var rollingShutterS = dg.rollingShutterS || 0;
    var aeDrift = dg.aeDrift || 0;
    var focusBlurPx = dg.focusBlurPx || 0;
    var focusScaleDrift = dg.focusScaleDrift || 0;
    var shakeJitterPx = dg.shakeJitterPx || 0;
    var shakeDriftPx = dg.shakeDriftPx || 0;
    var shakeSeed = dg.shakeSeed != null ? dg.shakeSeed : 1;
    var noiseSigma = dg.noiseSigma || 0;
    var jpegQuality = dg.jpegQuality || 0;
    var texContrast = dg.textureContrast != null ? dg.textureContrast : 1;
    var quantize8 = opts.quantize8 !== false;

    var target = opts.target ? Object.assign({
      x: Math.round(width * 0.3), y: Math.round(height * 0.15),
      w: Math.round(width * 0.4), h: Math.round(height * 0.7),
      seed: seed + 101, contrast: 1
    }, opts.target) : {
      x: Math.round(width * 0.3), y: Math.round(height * 0.15),
      w: Math.round(width * 0.4), h: Math.round(height * 0.7),
      seed: seed + 101, contrast: 1
    };
    var bgCfg = Object.assign({ seed: seed + 202, contrast: 1 }, opts.background || {});
    var bgTex = makeTexture(width, height, { seed: bgCfg.seed, contrast: bgCfg.contrast * texContrast });
    var targetTex = makeTexture(target.w, target.h, { seed: target.seed, contrast: target.contrast * texContrast });

    var dispAt = interpSeries(opts.displacementPx, fps);

    // camera shake series (common-mode, whole-image translation in px)
    var shakeX = new Array(nFrames), shakeY = new Array(nFrames);
    var sRng = rng(shakeSeed || 1);
    var ph1 = sRng() * 2 * Math.PI, ph2 = sRng() * 2 * Math.PI, ph3 = sRng() * 2 * Math.PI, ph4 = sRng() * 2 * Math.PI;
    for (var si = 0; si < nFrames; si++) {
      var u = nFrames > 1 ? si / (nFrames - 1) : 0;
      shakeX[si] = shakeJitterPx * gaussFrom(sRng) +
        shakeDriftPx * (0.65 * Math.sin(2 * Math.PI * 0.6 * u + ph1) + 0.35 * Math.sin(2 * Math.PI * 1.1 * u + ph2));
      shakeY[si] = 0.6 * shakeJitterPx * gaussFrom(sRng) +
        0.6 * shakeDriftPx * (0.65 * Math.sin(2 * Math.PI * 0.5 * u + ph3) + 0.35 * Math.sin(2 * Math.PI * 0.9 * u + ph4));
    }
    var shakeXAt = interpSeries(shakeX, fps);
    var shakeYAt = interpSeries(shakeY, fps);

    function aeGain(i) {
      if (!(aeDrift > 0)) return 1;
      var u = nFrames > 1 ? i / (nFrames - 1) : 0;
      return 1 + aeDrift * (0.65 * Math.sin(2 * Math.PI * 0.7 * u + 0.6) + 0.35 * Math.sin(2 * Math.PI * 2.3 * u + 0.2));
    }
    function focusSigma(i) {
      if (!(focusBlurPx > 0)) return 0;
      var u = nFrames > 1 ? i / (nFrames - 1) : 0;
      return focusBlurPx * (0.5 + 0.5 * Math.sin(2 * Math.PI * 1.3 * u + 0.9));
    }
    function zoomAt(t, i) {
      if (!(focusScaleDrift > 0)) return 1;
      var u = nFrames > 1 ? i / (nFrames - 1) : 0;
      return 1 + focusScaleDrift * Math.sin(2 * Math.PI * 0.9 * u + 0.4);
    }

    var cx = width / 2, cy = height / 2;
    var frames = [];
    for (var fi = 0; fi < nFrames; fi++) {
      var tFrame = fi / fps;
      var raw = new Float32Array(width * height);
      var subCount = motionBlurS > 0 ? motionBlurSamples : 1;
      for (var y = 0; y < height; y++) {
        var rowTime = tFrame + ((y + 0.5) / height - 0.5) * rollingShutterS;
        for (var x = 0; x < width; x++) raw[y * width + x] = 0;
        for (var k = 0; k < subCount; k++) {
          var tSub = rowTime + ((k + 0.5) / subCount - 0.5) * motionBlurS;
          var z = zoomAt(tSub, fi);
          var invZ = 1 / z;
          var shX = shakeXAt(tSub), shY = shakeYAt(tSub);
          var scX = cx * (1 - invZ) + shX, scY = cy * (1 - invZ) + shY;
          var d = dispAt(tSub);
          var tx = target.x + d, ty = target.y;
          for (var x2 = 0; x2 < width; x2++) {
            var sx = invZ * x2 + scX;
            var sy = invZ * y + scY;
            var lx = sx - tx, ly = sy - ty;
            var v;
            if (lx >= 0 && lx <= target.w - 1 && ly >= 0 && ly <= target.h - 1) {
              v = sampleBilinear(targetTex, target.w, target.h, lx, ly);
            } else {
              v = sampleBilinear(bgTex, width, height, sx, sy);
            }
            raw[y * width + x2] += v;
          }
        }
        if (subCount > 1) {
          var inv = 1 / subCount;
          for (var x3 = 0; x3 < width; x3++) raw[y * width + x3] *= inv;
        }
      }
      var frame = new Float32Array(width * height);
      var gain = aeGain(fi);
      for (var p = 0; p < frame.length; p++) frame[p] = raw[p] * 255 * gain;
      var fs = focusSigma(fi);
      if (fs > 0.05) frame = gaussianBlur(frame, width, height, fs);
      if (noiseSigma > 0) {
        var nr = rng((seed + 7919 * (fi + 1)) >>> 0);
        for (var p2 = 0; p2 < frame.length; p2++) frame[p2] += noiseSigma * gaussFrom(nr);
      }
      if (quantize8) {
        for (var p3 = 0; p3 < frame.length; p3++) {
          var vv = Math.round(frame[p3]);
          frame[p3] = vv < 0 ? 0 : (vv > 255 ? 255 : vv);
        }
      }
      if (jpegQuality > 0) {
        jpegQuantize(frame, width, height, jpegQuality);
        for (var p4 = 0; p4 < frame.length; p4++) {
          var v4 = Math.round(frame[p4]);
          frame[p4] = v4 < 0 ? 0 : (v4 > 255 ? 255 : v4);
        }
      }
      frames.push(frame);
    }

    var truthPx = opts.displacementPx.slice();
    var truthMm = opts.gsdMmPerPx != null ? truthPx.map(function (v) { return v * opts.gsdMmPerPx; }) : null;
    return {
      width: width, height: height, fps: fps, nFrames: nFrames,
      frames: frames,
      truth: { displacementPx: truthPx, displacementMm: truthMm },
      camera: { shakeX: shakeX, shakeY: shakeY },
      meta: {
        seed: seed, target: target, background: { seed: bgCfg.seed, contrast: bgCfg.contrast },
        degrade: {
          motionBlurS: motionBlurS, motionBlurSamples: subCount, rollingShutterS: rollingShutterS,
          aeDrift: aeDrift, focusBlurPx: focusBlurPx, focusScaleDrift: focusScaleDrift,
          shakeJitterPx: shakeJitterPx, shakeDriftPx: shakeDriftPx, shakeSeed: shakeSeed,
          noiseSigma: noiseSigma, jpegQuality: jpegQuality, textureContrast: texContrast
        },
        quantize8: quantize8
      }
    };
  }

  return {
    makeTexture: makeTexture,
    renderScene: renderScene,
    degradePreset: degradePreset
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SyntheticVideo;
