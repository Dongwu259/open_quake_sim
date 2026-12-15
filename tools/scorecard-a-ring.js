#!/usr/bin/env node
// ==================================================================
//  tools/scorecard-a-ring.js — the A-ring (synthetic in-the-loop)
//  imaging scorecard: simulator synthetic ground motion → SDOF
//  structural-response truth → synthetic camera frames (ideal tier +
//  degraded presets) → three baseline inverse solvers → error /
//  spectrum / validity score against the render truth.
//
//  PRE-REGISTERED GATES (fixed in this file before the report-generating
//  run; the frozen report is tools/data/a-ring-report.json):
//    H1 (ideal noise floor, plan §11 A-ring pass gate): for EVERY baseline,
//       the median RMSE over the 3 fixed scene seeds at degradation level 0
//       is ≤ 0.10 px = 2 × the plan's illustrative sub-pixel tracking noise
//       sigma_sub = 0.05 px ("ideal-tier error of the same order as the
//       theoretical noise floor").
//    H2 (degraded monotonicity, plan §11 A-ring pass gate): for EVERY
//       baseline, the median RMSE over the 3 seeds is non-decreasing across
//       the 5 degradation levels [0, 0.25, 0.5, 0.75, 1.0] — Spearman rank
//       correlation between level and median RMSE >= 0.9 AND medianRMSE(level 1)
//       > medianRMSE(level 0).
//    H3 (outputs contract, structural): every baseline result carries the
//       three mandatory outputs of plan §7 — the displacement time series,
//       its DFT spectrum, and the validity score E(d) from the uncertainty
//       budget (public/measurement-validity.js) — checked per run.
//  Recorded diagnostics (no gate): amplitude relative error, spectral peak
//  deviation (Hz), validity score / measurable at the measured peak.
//  A failed gate is recorded as FAIL as measured (never tuned away);
//  verdicts are frozen in the report and locked by
//  tests/a-ring-report.test.js.
//
//  Fixed scenario: simulator waveform Physics.synthesizeWaveform(M5.0,
//  R=50 km, depth 10 km, Vs30=400, seed 424242, 100 Hz) scaled to the GMPE
//  median PGA (zhao2006, 13.89 gal) → SDOF T=0.50 s, damping 0.05
//  (public/sdof.js) → structural displacement sampled at 30 fps,
//  GSD 3.04 mm/px (MeasurementValidity defaults) → peak 0.5667 px
//  = 1.72 mm (above the example delta_min 1.49 mm).
//  Scene: 128×80 px, target patch x=30,y=12,w=68,h=56, background texture;
//  target ROI (48,22,32,36), background ROI (3,12,22,56), search 12 px.
//  Seeds: [20261215, 20261216, 20261217] (scene seed s, target s+101,
//  background s+202, shake s+7).
//  Baselines: templateCorrelation, sparseOpticalFlow (pure JS) and
//  phaseMagnification (vendored open-source phase_based via
//  tools/phase-magnify.py: alpha=2, band 1–3 Hz, sigma=2, attenuate=False;
//  if the Python stack is unavailable the phase baseline is recorded as
//  skipped, never silently faked).
//
//  Usage:
//    node tools/scorecard-a-ring.js [--write] [--skip-phase]
//  With --write the report is written to tools/data/a-ring-report.json.
// ==================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const Physics = require(path.join(ROOT, 'public', 'physics.js'));
const SDOF = require(path.join(ROOT, 'public', 'sdof.js'));
const SV = require(path.join(ROOT, 'public', 'synthetic-video.js'));
const VB = require(path.join(ROOT, 'public', 'video-baselines.js'));
const MV = require(path.join(ROOT, 'public', 'measurement-validity.js'));

const OUT = path.join(ROOT, 'tools', 'data', 'a-ring-report.json');
const WRITE = process.argv.includes('--write');
const SKIP_PHASE = process.argv.includes('--skip-phase');

// ---- frozen scenario constants ----
const SCENARIO = {
  motion: { mw: 5.0, distKm: 50, depthKm: 10, vs30: 400, seed: 424242, gmpModel: 'zhao2006', sampleRateHz: 100 },
  structure: { model: 'sdof-nigam-jennings-v1', periodSec: 0.50, damping: 0.05 },
  video: {
    width: 128, height: 80, fps: 30,
    target: { x: 30, y: 12, w: 68, h: 56 },
    backgroundSeedOffset: 202, targetSeedOffset: 101, shakeSeedOffset: 7,
    targetROI: { x: 48, y: 22, w: 32, h: 36 },
    backgroundROI: { x: 3, y: 12, w: 22, h: 56 },
    searchPx: 12,
  },
  gsdMmPerPx: MV.budget().gsdMmPerPx,
  levels: [0, 0.25, 0.5, 0.75, 1.0],
  seeds: [20261215, 20261216, 20261217],
  phase: { alpha: 2, freqLo: 1.0, freqHi: 3.0, sigma: 2.0, attenuate: false },
};

