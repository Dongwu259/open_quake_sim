// =====================================================================
// VideoBaselines — the three baseline inverse solvers of the A-ring
// imaging experiments (plan P3), on one unified result interface:
//
//   templateCorrelation(opts) — sub-pixel normalised cross-correlation
//       tracking of one or several target ROIs against a reference frame,
//       minus the same tracker's estimate on the static background ROI
//       (the mandatory camera-motion subtraction, sigma_cam).
//   sparseOpticalFlow(opts)   — Shi-Tomasi-style corner picking + a
//       two-level pyramidal Lucas-Kanade sparse optical flow + a
//       rigid-body least-squares fit (tx, ty, theta) on the target and
//       background flows; camera motion subtracted.
//   phase-magnification       — NOT self-implemented: the open-source
//       phase-based video motion magnification code (Wadhwa 2013 method,
//       MIT-licensed PyTorch implementation vendored under
//       tools/vendor/phase_based) magnifies the frames; the same
//       template tracker is run on the magnified frames and divided by
//       (1 + alpha). See tools/phase-magnify.py and the scorecard.
//
// Every result carries the three mandatory outputs (plan P3): the
// displacement time history (px, relative to the reference frame 0),
// its DFT spectrum, and the validity score E(d) from the uncertainty
// budget (MeasurementValidity), which decides measurability.
//
// Pure functions, UMD (browser global `VideoBaselines`, module.exports
// for node tests).
// =====================================================================
var VideoBaselines = (function () {
  'use strict';

  var MV = (typeof MeasurementValidity !== 'undefined') ? MeasurementValidity
    : (typeof require === 'function' ? require('./measurement-validity.js') : null);

  function bilinear(frame, w, h, x, y) {
    if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
    if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var x1 = x0 + 1 < w ? x0 + 1 : x0;
    var y1 = y0 + 1 < h ? y0 + 1 : y0;
    var fx = x - x0, fy = y - y0;
    var a = frame[y0 * w + x0] * (1 - fx) + frame[y0 * w + x1] * fx;
    var b = frame[y1 * w + x0] * (1 - fx) + frame[y1 * w + x1] * fx;
    return a * (1 - fy) + b * fy;
  }

  function clampIdx(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // ---------------------------------------------------------------- spectrum
  /** One-sided DFT amplitude spectrum of a displacement series. */
  function dftSpectrum(series, fps) {
    var n = series.length;
    var out = { freqsHz: [], amplitudes: [], peakHz: 0, peakAmp: 0 };
    if (n < 2 || !(fps > 0)) return out;
    var mean = 0;
    for (var i = 0; i < n; i++) mean += series[i];
    mean /= n;
    var half = Math.floor(n / 2);
    var best = -1;
    for (var k = 1; k <= half; k++) {
      var re = 0, im = 0, w = 2 * Math.PI * k / n;
      for (var t = 0; t < n; t++) {
        var x = series[t] - mean;
        re += x * Math.cos(w * t);
        im += x * Math.sin(w * t);
      }
      var amp = 2 * Math.sqrt(re * re + im * im) / n;
      out.freqsHz.push(k * fps / n);
      out.amplitudes.push(amp);
      if (amp > best) { best = amp; out.peakHz = k * fps / n; out.peakAmp = amp; }
    }
    return out;
  }

  function peakAbs(arr) {
    var p = 0;
    for (var i = 0; i < arr.length; i++) { var a = Math.abs(arr[i]); if (a > p) p = a; }
    return p;
  }

  /** Attach the mandatory outputs and the validity score. */
  function finalizeResult(name, dispPx, opts, extra) {
    opts = opts || {};
    var res = {
      baseline: name,
      displacementPx: dispPx.slice(),
      peakPx: peakAbs(dispPx),
      displacementMm: null,
      peakMm: null,
      spectrum: dftSpectrum(dispPx, opts.fps || 30),
      validityScore: null,
      measurable: null,
      deltaMinMm: null
    };
    if (opts.gsdMmPerPx != null) {
      res.displacementMm = dispPx.map(function (v) { return v * opts.gsdMmPerPx; });
      res.peakMm = res.peakPx * opts.gsdMmPerPx;
      if (MV && opts.validityParams) {
        var b = MV.budget(opts.validityParams);
        var v = MV.validity(res.peakMm, b);
        res.validityScore = v.E;
        res.measurable = v.measurable;
        res.deltaMinMm = b.deltaMinMm;
      }
    }
    if (extra) for (var k in extra) res[k] = extra[k];
    return res;
  }

  // ------------------------------------------------- template correlation
  function makeTemplate(frame, w, h, roi) {
    var patch = new Float32Array(roi.w * roi.h);
    var sum = 0, sum2 = 0;
    for (var y = 0; y < roi.h; y++) {
      for (var x = 0; x < roi.w; x++) {
        var v = frame[(roi.y + y) * w + (roi.x + x)];
        patch[y * roi.w + x] = v;
        sum += v; sum2 += v * v;
      }
    }
    var n = roi.w * roi.h;
    var mean = sum / n;
    var norm = Math.sqrt(Math.max(1e-12, sum2 - n * mean * mean));
    return { patch: patch, w: roi.w, h: roi.h, roi: { x: roi.x, y: roi.y, w: roi.w, h: roi.h }, mean: mean, norm: norm };
  }

  function nccAt(frame, w, h, tpl, roi, dx, dy) {
    var ox = roi.x + dx, oy = roi.y + dy;
    var sum = 0, sum2 = 0, cross = 0;
    var tw = tpl.w, th = tpl.h, patch = tpl.patch;
    for (var y = 0; y < th; y++) {
      var fy = clampIdx(oy + y, 0, h - 1);
      for (var x = 0; x < tw; x++) {
        var fx = clampIdx(ox + x, 0, w - 1);
        var v = frame[fy * w + fx];
        var t = patch[y * tw + x];
        sum += v; sum2 += v * v; cross += v * t;
      }
    }
    var n = tw * th;
    var mean = sum / n;
    var varX = sum2 - n * mean * mean;
    if (varX <= 1e-12) return 0;
    return (cross - n * tpl.mean * mean) / (tpl.norm * Math.sqrt(varX));
  }

  function trackTemplateRegion(refFrame, frames, w, h, roi, searchPx) {
    var tpl = makeTemplate(refFrame, w, h, roi);
    var S = Math.max(1, searchPx | 0);
    var side = 2 * S + 1;
    var res = [];
    for (var f = 0; f < frames.length; f++) {
      if (f === 0) { res.push({ dx: 0, dy: 0, ncc: 1 }); continue; }
      var frame = frames[f];
      var grid = new Float64Array(side * side);
      var best = -Infinity, bdx = 0, bdy = 0;
      for (var dy = -S; dy <= S; dy++) {
        for (var dx = -S; dx <= S; dx++) {
          var c = nccAt(frame, w, h, tpl, roi, dx, dy);
          grid[(dy + S) * side + (dx + S)] = c;
          if (c > best) { best = c; bdx = dx; bdy = dy; }
        }
      }
      var sx = 0, sy = 0;
      var ix = bdx + S, iy = bdy + S;
      if (ix > 0 && ix < side - 1) {
        var nm = grid[iy * side + ix - 1], n0 = grid[iy * side + ix], np = grid[iy * side + ix + 1];
        var den = nm - 2 * n0 + np;
        if (Math.abs(den) > 1e-12) sx = Math.max(-1, Math.min(1, 0.5 * (nm - np) / den));
      }
      if (iy > 0 && iy < side - 1) {
        var nm2 = grid[(iy - 1) * side + ix], n02 = grid[iy * side + ix], np2 = grid[(iy + 1) * side + ix];
        var den2 = nm2 - 2 * n02 + np2;
        if (Math.abs(den2) > 1e-12) sy = Math.max(-1, Math.min(1, 0.5 * (nm2 - np2) / den2));
      }
      res.push({ dx: bdx + sx, dy: bdy + sy, ncc: best });
    }
    return res;
  }

  /** Baseline 1: template / grayscale cross-correlation + background subtraction. */
  function templateCorrelation(opts) {
    var frames = opts.frames, w = opts.width, h = opts.height;
    var S = opts.searchPx != null ? opts.searchPx : 8;
    var rois = opts.targetROIs ? opts.targetROIs : [opts.targetROI];
    if (!rois || !rois.length || !rois[0]) throw new Error('targetROI required');
    var bgRoi = opts.backgroundROI || null;
    var bgTracks = bgRoi ? trackTemplateRegion(frames[0], frames, w, h, bgRoi, opts.backgroundSearchPx != null ? opts.backgroundSearchPx : S) : null;
    var perPoint = [];
    var nccMeans = [];
    for (var r = 0; r < rois.length; r++) {
      var tracks = trackTemplateRegion(frames[0], frames, w, h, rois[r], S);
      var disp = new Array(frames.length);
      var nccSum = 0, nccMin = 1;
      for (var i = 0; i < frames.length; i++) {
        var bgdx = bgTracks ? bgTracks[i].dx : 0;
        disp[i] = tracks[i].dx - bgdx;
        nccSum += tracks[i].ncc;
        if (tracks[i].ncc < nccMin) nccMin = tracks[i].ncc;
      }
      perPoint.push({ roi: rois[r], displacementPx: disp, nccMean: nccSum / frames.length, nccMin: nccMin });
      nccMeans.push(nccSum / frames.length);
    }
    var dispMain = perPoint[0].displacementPx;
    if (perPoint.length > 1) {
      // multi-point consensus: per-frame median across the tracked points
      dispMain = new Array(frames.length);
      for (var j = 0; j < frames.length; j++) {
        var vals = perPoint.map(function (p) { return p.displacementPx[j]; }).sort(function (a, b) { return a - b; });
        dispMain[j] = vals.length % 2 ? vals[(vals.length - 1) / 2] : 0.5 * (vals[vals.length / 2 - 1] + vals[vals.length / 2]);
      }
    }
    var q = nccMeans.reduce(function (a, b) { return a + b; }, 0) / nccMeans.length;
    return finalizeResult('template-correlation', dispMain, opts, {
      quality: q,
      nccMean: q,
      backgroundDisplacementPx: bgTracks ? bgTracks.map(function (t) { return t.dx; }) : null,
      perPoint: perPoint.length > 1 ? perPoint : undefined
    });
  }

  // ------------------------------------------------- sparse optical flow
  function pickCorners(frame, w, h, roi, opts) {
    opts = opts || {};
    var count = opts.count || 16;
    var minDist = opts.minDist || 5;
    var win = 2;
    var inset = win + 2;
    var cand = [];
    var maxLam = 0;
    for (var y = roi.y + inset; y < roi.y + roi.h - inset; y++) {
      for (var x = roi.x + inset; x < roi.x + roi.w - inset; x++) {
        var a = 0, b = 0, c = 0;
        for (var oy = -win; oy <= win; oy++) {
          var yy = y + oy;
          for (var ox = -win; ox <= win; ox++) {
            var xx = x + ox;
            var ix = (frame[yy * w + clampIdx(xx + 1, 0, w - 1)] - frame[yy * w + clampIdx(xx - 1, 0, w - 1)]) * 0.5;
            var iy = (frame[clampIdx(yy + 1, 0, h - 1) * w + xx] - frame[clampIdx(yy - 1, 0, h - 1) * w + xx]) * 0.5;
            a += ix * ix; b += ix * iy; c += iy * iy;
          }
        }
        var tr = a + c;
        var disc = Math.sqrt(Math.max(0, (a - c) * (a - c) + 4 * b * b));
        var lam = 0.5 * (tr - disc);
        if (lam > maxLam) maxLam = lam;
        cand.push({ x: x, y: y, lam: lam });
      }
    }
    cand.sort(function (p, q) { return q.lam - p.lam; });
    var minLam = Math.max(1e-3, maxLam * (opts.relThreshold != null ? opts.relThreshold : 0.02));
    var picks = [];
    for (var i = 0; i < cand.length && picks.length < count; i++) {
      var p = cand[i];
      if (p.lam < minLam) break;
      var ok = true;
      for (var j = 0; j < picks.length; j++) {
        var dx = picks[j].x - p.x, dy = picks[j].y - p.y;
        if (dx * dx + dy * dy < minDist * minDist) { ok = false; break; }
      }
      if (ok) picks.push({ x: p.x, y: p.y });
    }
    return picks;
  }

  function downsample2(img, w, h) {
    var w2 = Math.floor(w / 2), h2 = Math.floor(h / 2);
    var out = new Float32Array(w2 * h2);
    for (var y = 0; y < h2; y++) {
      for (var x = 0; x < w2; x++) {
        var x0 = 2 * x, y0 = 2 * y;
        out[y * w2 + x] = 0.25 * (img[y0 * w + x0] + img[y0 * w + x0 + 1] + img[(y0 + 1) * w + x0] + img[(y0 + 1) * w + x0 + 1]);
      }
    }
    return { data: out, w: w2, h: h2 };
  }

  function lkAtLevel(ref, cur, w, h, px, py, winR, u0, v0, iters) {
    px = Math.round(px); py = Math.round(py);
    var gxx = 0, gxy = 0, gyy = 0;
    var gx = [], gy = [], rv = [];
    for (var oy = -winR; oy <= winR; oy++) {
      var yy = py + oy;
      for (var ox = -winR; ox <= winR; ox++) {
        var xx = px + ox;
        var ix = (ref[clampIdx(yy, 0, h - 1) * w + clampIdx(xx + 1, 0, w - 1)] - ref[clampIdx(yy, 0, h - 1) * w + clampIdx(xx - 1, 0, w - 1)]) * 0.5;
        var iy = (ref[clampIdx(yy + 1, 0, h - 1) * w + xx] - ref[clampIdx(yy - 1, 0, h - 1) * w + xx]) * 0.5;
        gx.push(ix); gy.push(iy);
        rv.push(ref[clampIdx(yy, 0, h - 1) * w + clampIdx(xx, 0, w - 1)]);
        gxx += ix * ix; gxy += ix * iy; gyy += iy * iy;
      }
    }
    var det = gxx * gyy - gxy * gxy;
    if (!(det > 1e-9)) return { u: u0, v: v0, ok: false };
    var u = u0, v = v0;
    var idx = 0;
    for (var it = 0; it < (iters || 8); it++) {
      var bx = 0, by = 0;
      idx = 0;
      for (var oy2 = -winR; oy2 <= winR; oy2++) {
        var yy2 = py + oy2;
        for (var ox2 = -winR; ox2 <= winR; ox2++) {
          var xx2 = px + ox2;
          var iw = bilinear(cur, w, h, xx2 + u, yy2 + v);
          var itv = iw - rv[idx];
          bx -= gx[idx] * itv;
          by -= gy[idx] * itv;
          idx++;
        }
      }
      var du = (gyy * bx - gxy * by) / det;
      var dv = (gxx * by - gxy * bx) / det;
      // damped step: keep each Gauss-Newton update inside the linear regime
      if (du > 1) du = 1; else if (du < -1) du = -1;
      if (dv > 1) dv = 1; else if (dv < -1) dv = -1;
      u += du; v += dv;
      if (Math.abs(du) + Math.abs(dv) < 1e-4) break;
    }
    return { u: u, v: v, ok: true };
  }

  function lkTrack(ref, cur, w, h, px, py, winR) {
    var r2 = downsample2(ref, w, h), c2 = downsample2(cur, w, h);
    // coarse coordinates are integer pixel indices of the half-resolution image
    var cx = Math.round(px / 2), cy = Math.round(py / 2);
    var c = lkAtLevel(r2.data, c2.data, r2.w, r2.h, cx, cy, Math.max(2, winR - 2), 0, 0, 10);
    var f = lkAtLevel(ref, cur, w, h, px, py, winR, c.u * 2, c.v * 2, 10);
    return { u: f.u, v: f.v, ok: f.ok && c.ok };
  }

  /** Rigid-body least-squares fit with one trimmed (outlier) refit. */
  function rigidFit(pts, flows) {
    var use = [];
    for (var i = 0; i < pts.length; i++) if (flows[i] && flows[i].ok !== false) use.push(i);
    function fit(idx) {
      var n = idx.length;
      if (!n) return { tx: 0, ty: 0, theta: 0, n: 0 };
      var mx = 0, my = 0, mu = 0, mv = 0;
      for (var k = 0; k < n; k++) { var p = pts[idx[k]], f = flows[idx[k]]; mx += p.x; my += p.y; mu += f.u; mv += f.v; }
      mx /= n; my /= n; mu /= n; mv /= n;
      var num = 0, den = 0;
      for (var j = 0; j < n; j++) {
        var pp = pts[idx[j]], ff = flows[idx[j]];
        var dx = pp.x - mx, dy = pp.y - my;
        num += dx * (ff.v - mv) - dy * (ff.u - mu);
        den += dx * dx + dy * dy;
      }
      return { tx: mu, ty: mv, theta: den > 1e-9 ? num / den : 0, n: n, mx: mx, my: my };
    }
    if (use.length < 3) { var r0 = fit(use); delete r0.mx; delete r0.my; return r0; }
    var r = fit(use);
    // residual of each point against the fitted rigid motion; trim outliers
    var res = use.map(function (k) {
      var p = pts[k], f = flows[k];
      var dx = p.x - r.mx, dy = p.y - r.my;
      var pu = r.tx - r.theta * dy, pv = r.ty + r.theta * dx;
      return Math.sqrt((f.u - pu) * (f.u - pu) + (f.v - pv) * (f.v - pv));
    });
    var sorted = res.slice().sort(function (a, b) { return a - b; });
    var med = sorted[Math.floor(sorted.length / 2)];
    var trim = Math.max(0.35, 3 * med);
    var inliers = [];
    for (var q = 0; q < use.length; q++) if (res[q] <= trim) inliers.push(use[q]);
    if (inliers.length >= 3 && inliers.length < use.length) { r = fit(inliers); } else if (inliers.length < 3) { r = fit(use); }
    var out = { tx: r.tx, ty: r.ty, theta: r.theta, n: r.n };
    return out;
  }

  function normalizeFrame(frame, w, h) {
    var n = w * h, mean = 0;
    for (var i = 0; i < n; i++) mean += frame[i];
    mean /= n;
    var v = 0;
    for (var j = 0; j < n; j++) { var d = frame[j] - mean; v += d * d; }
    var sd = Math.sqrt(v / n) || 1;
    var out = new Float32Array(n);
    for (var k = 0; k < n; k++) out[k] = (frame[k] - mean) / sd;
    return out;
  }

  /** Baseline 2: sparse feature flow (pyramidal LK) + rigid-body fit.
   *  Frames are globally zero-mean unit-variance normalised first, so a
   *  global auto-exposure gain drift does not violate the brightness-
   *  constancy assumption of Lucas-Kanade. */
  function sparseOpticalFlow(opts) {
    var frames = opts.frames, w = opts.width, h = opts.height;
    var normFrames = frames.map(function (f) { return normalizeFrame(f, w, h); });
    var ref = normFrames[0];
    var tgtRoi = opts.targetROI || (opts.targetROIs && opts.targetROIs[0]);
    if (!tgtRoi) throw new Error('targetROI required');
    var bgRoi = opts.backgroundROI || null;
    var winR = opts.lkWindow || 4;
    var tgtPts = pickCorners(ref, w, h, tgtRoi, { count: opts.featureCount || 16, minDist: opts.minDist || 5 });
    if (!tgtPts.length) tgtPts = [{ x: tgtRoi.x + (tgtRoi.w >> 1), y: tgtRoi.y + (tgtRoi.h >> 1) }];
    var bgPts = bgRoi ? pickCorners(ref, w, h, bgRoi, { count: opts.featureCount || 16, minDist: opts.minDist || 5 }) : [];
    if (bgRoi && !bgPts.length) bgPts = [{ x: bgRoi.x + (bgRoi.w >> 1), y: bgRoi.y + (bgRoi.h >> 1) }];
    var disp = new Array(frames.length);
    var validCounts = [];
    var bgTx = new Array(frames.length).fill(0);
    for (var i = 0; i < frames.length; i++) {
      if (i === 0) { disp[0] = 0; continue; }
      var cur = normFrames[i];
      var ft = tgtPts.map(function (p) { return lkTrack(ref, cur, w, h, p.x, p.y, winR); });
      var validT = ft.filter(function (f) { return f.ok; });
      var tRigid = rigidFit(tgtPts, ft);
      var bTx = 0;
      if (bgPts.length) {
        var fb = bgPts.map(function (p) { return lkTrack(ref, cur, w, h, p.x, p.y, winR); });
        var bRigid = rigidFit(bgPts, fb);
        bTx = bRigid.tx;
        bgTx[i] = bTx;
      }
      disp[i] = tRigid.tx - bTx;
      validCounts.push(validT.length / Math.max(1, tgtPts.length));
    }
    var q = validCounts.length ? validCounts.reduce(function (a, b) { return a + b; }, 0) / validCounts.length : 0;
    return finalizeResult('sparse-optical-flow', disp, opts, {
      quality: q,
      featureCount: tgtPts.length,
      backgroundFeatureCount: bgPts.length,
      validFraction: q,
      targetPoints: tgtPts,
      backgroundDisplacementPx: bgTx
    });
  }

  /** Baseline 3 wrapper: template tracking on frames already magnified by
   *  the vendored open-source phase-based implementation (tools/phase-magnify.py,
   *  attenuate=false path: motion multiplied by 1 + alpha); the tracked
   *  displacement is divided by (1 + alpha). */
  function phaseMagnification(magnifiedFrames, alpha, opts) {
    var o = {};
    for (var k in opts) o[k] = opts[k];
    o.frames = magnifiedFrames;
    var tc = templateCorrelation(o);
    var scale = 1 + alpha;
    var scaled = tc.displacementPx.map(function (v) { return v / scale; });
    return finalizeResult('phase-magnification', scaled, o, {
      quality: tc.quality,
      nccMean: tc.nccMean,
      alpha: alpha,
      alphaGain: scale,
      backgroundDisplacementPx: tc.backgroundDisplacementPx
        ? tc.backgroundDisplacementPx.map(function (v) { return v / scale; }) : null,
      mechanism: 'vendored open-source phase-based motion magnification (Wadhwa 2013) + template tracker / (1+alpha)'
    });
  }

  return {
    templateCorrelation: templateCorrelation,
    sparseOpticalFlow: sparseOpticalFlow,
    phaseMagnification: phaseMagnification,
    finalizeResult: finalizeResult,
    dftSpectrum: dftSpectrum,
    trackTemplateRegion: trackTemplateRegion,
    pickCorners: pickCorners,
    lkTrack: lkTrack,
    rigidFit: rigidFit
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = VideoBaselines;
