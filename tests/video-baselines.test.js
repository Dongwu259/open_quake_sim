// ================================================================
//  tests/video-baselines.test.js — the unified baseline inverse-solver
//  interface (public/video-baselines.js) and the vendored phase-based
//  magnification provenance lock.
//  Anchors: DFT spectrum against a closed-form tone; the rigid-body
//  least-squares fit (exact recovery + outlier trim); template and
//  sparse-LK accuracy on the ideal synthetic tier; the background
//  subtraction contract; the phase wrapper's (1+alpha) scale; a small
//  degraded sweep preserving monotonicity; and the SHA-256 pin of the
//  vendored MIT phase_based files (tools/vendor/phase_based/VENDOR.md).
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SV = require(path.join(ROOT, 'public', 'synthetic-video.js'));
const VB = require(path.join(ROOT, 'public', 'video-baselines.js'));

function rms(a) {
  let s = 0;
  for (const v of a) s += v * v;
  return Math.sqrt(s / a.length);
}
function rmseVsTruth(est, truth) {
  const out = [];
  for (let i = 0; i < truth.length; i++) out.push(est[i] - truth[i]);
  return rms(out);
}

test('dftSpectrum: a pure tone lands on its bin with the right amplitude', () => {
  const n = 60, fps = 30, f = 2.0, A = 1.5;
  const x = [];
  for (let i = 0; i < n; i++) x.push(A * Math.sin(2 * Math.PI * f * i / fps));
  const sp = VB.dftSpectrum(x, fps);
  assert.equal(sp.freqsHz.length, n / 2);
  assert.ok(Math.abs(sp.peakHz - f) < 1e-12);
  assert.ok(Math.abs(sp.peakAmp - A) < 1e-9, 'peak amplitude ' + sp.peakAmp);
  assert.equal(sp.freqsHz.length, sp.amplitudes.length);
  assert.equal(VB.dftSpectrum(new Array(10).fill(3), fps).peakAmp, 0);
});

test('rigidFit: exact recovery of a rigid body motion and one-pass outlier trim', () => {
  const pts = [];
  for (let i = 0; i < 9; i++) pts.push({ x: 10 + i * 3, y: 20 + (i % 3) * 4 });
  const tx = 0.31, ty = -0.07, th = 0.012;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= pts.length; my /= pts.length;
  const flows = pts.map((p) => ({ u: tx - th * (p.y - my), v: ty + th * (p.x - mx), ok: true }));
  const r = VB.rigidFit(pts, flows);
  assert.ok(Math.abs(r.tx - tx) < 1e-12);
  assert.ok(Math.abs(r.ty - ty) < 1e-12);
  assert.ok(Math.abs(r.theta - th) < 1e-12);
  assert.equal(r.n, 9);
  // one gross outlier is trimmed and the fit survives
  const flows2 = flows.slice();
  flows2[4] = { u: flows[4].u + 5, v: flows[4].v - 4, ok: true };
  const r2 = VB.rigidFit(pts, flows2);
  assert.ok(Math.abs(r2.tx - tx) < 1e-6, 'trimmed tx ' + r2.tx);
  assert.ok(Math.abs(r2.ty - ty) < 1e-6);
  assert.ok(r2.n < 9);
});