const GATES = {
  H1: 'ideal-tier median RMSE over the 3 seeds <= 0.10 px (= 2 x sigma_sub 0.05 px) for every baseline',
  H2: 'degraded-tier median RMSE non-decreasing over levels [0,0.25,0.5,0.75,1.0] for every baseline (Spearman >= 0.9 and last > first)',
  H3: 'every baseline result carries displacement series + DFT spectrum + validity score E(d)',
};

function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

function spearmanRanks(a, b) {
  // no ties expected over 5 levels; rank ascending
  const rank = (arr) => {
    const idx = arr.map((v, i) => ({ v, i })).sort((x, y) => x.v - y.v);
    const r = new Array(arr.length);
    idx.forEach((it, k) => { r[it.i] = k + 1; });
    return r;
  };
  const ra = rank(a), rb = rank(b), n = a.length;
  let d2 = 0;
  for (let i = 0; i < n; i++) d2 += (ra[i] - rb[i]) ** 2;
  return 1 - 6 * d2 / (n * (n * n - 1));
}

function buildTruth() {
  const m = SCENARIO.motion, st = SCENARIO.structure, v = SCENARIO.video;
  const medPGA = Physics.calcPGA(m.mw, m.distKm, m.gmpModel, m.depthKm, m.mw, m.mw, 'crustal',
    null, null, null, null, m.vs30, 0, 90);
  const dur = Math.min(Physics.physicalDuration(m.mw, m.distKm, 10), 40);
  const w = Physics.synthesizeWaveform(m.mw, m.distKm, 10, 1.0, dur, m.sampleRateHz, m.seed);
  let pk = 0;
  for (const s of w) pk = Math.max(pk, Math.abs(s.a));
  const acc = w.map((s) => s.a / pk * medPGA);
  const h = SDOF.history(acc, m.sampleRateHz, st.periodSec, st.damping);
  const nFrames = Math.floor((h.dispCm.length - 1) / m.sampleRateHz * v.fps) + 1;
  const truthPx = [], truthMm = [];
  for (let i = 0; i < nFrames; i++) {
    const idx = i / v.fps * m.sampleRateHz;
    const i0 = Math.floor(idx), f = idx - i0;
    const cm = i0 + 1 < h.dispCm.length ? h.dispCm[i0] * (1 - f) + h.dispCm[i0 + 1] * f : h.dispCm[h.dispCm.length - 1];
    const mm = cm * 10;
    truthMm.push(mm);
    truthPx.push(mm / SCENARIO.gsdMmPerPx);
  }
  return {
    motion: m, structure: st,
    medianPgaGal: +medPGA.toFixed(4),
    durationS: +(h.dispCm.length / m.sampleRateHz).toFixed(3),
    nFrames, fps: v.fps, gsdMmPerPx: SCENARIO.gsdMmPerPx,
    peakPx: Math.max(...truthPx.map(Math.abs)),
    peakMm: Math.max(...truthMm.map(Math.abs)),
    truthPx, truthMm,
  };
}

function renderCase(truthPx, seed, level) {
  const v = SCENARIO.video;
  const degrade = SV.degradePreset(level, { fps: v.fps, shakeSeed: seed + v.shakeSeedOffset });
  const scene = SV.renderScene({
    width: v.width, height: v.height, fps: v.fps, displacementPx: truthPx, seed,
    target: { x: v.target.x, y: v.target.y, w: v.target.w, h: v.target.h, seed: seed + v.targetSeedOffset },
    background: { seed: seed + v.backgroundSeedOffset },
    degrade,
  });
  return { scene, degrade };
}

function scoreRun(truthPx, result, fps) {
  const tr0 = truthPx[0];
  let se = 0, maxEst = 0, maxTruth = 0;
  for (let i = 0; i < truthPx.length; i++) {
    const tt = truthPx[i] - tr0;
    const e = result.displacementPx[i] - tt;
    se += e * e;
    if (Math.abs(result.displacementPx[i]) > maxEst) maxEst = Math.abs(result.displacementPx[i]);
    if (Math.abs(tt) > maxTruth) maxTruth = Math.abs(tt);
  }
  const rmsePx = Math.sqrt(se / truthPx.length);
  const specTruth = VB.dftSpectrum(truthPx.map((v) => v - tr0), fps);
  const specEst = result.spectrum || VB.dftSpectrum(result.displacementPx, fps);
  const peakMm = maxEst * SCENARIO.gsdMmPerPx;
  const vrow = MV.validity(peakMm, {});
  const hasContract = Array.isArray(result.displacementPx) && result.displacementPx.length === truthPx.length &&
    !!result.spectrum && typeof result.validityScore === 'number';
  return {
    rmsePx: +rmsePx.toFixed(6),
    ampRelErr: +((maxEst - maxTruth) / maxTruth).toFixed(4),
    peakEstPx: +maxEst.toFixed(4),
    peakTruthPx: +maxTruth.toFixed(4),
    specPeakEstHz: +specEst.peakHz.toFixed(4),
    specPeakTruthHz: +specTruth.peakHz.toFixed(4),
    specPeakDiffHz: +Math.abs(specEst.peakHz - specTruth.peakHz).toFixed(4),
    validityScore: +vrow.E.toFixed(4),
    measurable: vrow.measurable,
    outputsContract: hasContract,
  };
}

