// ================================================================
//  tests/synthetic-video.test.js — the deterministic synthetic-camera
//  renderer (public/synthetic-video.js, plan P2 / A-ring).
//  Anchors: rebuild determinism + seed sensitivity, the degradation
//  preset scale contract, the pixel truth / 8-bit quantisation contract,
//  common-mode camera shake (whole-image translation: with the
//  background ROI as reference the solver residual collapses; without
//  it the target track follows the shake), and the liveness of every
//  degradation (each one changes the frames against the ideal tier).
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SV = require(path.join(ROOT, 'public', 'synthetic-video.js'));
const VB = require(path.join(ROOT, 'public', 'video-baselines.js'));

function rms(a) {
  let s = 0;
  for (const v of a) s += v * v;
  return Math.sqrt(s / a.length);
}
function meanAbsDiffFrames(a, b) {
  let s = 0, n = 0;
  for (let f = 0; f < a.frames.length; f++) {
    for (let i = 0; i < a.frames[f].length; i++) { s += Math.abs(a.frames[f][i] - b.frames[f][i]); n++; }
  }
  return s / n;
}

const FPS = 30;

test('the renderer is deterministic and the seed changes the scene', () => {
  const W = 64, H = 48, nFrames = 10;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(Math.sin(2 * Math.PI * i / nFrames));
  const opts = { width: W, height: H, fps: FPS, displacementPx: truth, seed: 7, degrade: SV.degradePreset(0.5, { fps: FPS }) };
  const a = SV.renderScene(opts);
  const b = SV.renderScene(opts);
  const c = SV.renderScene(Object.assign({}, opts, { seed: 8 }));
  assert.equal(a.frames.length, nFrames);
  assert.equal(a.frames[0].length, W * H);
  for (let f = 0; f < nFrames; f++) {
    for (let i = 0; i < W * H; i++) assert.equal(a.frames[f][i], b.frames[f][i], 'rebuild differs at ' + f + ',' + i);
  }
  assert.ok(meanAbsDiffFrames(a, c) > 0.2, 'a different seed must change the scene');
  // default 8-bit quantisation: every pixel is an integer in [0,255]
  for (let f = 0; f < nFrames; f++) {
    for (let i = 0; i < W * H; i++) {
      const v = a.frames[f][i];
      assert.ok(v >= 0 && v <= 255 && v === Math.round(v), 'pixel not quantised: ' + v);
    }
  }
});

test('degradePreset scales linearly with the strength level and respects overrides', () => {
  const d0 = SV.degradePreset(0, { fps: FPS });
  assert.equal(d0.motionBlurS, 0);
  assert.equal(d0.rollingShutterS, 0);
  assert.equal(d0.aeDrift, 0);
  assert.equal(d0.focusBlurPx, 0);
  assert.equal(d0.focusScaleDrift, 0);
  assert.equal(d0.shakeJitterPx, 0);
  assert.equal(d0.shakeDriftPx, 0);
  assert.equal(d0.noiseSigma, 0);
  assert.equal(d0.jpegQuality, 0);
  assert.equal(d0.textureContrast, 1);
  assert.equal(d0.motionBlurSamples, 1);

  const d1 = SV.degradePreset(1, { fps: FPS });
  assert.equal(d1.motionBlurS, 0.6 / FPS);
  assert.equal(d1.rollingShutterS, 0.5 / FPS);
  assert.equal(d1.aeDrift, 0.25);
  assert.equal(d1.focusBlurPx, 1.2);
  assert.equal(d1.focusScaleDrift, 0.004);
  assert.equal(d1.shakeJitterPx, 0.8);
  assert.equal(d1.shakeDriftPx, 2.0);
  assert.equal(d1.noiseSigma, 2.5);
  assert.equal(d1.jpegQuality, 25);
  assert.equal(d1.textureContrast, 0.55);
  assert.equal(d1.motionBlurSamples, 4);

  const dHalf = SV.degradePreset(0.5, { fps: FPS });
  assert.ok(Math.abs(dHalf.motionBlurS - d1.motionBlurS / 2) < 1e-15);
  assert.ok(Math.abs(dHalf.aeDrift - d1.aeDrift / 2) < 1e-15);
  assert.ok(Math.abs(dHalf.noiseSigma - d1.noiseSigma / 2) < 1e-15);
  assert.ok(Math.abs(dHalf.textureContrast - (1 - 0.225)) < 1e-15);
  assert.equal(dHalf.jpegQuality, 60); // round(95 - 70*0.5)

  const ov = SV.degradePreset(1, { fps: FPS, overrides: { noiseSigma: 0.1, motionBlurS: 0 } });
  assert.equal(ov.noiseSigma, 0.1);
  assert.equal(ov.motionBlurS, 0);
});

