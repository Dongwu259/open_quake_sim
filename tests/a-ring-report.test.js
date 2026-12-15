// ================================================================
//  tests/a-ring-report.test.js — the frozen A-ring scorecard report
//  (tools/data/a-ring-report.json, written by tools/scorecard-a-ring.js).
//  Locks: the pre-registered gates, the fixed scenario, the frozen
//  verdicts (all PASS as measured), the per-level median recomputation
//  from the stored rows, the Spearman monotonicity logic, the
//  equivalence between the stored verdicts and the per-baseline gates,
//  and the engine anchor: the scenario truth peak is recomputed from
//  Physics.synthesizeWaveform + SDOF.history + the 30 fps sampling and
//  the GSD conversion (the frozen report cannot drift from the engine).
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const Physics = require(path.join(ROOT, 'public', 'physics.js'));
const SDOF = require(path.join(ROOT, 'public', 'sdof.js'));
const MV = require(path.join(ROOT, 'public', 'measurement-validity.js'));
const REPORT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'a-ring-report.json'), 'utf8'));

function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}
function spearman(levels, vals) {
  const rank = (arr) => {
    const idx = arr.map((v, i) => ({ v, i })).sort((x, y) => x.v - y.v);
    const r = new Array(arr.length);
    idx.forEach((it, k) => { r[it.i] = k + 1; });
    return r;
  };
  const ra = rank(levels), rb = rank(vals), n = levels.length;
  let d2 = 0;
  for (let i = 0; i < n; i++) d2 += (ra[i] - rb[i]) ** 2;
  return 1 - 6 * d2 / (n * (n * n - 1));
}

test('the frozen report carries the schema, the pre-registered gates and the fixed scenario', () => {
  assert.equal(REPORT.schema, 'quake-sim-a-ring-report-v1');
  assert.ok(REPORT.preRegistered.gates.H1.includes('0.10'));
  assert.ok(REPORT.preRegistered.gates.H2.includes('Spearman'));
  assert.ok(REPORT.preRegistered.gates.H3.includes('validity score'));
  const sc = REPORT.scenario;
  assert.equal(sc.motion.mw, 5.0);
  assert.equal(sc.motion.distKm, 50);
  assert.equal(sc.motion.depthKm, 10);
  assert.equal(sc.motion.vs30, 400);
  assert.equal(sc.motion.seed, 424242);
  assert.equal(sc.structure.periodSec, 0.5);
  assert.equal(sc.structure.damping, 0.05);
  assert.equal(sc.video.fps, 30);
  assert.ok(Math.abs(sc.video.gsdMmPerPx - MV.budget().gsdMmPerPx) < 1e-12);
  assert.deepEqual(sc.levels, [0, 0.25, 0.5, 0.75, 1.0]);
  assert.deepEqual(sc.seeds, [20261215, 20261216, 20261217]);
  assert.equal(sc.nFrames, 103);
  assert.equal(sc.phase.alpha, 2);
  assert.equal(sc.phase.attenuate, false);
});

test('the scenario truth peak is reproduced from the engine (Physics + SDOF + 30 fps + GSD)', () => {
  const sc = REPORT.scenario;
  const m = sc.motion, st = sc.structure;
  const med = Physics.calcPGA(m.mw, m.distKm, m.gmpModel, m.depthKm, m.mw, m.mw, 'crustal',
    null, null, null, null, m.vs30, 0, 90);
  assert.equal(+med.toFixed(4), sc.medianPgaGal);
  const dur = Math.min(Physics.physicalDuration(m.mw, m.distKm, 10), 40);
  const w = Physics.synthesizeWaveform(m.mw, m.distKm, 10, 1.0, dur, m.sampleRateHz, m.seed);
  let pk = 0;
  for (const s of w) pk = Math.max(pk, Math.abs(s.a));
  const acc = w.map((s) => s.a / pk * med);
  const h = SDOF.history(acc, m.sampleRateHz, st.periodSec, st.damping);
  const nFrames = Math.floor((h.dispCm.length - 1) / m.sampleRateHz * sc.video.fps) + 1;
  assert.equal(nFrames, sc.nFrames);
  const px = [];
  for (let i = 0; i < nFrames; i++) {
    const idx = i / sc.video.fps * m.sampleRateHz;
    const i0 = Math.floor(idx), f = idx - i0;
    const cm = i0 + 1 < h.dispCm.length ? h.dispCm[i0] * (1 - f) + h.dispCm[i0 + 1] * f : h.dispCm[h.dispCm.length - 1];
    px.push(cm * 10 / sc.video.gsdMmPerPx);
  }
  const peakPx = Math.max(...px.map(Math.abs));
  const peakMm = peakPx * sc.video.gsdMmPerPx;
  assert.ok(Math.abs(peakPx - sc.peakPx) < 1e-3, 'peakPx ' + peakPx + ' vs ' + sc.peakPx);
  assert.ok(Math.abs(peakMm - sc.peakMm) < 1e-3, 'peakMm ' + peakMm + ' vs ' + sc.peakMm);
});