function baseOpts(truthPx) {
  const v = SCENARIO.video;
  return {
    width: v.width, height: v.height, fps: v.fps,
    targetROI: v.targetROI, backgroundROI: v.backgroundROI, searchPx: v.searchPx,
    gsdMmPerPx: SCENARIO.gsdMmPerPx, validityParams: {},
    // truth grid (not part of the solver options)
    _nFrames: truthPx.length,
  };
}

function summarizeBaseline(label, rows) {
  const levels = SCENARIO.levels;
  const medians = levels.map((lv) => median(rows.filter((r) => r.level === lv).map((r) => r.rmsePx)));
  const medAmp = levels.map((lv) => median(rows.filter((r) => r.level === lv).map((r) => r.ampRelErr)));
  const ideal = medians[0];
  const spearman = spearmanRanks(levels, medians);
  const h1 = ideal <= 0.10;
  const h2 = spearman >= 0.9 && medians[medians.length - 1] > medians[0];
  const h3 = rows.every((r) => r.outputsContract);
  return {
    label,
    rows,
    perLevelMedianRmsePx: levels.reduce((o, lv, i) => { o[String(lv)] = +medians[i].toFixed(6); return o; }, {}),
    perLevelMedianAmpRelErr: levels.reduce((o, lv, i) => { o[String(lv)] = +medAmp[i].toFixed(4); return o; }, {}),
    gates: {
      H1: { pass: h1, threshold: 0.10, medianIdealRmsePx: +ideal.toFixed(6) },
      H2: { pass: h2, spearman: +spearman.toFixed(4), medians: medians.map((v) => +v.toFixed(6)) },
      H3: { pass: h3 },
    },
  };
}