test('truth units: displacementMm follows the GSD and quantize8 can be disabled', () => {
  const W = 64, H = 48, nFrames = 6;
  const truth = [0, 0.25, 0.5, 0.25, -0.25, -0.5];
  const scene = SV.renderScene({ width: W, height: H, fps: FPS, displacementPx: truth, seed: 11, gsdMmPerPx: 3.04 });
  assert.ok(scene.truth.displacementMm);
  for (let i = 0; i < nFrames; i++) assert.ok(Math.abs(scene.truth.displacementMm[i] - truth[i] * 3.04) < 1e-12);
  assert.equal(scene.truth.displacementPx[3], 0.25);
  const raw = SV.renderScene({ width: W, height: H, fps: FPS, displacementPx: truth, seed: 11, quantize8: false });
  let fractional = 0;
  for (const v of raw.frames[1]) if (v !== Math.round(v)) fractional++;
  assert.ok(fractional > 0, 'quantize8:false must keep the bilinear float values');
});

test('camera shake is common-mode: the background ROI removes it, target-only tracking follows it', () => {
  const W = 128, H = 80, nFrames = 30;
  const zeros = new Array(nFrames).fill(0);
  const scene = SV.renderScene({
    width: W, height: H, fps: FPS, displacementPx: zeros, seed: 20261215,
    target: { x: 30, y: 12, w: 68, h: 56, seed: 20261216 },
    background: { seed: 20261217 },
    degrade: { shakeJitterPx: 0.8, shakeDriftPx: 2.0, shakeSeed: 4242 },
  });
  const base = {
    frames: scene.frames, width: W, height: H, fps: FPS,
    targetROI: { x: 48, y: 22, w: 32, h: 36 }, searchPx: 12,
  };
  const withBg = VB.templateCorrelation(Object.assign({}, base, { backgroundROI: { x: 3, y: 12, w: 22, h: 56 } }));
  const noBg = VB.templateCorrelation(base);
  const rWith = rms(withBg.displacementPx), rNo = rms(noBg.displacementPx);
  assert.ok(rNo > 1.5, 'target-only track must see the shake, got rms ' + rNo);
  assert.ok(rWith < 0.5, 'background subtraction residual must be small, got rms ' + rWith);
  assert.ok(rNo / rWith > 3, 'background subtraction must remove most of the common-mode motion');
});

test('every degradation is live: each changes the frames against the ideal tier', () => {
  const W = 64, H = 48, nFrames = 8;
  const truth = [];
  for (let i = 0; i < nFrames; i++) truth.push(Math.sin(2 * Math.PI * i / nFrames));
  const base = SV.renderScene({ width: W, height: H, fps: FPS, displacementPx: truth, seed: 1 });
  const degs = {
    motionBlur: { motionBlurS: 0.02, motionBlurSamples: 4 },
    rollingShutter: { rollingShutterS: 0.016 },
    autoExposure: { aeDrift: 0.25 },
    focusBlur: { focusBlurPx: 1.2 },
    focusScaleDrift: { focusScaleDrift: 0.004 },
    cameraShake: { shakeJitterPx: 0.8, shakeDriftPx: 2.0 },
    noise: { noiseSigma: 2.5 },
    jpeg: { jpegQuality: 25 },
    textureContrast: { textureContrast: 0.55 },
  };
  for (const k of Object.keys(degs)) {
    const d = SV.renderScene({ width: W, height: H, fps: FPS, displacementPx: truth, seed: 1, degrade: degs[k] });
    const mad = meanAbsDiffFrames(base, d);
    assert.ok(mad > 0.1, k + ' is inert (mean abs diff ' + mad + ')');
  }
});