test('every baseline: 15 rows, the stored medians and gates recompute, all three verdicts PASS', () => {
  const levels = REPORT.scenario.levels, seeds = REPORT.scenario.seeds;
  const gsd = REPORT.scenario.video.gsdMmPerPx;
  const names = ['templateCorrelation', 'sparseOpticalFlow', 'phaseMagnification'];
  for (const name of names) {
    const b = REPORT.baselines[name];
    assert.ok(b, 'missing baseline ' + name);
    assert.ok(!b.skipped, name + ' must not be skipped in the frozen report');
    assert.equal(b.rows.length, levels.length * seeds.length);
    for (const r of b.rows) {
      assert.ok(seeds.includes(r.seed));
      assert.ok(levels.includes(r.level));
      assert.equal(r.outputsContract, true);
      assert.equal(typeof r.rmsePx, 'number');
      assert.equal(typeof r.ampRelErr, 'number');
      assert.equal(typeof r.specPeakDiffHz, 'number');
      // validity score recomputed from the stored peak estimate
      const v = MV.validity(r.peakEstPx * gsd, {});
      assert.ok(Math.abs(v.E - r.validityScore) < 2e-3, name + ' validity E ' + v.E + ' vs ' + r.validityScore);
      assert.equal(v.measurable, r.measurable);
    }
    // stored per-level medians recompute from the rows
    const medians = levels.map((lv) => median(b.rows.filter((r) => r.level === lv).map((r) => r.rmsePx)));
    levels.forEach((lv, i) => {
      assert.ok(Math.abs(b.perLevelMedianRmsePx[String(lv)] - medians[i]) < 1e-6, name + ' median at level ' + lv);
    });
    assert.ok(b.perLevelMedianRmsePx['0'] <= 0.10, name + ' ideal median ' + b.perLevelMedianRmsePx['0']);
    for (let i = 1; i < levels.length; i++) {
      assert.ok(b.perLevelMedianRmsePx[String(levels[i])] >= b.perLevelMedianRmsePx[String(levels[i - 1])],
        name + ' medians not non-decreasing at ' + levels[i]);
    }
    assert.equal(b.gates.H1.pass, medians[0] <= 0.10);
    assert.equal(b.gates.H1.threshold, 0.10);
    assert.ok(Math.abs(b.gates.H1.medianIdealRmsePx - medians[0]) < 1e-6);
    const rho = spearman(levels, medians);
    assert.equal(b.gates.H2.pass, rho >= 0.9 && medians[medians.length - 1] > medians[0]);
    assert.ok(Math.abs(b.gates.H2.spearman - rho) < 1e-9);
    assert.equal(b.gates.H2.pass, true);
    assert.equal(b.gates.H3.pass, true);
    // ideal tier error is the same order as the plan's sigma_sub (0.05 px)
    assert.ok(b.perLevelMedianRmsePx['0'] < 0.1);
  }
  // the phase rows carry the alpha they were produced with
  for (const r of REPORT.baselines.phaseMagnification.rows) assert.equal(r.alpha, 2);
  // verdicts are the AND over the three baselines
  for (const g of ['H1', 'H2', 'H3']) {
    const expect = names.every((n) => REPORT.baselines[n].gates[g].pass) ? 'PASS' : 'FAIL';
    assert.equal(REPORT.verdicts[g], expect);
  }
  assert.deepEqual(REPORT.verdicts, { H1: 'PASS', H2: 'PASS', H3: 'PASS' });
});