test('templateCorrelation on the ideal tier: sub-pixel truth, spectrum and validity score', () => {
  const W = 128, H = 80, fps = 30, nFrames = 30;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(1.0 * Math.sin(2 * Math.PI * 1.0 * i / fps));
  const scene = SV.renderScene({
    width: W, height: H, fps, displacementPx: truth, seed: 20261215,
    target: { x: 30, y: 12, w: 68, h: 56, seed: 20261216 }, background: { seed: 20261217 },
  });
  const res = VB.templateCorrelation({
    frames: scene.frames, width: W, height: H, fps,
    targetROI: { x: 48, y: 22, w: 32, h: 36 }, backgroundROI: { x: 3, y: 12, w: 22, h: 56 },
    searchPx: 12, gsdMmPerPx: 3.04, validityParams: {},
  });
  assert.equal(res.baseline, 'template-correlation');
  assert.equal(res.displacementPx.length, nFrames);
  assert.ok(rmseVsTruth(res.displacementPx, truth) < 0.06, 'TC rmse ' + rmseVsTruth(res.displacementPx, truth));
  assert.ok(Math.abs(res.peakPx - 1.0) < 0.02, 'TC peak ' + res.peakPx);
  assert.ok(Math.abs(res.spectrum.peakHz - 1.0) < 0.6, 'TC spectrum peak ' + res.spectrum.peakHz);
  assert.ok(res.quality > 0.95);
  // mandatory outputs: displacement in mm, validity score E(d) (3.04 mm peak -> measurable)
  assert.ok(Math.abs(res.peakMm - res.peakPx * 3.04) < 1e-12);
  assert.equal(typeof res.validityScore, 'number');
  assert.ok(res.validityScore > 0);
  assert.equal(res.measurable, true);
  assert.ok(res.deltaMinMm > 1.4 && res.deltaMinMm < 1.6);
});

test('sparseOpticalFlow on the ideal tier: sub-pixel truth and corner/flow diagnostics', () => {
  const W = 128, H = 80, fps = 30, nFrames = 30;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(1.0 * Math.sin(2 * Math.PI * 1.0 * i / fps));
  const scene = SV.renderScene({
    width: W, height: H, fps, displacementPx: truth, seed: 20261215,
    target: { x: 30, y: 12, w: 68, h: 56, seed: 20261216 }, background: { seed: 20261217 },
  });
  const res = VB.sparseOpticalFlow({
    frames: scene.frames, width: W, height: H, fps,
    targetROI: { x: 48, y: 22, w: 32, h: 36 }, backgroundROI: { x: 3, y: 12, w: 22, h: 56 },
    searchPx: 12, gsdMmPerPx: 3.04, validityParams: {},
  });
  assert.equal(res.baseline, 'sparse-optical-flow');
  assert.equal(res.displacementPx.length, nFrames);
  assert.ok(rmseVsTruth(res.displacementPx, truth) < 0.03, 'SO rmse ' + rmseVsTruth(res.displacementPx, truth));
  assert.ok(Math.abs(res.peakPx - 1.0) < 0.03, 'SO peak ' + res.peakPx);
  assert.ok(res.featureCount >= 10, 'featureCount ' + res.featureCount);
  assert.ok(res.validFraction > 0.9);
  assert.ok(Math.abs(res.spectrum.peakHz - 1.0) < 0.6);
  assert.equal(typeof res.validityScore, 'number');
});

test('phaseMagnification wrapper: the tracked motion is divided by (1+alpha)', () => {
  const W = 128, H = 80, fps = 30, nFrames = 20;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(0.8 * Math.sin(2 * Math.PI * 1.0 * i / fps));
  const scene = SV.renderScene({
    width: W, height: H, fps, displacementPx: truth, seed: 20261215,
    target: { x: 30, y: 12, w: 68, h: 56, seed: 20261216 }, background: { seed: 20261217 },
  });
  const opts = {
    width: W, height: H, fps,
    targetROI: { x: 48, y: 22, w: 32, h: 36 }, backgroundROI: { x: 3, y: 12, w: 22, h: 56 },
    searchPx: 12, gsdMmPerPx: 3.04, validityParams: {},
  };
  const tc = VB.templateCorrelation(Object.assign({}, opts, { frames: scene.frames }));
  const pm = VB.phaseMagnification(scene.frames, 1, opts);
  assert.equal(pm.baseline, 'phase-magnification');
  assert.equal(pm.alphaGain, 2);
  assert.equal(pm.displacementPx.length, nFrames);
  for (let i = 0; i < nFrames; i++) {
    assert.ok(Math.abs(pm.displacementPx[i] - tc.displacementPx[i] / 2) < 1e-12);
  }
  assert.ok(Math.abs(pm.peakPx - tc.peakPx / 2) < 1e-12);
});