function phaseMagnify(scene, truthPx) {
  // dump raw frames and call the vendored phase_based wrapper
  const v = SCENARIO.video;
  const pH = SCENARIO.phase;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-aring-phase-'));
  const framesPath = path.join(dir, 'frames.bin');
  const metaPath = path.join(dir, 'meta.json');
  const outPath = path.join(dir, 'magnified.bin');
  const nFrames = scene.frames.length, W = v.width, H = v.height;
  const buf = Buffer.alloc(nFrames * H * W * 4);
  let off = 0;
  for (const fr of scene.frames) for (let i = 0; i < fr.length; i++) { buf.writeFloatLE(fr[i], off); off += 4; }
  fs.writeFileSync(framesPath, buf);
  fs.writeFileSync(metaPath, JSON.stringify({ nFrames, height: H, width: W, fps: v.fps }));
  const args = [path.join(ROOT, 'tools', 'phase-magnify.py'),
    '--in', framesPath, '--meta', metaPath, '--out', outPath,
    '--alpha', String(pH.alpha), '--lo', String(pH.freqLo), '--hi', String(pH.freqHi),
    '--sigma', String(pH.sigma), '--attenuate', pH.attenuate ? 'True' : 'False',
    '--device', 'cpu'];
  const r = spawnSync('python', ['-I', '-B'].concat(args), { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0 || !fs.existsSync(outPath)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    return { ok: false, error: (r.stderr || r.error || ('exit ' + r.status)).toString().slice(0, 400) };
  }
  const mb = fs.readFileSync(outPath);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  const arr = new Float32Array(mb.buffer, mb.byteOffset, mb.length / 4);
  const frames = [];
  for (let f = 0; f < nFrames; f++) frames.push(arr.slice(f * W * H, (f + 1) * W * H));
  let info = null;
  try { info = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch (e) {}
  return { ok: true, frames, info };
}

function main() {
  const t0 = Date.now();
  const truth = buildTruth();
  const opts = baseOpts(truth.truthPx);
  const out = {
    schema: 'quake-sim-a-ring-report-v1',
    generatedAt: new Date().toISOString(),
    preRegistered: { gates: GATES, timingNote: 'gates fixed in tools/scorecard-a-ring.js before the report-generating run' },
    scenario: {
      motion: truth.motion, structure: truth.structure, video: { ...SCENARIO.video, gsdMmPerPx: SCENARIO.gsdMmPerPx },
      medianPgaGal: truth.medianPgaGal, durationS: truth.durationS, nFrames: truth.nFrames,
      peakPx: +truth.peakPx.toFixed(4), peakMm: +truth.peakMm.toFixed(4),
      levels: SCENARIO.levels, seeds: SCENARIO.seeds,
      phase: SCENARIO.phase,
    },
    baselines: {},
    notes: [],
  };

  const rowsTC = [], rowsSO = [], rowsPM = [];
  let phaseAvailable = !SKIP_PHASE;
  let phaseError = null;

  for (const seed of SCENARIO.seeds) {
    for (const level of SCENARIO.levels) {
      const { scene } = renderCase(truth.truthPx, seed, level);
      const o = Object.assign({}, opts, { frames: scene.frames });
      const tc = VB.templateCorrelation(o);
      const so = VB.sparseOpticalFlow(o);
      const rowBase = { seed, level };
      const sTC = scoreRun(truth.truthPx, tc, SCENARIO.video.fps);
      const sSO = scoreRun(truth.truthPx, so, SCENARIO.video.fps);
      rowsTC.push(Object.assign({}, rowBase, sTC, { nccMean: +tc.quality.toFixed(4) }));
      rowsSO.push(Object.assign({}, rowBase, sSO, { featureCount: so.featureCount, validFraction: +so.validFraction.toFixed(3) }));
      console.log(`seed ${seed} level ${level}: TC rmse ${sTC.rmsePx.toFixed(4)} | SO rmse ${sSO.rmsePx.toFixed(4)}`);
      if (phaseAvailable) {
        // magnify the same rendered frames by the vendored open-source implementation
        const mres = phaseMagnify(scene, truth.truthPx);
        if (!mres.ok) {
          phaseAvailable = false;
          phaseError = mres.error;
          console.log('  phase skipped:', phaseError);
        } else {
          const pm = VB.phaseMagnification(mres.frames, SCENARIO.phase.alpha, o);
          const sPM = scoreRun(truth.truthPx, pm, SCENARIO.video.fps);
          rowsPM.push(Object.assign({}, rowBase, sPM, { nccMean: +pm.quality.toFixed(4), alpha: SCENARIO.phase.alpha }));
          console.log(`  phase rmse ${sPM.rmsePx.toFixed(4)} (ncc ${pm.quality.toFixed(3)})`);
        }
      }
    }
  }

  out.baselines.templateCorrelation = summarizeBaseline('template-correlation', rowsTC);
  out.baselines.sparseOpticalFlow = summarizeBaseline('sparse-optical-flow', rowsSO);
  if (phaseAvailable && rowsPM.length === SCENARIO.seeds.length * SCENARIO.levels.length) {
    out.baselines.phaseMagnification = summarizeBaseline('phase-magnification', rowsPM);
  } else {
    out.baselines.phaseMagnification = {
      label: 'phase-magnification', skipped: true, reason: phaseError || 'phase runs incomplete',
      rows: rowsPM, gateNote: 'phase baseline unavailable — H1/H2 evaluated over the available baselines only',
    };
     out.notes.push('phaseMagnification skipped: ' + (phaseError || 'incomplete'));
  }

  const evaluated = Object.keys(out.baselines).filter((k) => !out.baselines[k].skipped);
  const verdict = (g) => evaluated.every((k) => out.baselines[k].gates[g].pass) ? 'PASS' : 'FAIL';
  out.verdicts = { H1: verdict('H1'), H2: verdict('H2'), H3: verdict('H3') };
  out.notes.push('scenario truth = simulator synthetic motion (M5.0 R50 km Vs30 400) → SDOF T=0.50 s → 30 fps displacement truth at GSD 3.04 mm/px; peak ' + truth.peakPx.toFixed(4) + ' px (' + truth.peakMm.toFixed(3) + ' mm)');
  out.notes.push('H1 threshold 0.10 px = 2 x the plan example sigma_sub 0.05 px; the phase-based baseline adds the linearisation error of the magnification approximation, expected to sit near sigma_sub');
  out.notes.push('elapsed seconds: ' + ((Date.now() - t0) / 1000).toFixed(1));

  if (WRITE) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
    const sha = crypto.createHash('sha256').update(fs.readFileSync(OUT)).digest('hex');
    console.log('wrote', OUT, 'sha256', sha.slice(0, 16));
  }
  console.log('verdicts:', JSON.stringify(out.verdicts));
  for (const k of Object.keys(out.baselines)) {
    const b = out.baselines[k];
    if (b.skipped) { console.log(k, 'SKIPPED'); continue; }
    console.log(k, 'H1', b.gates.H1.pass, b.gates.H1.medianIdealRmsePx, '| H2', b.gates.H2.pass, 'rho', b.gates.H2.spearman, JSON.stringify(b.gates.H2.medians));
  }
}

main();
