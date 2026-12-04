// ================================================================
//  tests/report-print.test.js — v7.2.1 batch C2: the experience report's
//  print / "Save as PDF" path. Before the batch the real print pipeline
//  (Page.printToPDF, default "background graphics: off") produced: every
//  shindo badge as white digits on white paper, a near-white response
//  spectrum curve on white, a stale v7.0 byline and a generic file name.
//  Locks: ink switching keeps geometry identical, print ink is dark, the
//  print title is file-name safe, and the page/SW/validator wiring.
//  Run with:  node --test tests/report-print.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const Core = require('../public/report-core.js');
const DEMO = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'report-demo.json'), 'utf8'));

/** Recording 2D context: every path coordinate and style assignment in order. */
function recordingCtx() {
  const calls = [];
  const handler = {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => { calls.push([prop, ...args]); };
    },
    set(target, prop, value) { target[prop] = value; calls.push(['=' + prop, value]); return true; }
  };
  const target = {};
  const ctx = new Proxy(target, handler);
  const geometry = () => calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo' || c[0] === 'clearRect' || c[0] === 'fillText').map((c) => JSON.stringify(c));
  const styles = () => calls.filter((c) => c[0].startsWith('=')).map((c) => c[0] + ':' + c[1]);
  return { ctx, calls, geometry, styles };
}