test('small degraded sweep: both JS baselines lose accuracy monotonically with the level', () => {
  const W = 128, H = 80, fps = 30, nFrames = 30;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(1.0 * Math.sin(2 * Math.PI * 1.0 * i / fps));
  const levels = [0, 0.5, 1.0];
  const tcErr = [], soErr = [];
  for (const level of levels) {
    const scene = SV.renderScene({
      width: W, height: H, fps, displacementPx: truth, seed: 20261215,
      target: { x: 30, y: 12, w: 68, h: 56, seed: 20261216 }, background: { seed: 20261217 },
      degrade: SV.degradePreset(level, { fps }),
    });
    const o = {
      frames: scene.frames, width: W, height: H, fps,
      targetROI: { x: 48, y: 22, w: 32, h: 36 }, backgroundROI: { x: 3, y: 12, w: 22, h: 56 },
      searchPx: 12,
    };
    tcErr.push(rmseVsTruth(VB.templateCorrelation(o).displacementPx, truth));
    soErr.push(rmseVsTruth(VB.sparseOpticalFlow(o).displacementPx, truth));
  }
  assert.ok(tcErr[0] <= 0.1, 'TC ideal rmse ' + tcErr[0]);
  assert.ok(soErr[0] <= 0.1, 'SO ideal rmse ' + soErr[0]);
  assert.ok(tcErr[0] < tcErr[1] && tcErr[1] < tcErr[2], 'TC sweep ' + tcErr.join(', '));
  assert.ok(soErr[0] < soErr[1] && soErr[1] < soErr[2], 'SO sweep ' + soErr.join(', '));
});

test('vendored phase_based bytes and provenance are pinned (MIT, upstream commit, sha256)', () => {
  const V = path.join(ROOT, 'tools', 'vendor', 'phase_based');
  const expected = {
    'LICENSE': '786354449fe1ba421e344329e9968009cd6a1793e7627bd5b2d8a9d114b8657b',
    'README.md': '7065f712700ab102447c9e1c60ff1d6490216e6835c60e86bb4c8a39d85631ef',
    'motion_magnification.py': '99fa0ccdded89420bd917b94b9c2413d63fbcf874b67f94f2448509641cdb24d',
    'phase_based_processing.py': 'd047b479d1da523db8b36b8d9972fa161ebf199c286fda030aa15be40ea82fca',
    'phase_utils.py': 'e41205c9bbe5aa6ed170b5edb537af55d6cb186812f7dd4bb428a0c738e167b0',
    'pyramid_utils.py': '5af2b6c8c588ae2268d16a9ba201848a11e6c989e606c17aa7e5dc8c4910d8e5',
    'steerable_pyramid.py': 'a0791d80236f303e4ce29c51e244a9fc1c577c597dc8aa1d1edaab24251b7135',
  };
  const vendorDoc = fs.readFileSync(path.join(V, 'VENDOR.md'), 'utf8');
  assert.match(vendorDoc, /1771e78c263c6422a316c939f842d0cb7d047b17/);
  assert.match(vendorDoc, /MIT/);
  for (const name of Object.keys(expected)) {
    const file = path.join(V, name);
    assert.ok(fs.existsSync(file), 'missing vendored file ' + name);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(sha, expected[name], name);
    assert.ok(vendorDoc.includes(expected[name]), 'VENDOR.md does not pin ' + name);
  }
  const wrapper = fs.readFileSync(path.join(ROOT, 'tools', 'phase-magnify.py'), 'utf8');
  assert.match(wrapper, /SteerablePyramid/);
  assert.match(wrapper, /PhaseBased/);
  assert.match(wrapper, /vendor/);
});
