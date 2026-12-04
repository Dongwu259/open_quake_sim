// ================================================================
//  Earthquake Simulator Pro v7.2.1 — report page core (print-safe charts)
//
//  The experience report (report.html) renders its response-spectrum chart
//  and the waveform traces into canvases in the DARK theme's ink (near-white
//  curve). A printed page / "Save as PDF" is white paper: the curve printed
//  as a near-white line on white (measured with the real print pipeline,
//  Page.printToPDF — invisible), and the user's default "background graphics:
//  off" dropped every shindo badge fill, leaving white digits on white.
//
//  This module owns the two canvas renderers with an explicit ink palette so
//  the page can re-draw them with dark print ink on `beforeprint` and restore
//  the screen ink on `afterprint`. Geometry is identical in both inks (locked
//  in tests/report-print.test.js by a recording 2D context). It also builds
//  the document title used as the default PDF file name.
//
//  UMD: browser global ReportCore / node require for tests.
// ================================================================
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReportCore = factory();
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  // screen ink = the frozen colours the page has drawn since v6.2; the
  // spectrum curve follows the canvas computed text colour (passed by caller)
  var SCREEN_INK = { curve: '#6cf', trace: '#7ec9ff', note: 'rgba(127,150,170,0.9)' };
  // print ink: dark lines on white paper — WCAG contrast on white 9.6:1
  // (curve) and 6.4:1 (trace), both above the 4.5:1 AA text threshold
  var PRINT_INK = { curve: '#17418f', trace: '#0b5fb0', note: '#555555' };

  /** Response spectrum (log period axis 0.05-10 s, log PSA axis).
   *  ink = {curve, trace, note} — only ink.curve is used here. */
  function drawSpectrum(ctx, W, H, periods, psa, ink) {
    var curve = (ink && ink.curve) || SCREEN_INK.curve;
    ctx.clearRect(0, 0, W, H);
    var xs = function (T) { return Math.log(T / 0.05) / Math.log(10 / 0.05) * (W - 56) + 46; };
    var positive = psa.filter(function (v) { return v > 0; });
    if (!positive.length) return; // nothing plottable (honest blank)
    var maxP = Math.max.apply(null, positive), minP = Math.min.apply(null, positive);
    var ys = function (v) {
      var lv = Math.max(v, minP / 1.3);
      return H - 24 - (Math.log(lv / (minP / 1.3)) / Math.log((maxP * 1.4) / (minP / 1.3))) * (H - 44);
    };
    ctx.strokeStyle = 'rgba(127,127,127,.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(xs(0.05), H - 24); ctx.lineTo(xs(10), H - 24); ctx.stroke();
    var ticks = [0.1, 0.5, 1, 2, 5];
    ctx.fillStyle = 'rgba(127,127,127,.8)'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
    for (var i = 0; i < ticks.length; i++) ctx.fillText(ticks[i] + 's', xs(ticks[i]), H - 8);
    ctx.strokeStyle = curve; ctx.lineWidth = 2; ctx.beginPath();
    var started = false;
    for (var j = 0; j < periods.length; j++) {
      if (!(psa[j] > 0)) continue;
      var x = xs(periods[j]), y = ys(psa[j]);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillText(Math.round(maxP) + ' gal', 8, ys(maxP) - 4);
  }

  /** Vertical-component trace thumbnail with a zero line and a gal/div tag.
   *  ink = {curve, trace, note} — trace = line, note = tag text. */
  function drawWaveTrace(ctx, W, H, trace, ink) {
    var line = (ink && ink.trace) || SCREEN_INK.trace;
    var note = (ink && ink.note) || SCREEN_INK.note;
    ctx.clearRect(0, 0, W, H);
    if (!trace || !trace.z || trace.z.length < 2) return;
    var z = trace.z, n = z.length, lo = 0, hi = 0;
    for (var i = 0; i < n; i++) { if (z[i] < lo) lo = z[i]; if (z[i] > hi) hi = z[i]; }
    if (!(hi > lo)) hi = lo + 1;
    var pad = (hi - lo) * 0.12 + 1; lo -= pad; hi += pad;
    ctx.strokeStyle = 'rgba(128,128,128,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, ((0 - lo) / (hi - lo)) * H);
    ctx.lineTo(W, ((0 - lo) / (hi - lo)) * H);
    ctx.stroke();
    ctx.strokeStyle = line;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (var j = 0; j < n; j++) {
      var x = j / (n - 1) * W, y = H - (z[j] - lo) / (hi - lo) * H;
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = note;
    ctx.font = '12px sans-serif';
    ctx.fillText('Z · ' + Math.max(Math.abs(lo + pad), Math.abs(hi - pad)).toFixed(0) + ' gal/div', 8, 14);
  }

  /** Document title = default PDF file name: page title · event · M · date. */
  function printTitle(pageTitle, snap, demoTag) {
    var ev = (snap && snap.event) || {};
    var parts = [pageTitle || 'Report'];
    var name = ev.presetName || (ev.preset && ev.preset !== 'custom' ? ev.preset : '');
    if (name) parts.push(String(name));
    if (ev.mag != null) parts.push('M' + Number(ev.mag).toFixed(1));
    var when = snap && snap.capturedAt ? String(snap.capturedAt).slice(0, 10) : '';
    if (when) parts.push(when);
    if (snap && snap.kind === 'demo') parts.push(demoTag || 'demo');
    // file-name safe on Windows/macOS/Linux: line breaks become spaces,
    // reserved characters become underscores, whitespace collapses
    return parts.join(' · ').replace(/[\r\n\t]+/g, ' ').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  return {
    SCREEN_INK: SCREEN_INK,
    PRINT_INK: PRINT_INK,
    drawSpectrum: drawSpectrum,
    drawWaveTrace: drawWaveTrace,
    printTitle: printTitle
  };
}));