/** WCAG 2.x contrast ratio of a hex colour against white. */
function contrastOnWhite(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  const lin = (c) => { const v = parseInt(c, 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin(m[1].slice(0, 2)) + 0.7152 * lin(m[1].slice(2, 4)) + 0.0722 * lin(m[1].slice(4, 6));
  return 1.05 / (L + 0.05);
}

test('ink switch keeps the spectrum geometry identical — only colours change', () => {
  const periods = DEMO.spectrum.periods, psa = DEMO.spectrum.psaGal;
  const screen = recordingCtx(), print = recordingCtx();
  Core.drawSpectrum(screen.ctx, 900, 260, periods, psa, { curve: '#ededed', trace: '#7ec9ff', note: 'rgba(127,150,170,0.9)' });
  Core.drawSpectrum(print.ctx, 900, 260, periods, psa, Core.PRINT_INK);
  assert.ok(screen.geometry().length > 8, 'curve was drawn (' + screen.geometry().length + ' path calls)');
  assert.deepEqual(print.geometry(), screen.geometry(), 'same path coordinates in both inks');
  // exactly one assignment differs: the curve stroke style
  const diff = screen.styles().map((s, i) => [s, print.styles()[i]]).filter((p) => p[0] !== p[1]);
  assert.equal(diff.length, 1, 'one style differs: ' + JSON.stringify(diff));
  assert.equal(diff[0][0], '=strokeStyle:#ededed');
  assert.equal(diff[0][1], '=strokeStyle:' + Core.PRINT_INK.curve);
  // every x lies inside the canvas (log axis over 0.05-10 s)
  for (const c of screen.calls.filter((x) => x[0] === 'lineTo' || x[0] === 'moveTo')) {
    assert.ok(c[1] >= 0 && c[1] <= 900 && c[2] >= 0 && c[2] <= 260, 'in-canvas point ' + c.slice(1));
  }
});

test('ink switch keeps the waveform trace geometry identical — line and tag recolour', () => {
  const trace = DEMO.waveAnalysis.stations[0].trace;
  const screen = recordingCtx(), print = recordingCtx();
  Core.drawWaveTrace(screen.ctx, 860, 120, trace, Core.SCREEN_INK);
  Core.drawWaveTrace(print.ctx, 860, 120, trace, Core.PRINT_INK);
  assert.equal(screen.geometry().length, trace.z.length + 4, 'zero line (2) + one point per sample + clearRect + tag');
  assert.deepEqual(print.geometry(), screen.geometry());
  const diff = screen.styles().map((s, i) => [s, print.styles()[i]]).filter((p) => p[0] !== p[1]);
  assert.deepEqual(diff, [
    ['=strokeStyle:' + Core.SCREEN_INK.trace, '=strokeStyle:' + Core.PRINT_INK.trace],
    ['=fillStyle:' + Core.SCREEN_INK.note, '=fillStyle:' + Core.PRINT_INK.note],
  ]);
  const tag = screen.calls.filter((c) => c[0] === 'fillText').pop();
  assert.equal(tag[1], 'Z · 573 gal/div', 'gal/div tag unchanged (frozen demo value)');
});

test('print ink is dark on white (WCAG AA); screen ink stays the frozen light palette', () => {
  assert.ok(contrastOnWhite(Core.PRINT_INK.curve) >= 4.5, 'print curve meets AA text contrast (' + contrastOnWhite(Core.PRINT_INK.curve).toFixed(1) + ':1)');
  assert.ok(contrastOnWhite(Core.PRINT_INK.trace) >= 4.5, 'print trace meets AA text contrast (' + contrastOnWhite(Core.PRINT_INK.trace).toFixed(1) + ':1)');
  assert.ok(contrastOnWhite(Core.PRINT_INK.curve) > contrastOnWhite(Core.PRINT_INK.trace), 'the thicker curve is the darker line');
  assert.equal(Core.PRINT_INK.curve, '#17418f');
  assert.equal(Core.PRINT_INK.trace, '#0b5fb0');
  assert.equal(Core.PRINT_INK.note, '#555555');
  // byte-compat with the pre-batch inline colours (v6.2 report page)
  assert.equal(Core.SCREEN_INK.trace, '#7ec9ff');
  assert.equal(Core.SCREEN_INK.note, 'rgba(127,150,170,0.9)');
});

test('honest blank: no plottable spectrum / too-short trace draws nothing', () => {
  const a = recordingCtx();
  Core.drawSpectrum(a.ctx, 900, 260, [0.1, 0.2, 0.3], [0, 0, 0], Core.PRINT_INK);
  assert.equal(a.geometry().length, 1, 'only the clearRect');
  const b = recordingCtx();
  Core.drawWaveTrace(b.ctx, 860, 120, { z: [1] }, Core.PRINT_INK);
  assert.equal(b.geometry().length, 1, 'only the clearRect');
  const c = recordingCtx();
  Core.drawWaveTrace(c.ctx, 860, 120, null, Core.PRINT_INK);
  assert.equal(c.geometry().length, 1);
});

test('print title: event · magnitude · date, demo tag, file-name safe', () => {
  assert.equal(Core.printTitle('地震模拟体验报告', DEMO, '示例数据'),
    '地震模拟体验报告 · Tokyo Inland M7.3 (default preset) · M7.3 · 2026-09-04 · 示例数据');
  assert.equal(Core.printTitle('Report', { event: { preset: 'custom', mag: 6.5 }, capturedAt: '2026-12-05T01:02:03.000Z' }, 'demo'),
    'Report · M6.5 · 2026-12-05');
  assert.equal(Core.printTitle('R', { event: { presetName: 'A/B:C*D?E"F<G>H|I', mag: 7 }, capturedAt: '2026-01-02' }, 'd'),
    'R · A_B_C_D_E_F_G_H_I · M7.0 · 2026-01-02');
  assert.equal(Core.printTitle('R', null, 'demo'), 'R');
  assert.ok(Core.printTitle('R', { event: { presetName: 'x'.repeat(500) } }, 'demo').length <= 120, 'length capped');
  assert.equal(Core.printTitle('R', { event: { presetName: 'a  \n b', mag: 1 } }, ''), 'R · a b · M1.0', 'line breaks collapsed');
});

test('wiring: report.html loads report-core before its inline script, re-inks on beforeprint/afterprint, pins the app version', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'report.html'), 'utf8');
  const tag = html.indexOf('<script src="report-core.js?v=');
  const inline = html.indexOf("<script>\n(function () {") >= 0 ? html.indexOf("<script>\n(function () {") : html.indexOf("<script>\r\n(function () {");
  assert.ok(tag > 0 && tag < inline, 'report-core.js loads before the page script');
  assert.ok(/window\.addEventListener\('beforeprint', function \(\) \{ printInk = true; redrawCharts\(\); \}\);/.test(html));
  assert.ok(/window\.addEventListener\('afterprint', function \(\) \{ printInk = false; redrawCharts\(\); \}\);/.test(html));
  assert.ok(/document\.title = ReportCore\.printTitle\(t\('report\.page_title'\), snap, t\('report\.demo_tag'\)\);/.test(html), 'document title drives the PDF file name');
  // the stale v7.0 byline is gone and the page tracks app.js
  const appVer = /var APP_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8'));
  const repVer = /var APP_VERSION = '([^']+)'/.exec(html);
  assert.ok(repVer && appVer, 'both literals exist');
  assert.equal(repVer[1], appVer[1]);
  assert.notEqual(repVer[1], 'v7.0');
  // print stylesheet: light theme variables, exact badge colour, page breaks
  const printBlock = html.slice(html.indexOf('@media print {'), html.indexOf('</style>'));
  assert.ok(/:root \{ --bg:#ffffff; --panel-bg:#f4f5f7;/.test(printBlock), 'light print theme');
  assert.ok(/\.shindo-cell, #rf-shindo \{ -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; \}/.test(printBlock), 'badges survive "background graphics: off"');
  assert.ok(/@page \{ size: A4; margin: 12mm 10mm 14mm; \}/.test(printBlock));
  assert.ok(/\.report-section thead \{ display: table-header-group; \}/.test(printBlock), 'table headers repeat on each page');
  assert.ok(/\.report-section > h2, \.report-facts h2, \.report-wave-summary \{ break-after: avoid-page; \}/.test(printBlock), 'no orphan section titles');
  assert.ok(/\.report-footer \{ break-inside: avoid; \}/.test(printBlock), 'footer lines stay together');
  assert.ok(/\.report-wave-station \{ break-inside: avoid; \}/.test(printBlock), 'wave cards are not split');
  // the undefined --panel variable (transparent cards since v6.2) is gone
  assert.ok(!/var\(--panel\)/.test(html), 'cards use the defined --panel-bg variable');
  // screen path still draws through the same module (no second implementation)
  assert.ok(/ReportCore\.drawSpectrum\(cv\.getContext\('2d'\), cv\.width, cv\.height, periods, psa, spectrumInk\(\)\)/.test(html));
  assert.ok(/ReportCore\.drawWaveTrace\(canvas\.getContext\('2d'\), canvas\.width, canvas\.height, trace, ink\(\)\)/.test(html));
});
