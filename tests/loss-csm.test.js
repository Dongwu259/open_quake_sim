// ================================================================
//  tests/loss-csm.test.js — v7.2.1 C3 follow-up (1): the FEMA Hazus 6.1
//  capacity-spectrum method (Sections 5.4.1, 5.6.1) on our PSHA hazard.
//  Locks: the pinned capacity / degradation / nonstructural data file (the
//  manual's own rules re-derived in JS), the Newmark-Hall reduction factors,
//  the capacity-curve integral and hysteresis loop area against INDEPENDENT
//  numeric references (the first scoring run was voided by a wrong constant
//  there), elastic and elastoplastic closed-form performance points, random
//  fixed points, the response integrator against the first pilot's
//  integrator, and the frozen California report (verdicts frozen as measured)
//  with a live replay of Los Angeles.
//  Run with:  node --test tests/loss-csm.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..');
const Loss = require('../public/loss-estimation.js');
const CSM = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-csm.json'), 'utf8'));
const HAZUS = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json'), 'utf8'));
const Scorecard = require('../tools/scorecard-loss-california-csm.js');
const LEVELS = ['SC', 'VC', 'HC', 'MC', 'LC', 'PC'];
const TYPES = Object.keys(CSM.capacity.HC);
const BE = Loss.DEFAULT_ELASTIC_DAMPING_PCT;
const TVD = Loss.DEFAULT_TVD_SEC;
const G = Loss.G_IN_PER_S2;
const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
const numericIntegral = (f, d, n) => { const h = d / n; let s = 0.5 * (f(0) + f(d)); for (let i = 1; i < n; i++) s += f(i * h); return s * h; };
/** Independent Masing loop area: dense trapezoid of U(x) - L(x) on [-D, D]. */
function masingNumeric(a, d, n) {
  const A = a(d), h = 2 * d / n, width = (x) => 4 * a(0.5 * (x + d)) - 2 * A;
  let s = 0.5 * (width(-d) + width(d));
  for (let i = 1; i < n; i++) s += width(-d + i * h);
  return s * h;
}
let seed = 20261206;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
/** A performance point must lie on the capacity curve and on the demand reduced for its own damping. */
function fixedPointResidual(curve, sas, sa1, opts) {
  const pp = Loss.performancePoint(curve, sas, sa1, opts);
  const dem = Loss.demandSpectrum(sas, sa1, Loss.effectiveDamping(curve, pp.dIn, opts.k, opts.elasticDampingPct), opts.tvdSec);
  const onCap = Math.abs(pp.aG - curve.ordinate(pp.dIn));
  // on the constant-displacement branch, below its top: a legitimate fixed point
  const onBranch = pp.dIn >= dem.dEndIn * (1 - 1e-9) && dem.dEndIn > dem.d1In && pp.aG <= dem.topAtEndG * (1 + 1e-12);
  const s = dem.sa(pp.dIn);
  const onDem = onBranch ? 0 : (s == null ? Infinity : Math.abs(s - pp.aG) / Math.max(pp.aG, 1e-300));
  // the smallest intersection: just inside the point the demand is still above the capacity
  const g = (d) => { const r = Loss.demandSpectrum(sas, sa1, Loss.effectiveDamping(curve, d, opts.k, opts.elasticDampingPct), opts.tvdSec).sa(d); return (r == null ? 0 : r) - curve.ordinate(d); };
  const inside = pp.dIn > 1e-9 ? g(pp.dIn * (1 - 1e-9)) : 1;
  return { pp, onCap, onDem, onBranch, inside, range: pp.dIn >= 0 && pp.dIn <= dem.dEndIn * (1 + 1e-12) };
}

test('data pin: hazus-csm.json identity, row counts, the manual\'s own rules re-derived in JS', () => {
  assert.equal(CSM.schema, 'quake-sim-hazus-csm-v1');
  assert.equal(CSM.provenance.source.sha256, HAZUS.provenance.source.sha256, 'same pinned manual as the fragility file');
  assert.equal(CSM.provenance.source.sha256, '59b7e55aac842e0c1b8185ef76f58172496e50f52b615af613c359a10f095754');
  assert.deepEqual(CSM.provenance.designLevels, LEVELS);
  assert.deepEqual(CSM.provenance.durations, ['short', 'moderate', 'long']);
  assert.deepEqual(CSM.provenance.validation.rowCounts, {
    capacity: { SC: 36, VC: 36, HC: 36, MC: 36, LC: 36, PC: 36 }, degradationK: 36,
    driftSensitive: { '5-24': 36, '5-25': 36, '5-26': 36, '5-27': 36 },
    accelSensitive: { '5-29': 36, '5-30': 36, '5-31': 36, '5-32': 36, '5-33': 36, '5-34': 36 },
    repairCost: { structural: 28, acceleration: 28, drift: 28 }
  });
  assert.deepEqual(CSM.capacity.HC.W1, { dyIn: 0.48, ayG: 0.4, duIn: 11.51, auG: 1.2, notPermittedByCurrentCode: false });
  assert.deepEqual(CSM.capacity.PC.URML, { dyIn: 0.24, ayG: 0.2, duIn: 2.397, auG: 0.4, notPermittedByCurrentCode: false });
  assert.equal(CSM.capacity.HC.URML.notPermittedByCurrentCode, true, 'URM is not permitted by current code: asterisked in Table 5-12');
  assert.deepEqual(CSM.degradationK.W1, { SC: [1, 0.8, 0.5], VC: [1, 0.8, 0.5], HC: [1, 0.8, 0.5], MC: [0.9, 0.6, 0.3], LC: [0.7, 0.4, 0.2], PC: [0.5, 0.3, 0.1] });
  assert.deepEqual(CSM.degradationK.W2.PC, [0.4, 0.2, 0], 'k = 0.00 for pre-code W2 under long shaking');
  assert.deepEqual(CSM.nonstructuralDrift.driftRatio, [0.004, 0.008, 0.025, 0.05]);
  assert.deepEqual(CSM.nonstructuralAccel.pfaG, { SC: [0.45, 0.9, 1.8, 3.6], VC: [0.39, 0.78, 1.56, 3.12], HC: [0.3, 0.6, 1.2, 2.4], MC: [0.25, 0.5, 1, 2], LC: [0.2, 0.4, 0.8, 1.6], PC: [0.2, 0.4, 0.8, 1.6] });
  assert.deepEqual(CSM.repairCostRatioPct.acceleration.RES1, [0.5, 2.7, 8.0, 26.6]);
  assert.deepEqual(CSM.repairCostRatioPct.drift.RES1, [1.0, 5.0, 25.0, 50.0]);
  assert.deepEqual(CSM.repairCostRatioPct.structural, HAZUS.structuralRepairCostRatioPct, 'Table 11-2 re-read equals the shipped fragility file');
});

test('data: Complete repair-cost columns sum to 100; k never rises with duration; Table 5-6 scaling and periods', () => {
  const rc = CSM.repairCostRatioPct;
  for (const occ of Object.keys(rc.structural)) {
    assert.ok(Math.abs(rc.structural[occ][3] + rc.acceleration[occ][3] + rc.drift[occ][3] - 100) < 1e-9, occ);
    for (const key of ['structural', 'acceleration', 'drift']) assert.ok(rc[key][occ].every((v, i, arr) => i === 0 || v > arr[i - 1]), occ + ' ' + key + ' increasing');
  }
  for (const [type, row] of Object.entries(CSM.degradationK)) {
    for (const lv of LEVELS) assert.ok(row[lv][0] >= row[lv][1] && row[lv][1] >= row[lv][2], type + ' ' + lv);
  }
  let scaled = 0;
  for (const type of TYPES) {
    for (const lv of ['SC', 'VC']) {
      const f = lv === 'SC' ? 2 : 1.5, row = CSM.capacity[lv][type], hc = CSM.capacity.HC[type];
      for (const key of ['dyIn', 'ayG', 'duIn', 'auG']) {
        const expect = row.notPermittedByCurrentCode ? hc[key] : f * hc[key];
        assert.ok(Math.abs(row[key] - expect) <= 0.0011 * f, [lv, type, key, row[key], expect].join(' '));
        scaled++;
      }
    }
    // the elastic branch reproduces the Table 5-8 period (Sd = 9.8 Sa T^2)
    for (const lv of LEVELS) {
      const c = Loss.capacityCurve(CSM.capacity[lv][type]);
      assert.ok(Math.abs(c.periodSec - HAZUS.buildingPeriod[type].periodSec) < 0.03, [lv, type, c.periodSec].join(' '));
    }
  }
  assert.equal(scaled, 288);
  assert.equal(Loss.capacityCurve(CSM.capacity.HC.W1).periodSec, Math.sqrt(0.48 / (9.8 * 0.4)));
});

test('reduction factors (Eqs. 5-7, 5-8): closed-form anchors, monotone in damping, ~1 at 5 %', () => {
  for (const b of [5, 7.3, 10, 20, 35, 50]) {
    assert.ok(Math.abs(Loss.reductionA(b) - 2.12 / (3.21 - 0.68 * Math.log(b))) < 1e-15, 'R_A ' + b);
    assert.ok(Math.abs(Loss.reductionV(b) - 1.65 / (2.31 - 0.41 * Math.log(b))) < 1e-15, 'R_V ' + b);
  }
  assert.ok(Math.abs(Loss.reductionA(20) - 1.807482553892953) < 1e-14);
  assert.ok(Math.abs(Loss.reductionV(20) - 1.5253065441283098) < 1e-14);
  assert.ok(Math.abs(Loss.reductionA(5) - 1.0020882102403654) < 1e-14, 'R_A(5 %) is 1.002, a quirk of the published fit, kept as printed');
  assert.ok(Math.abs(Loss.reductionV(5) - 0.9999209420676088) < 1e-14);
  let prevA = 0, prevV = 0;
  for (const b of [5, 6, 8, 12, 20, 30, 50, 70]) {
    assert.ok(Loss.reductionA(b) > prevA && Loss.reductionV(b) > prevV, 'monotone at ' + b);
    assert.ok(Loss.reductionA(b) > Loss.reductionV(b), 'the acceleration domain is reduced more than the velocity domain');
    prevA = Loss.reductionA(b); prevV = Loss.reductionV(b);
  }
});

test('demand spectrum (Eqs. 5-11..5-15): continuity, branch anchors, period of the transition', () => {
  for (const [sas, sa1, b] of [[0.5, 0.2, 5], [1.4, 0.55, 17], [2, 1.9, 30], [0.3, 0.1, 60]]) {
    const dem = Loss.demandSpectrum(sas, sa1, b, TVD);
    assert.ok(Math.abs(dem.tavSec - sa1 / sas) < 1e-15, 'T_AV = SA1 / SAS');
    assert.ok(Math.abs(dem.tavbSec - dem.tavSec * dem.ra / dem.rv) < 1e-15, 'Eq. 5-14');
    assert.ok(Math.abs(dem.a0G - sas / dem.ra) < 1e-15, 'Eq. 5-11');
    assert.ok(Math.abs(dem.sa(dem.d1In * 0.999999) - dem.a0G) < 1e-12 * sas, 'flat branch');
    assert.ok(Math.abs(dem.sa(dem.d1In) - dem.a0G) < 1e-12 * sas, 'continuous at T_AVB');
    if (dem.d1In < dem.dEndIn) assert.ok(Math.abs(dem.sa(dem.d1In * 1.000001) - dem.a0G) < 1e-5 * sas, 'continuous at T_AVB');
    // T_AVB beyond T_VD (SAS/SA1 = 0.2 here): the plateau stops at T_VD, no velocity domain
    const flat = Loss.demandSpectrum(0.05, 0.5, BE, TVD);
    assert.ok(flat.tavbSec > TVD && flat.d1In === flat.dEndIn && flat.sa(flat.dEndIn) === flat.a0G && flat.sa(flat.dEndIn * 1.000001) === null, 'degenerate shape: plateau straight into the displacement domain');
    assert.ok(Math.abs(dem.cInPerSec - G * sa1 / dem.rv) < 1e-15, 'Sd = c T in the velocity domain');
    assert.ok(Math.abs(dem.dEndIn - dem.cInPerSec * TVD) < 1e-12 * dem.dEndIn, 'the displacement domain starts at T_VD');
    assert.ok(Math.abs(dem.sa(dem.dEndIn) - sa1 / (TVD * dem.rv)) < 1e-15, 'top of the constant-displacement branch: Sa = SA1 / (T_VD R_V)');
    assert.equal(dem.sa(dem.dEndIn * 1.000001), null, 'beyond the branch');
    // the ADRS curve carries the same points as Eqs. 5-11..5-13 written per period
    for (const te of [0.05, 0.2, dem.tavbSec, dem.tavbSec * 1.5, 0.9, 1.7, 7]) {
      const saT = te <= dem.tavbSec ? dem.a0G : (sa1 / te) / dem.rv;
      const sdT = G * saT * te * te;
      assert.ok(Math.abs(dem.sa(sdT) - saT) < 1e-12 * Math.max(sas, 1e-300), 'ADRS point at Te = ' + te + ': ' + dem.sa(sdT) + ' vs ' + saT);
    }
  }
});

test('capacity curve: ordinate and integral identities at and beyond the ultimate point (the void-run defect)', () => {
  for (const shape of ['parabola', 'trilinear']) {
    for (const lv of LEVELS) {
      for (const type of TYPES) {
        const c = Loss.capacityCurve(CSM.capacity[lv][type], shape);
        assert.equal(c.ordinate(0), 0);
        assert.ok(Math.abs(c.ordinate(c.dyIn) - c.ayG) <= 1e-15, 'yield point');
        assert.equal(c.ordinate(c.duIn), c.auG);
        assert.equal(c.ordinate(c.duIn * 5), c.auG, 'plastic past the ultimate point');
        assert.ok(Math.abs(c.integral(c.duIn) - numericIntegral(c.ordinate, c.duIn, 20000)) <= 2e-7 * c.integral(c.duIn), [shape, lv, type, 'integral at Du'].join(' '));
        assert.ok(Math.abs(c.integral(c.duIn * 1.7) - (c.integral(c.duIn) + c.auG * c.duIn * 0.7)) < 1e-12 * c.integral(c.duIn * 1.7), [shape, lv, type, 'plateau'].join(' '));
        assert.ok(Math.abs(c.integral(c.dyIn * 1.7) - numericIntegral(c.ordinate, c.dyIn * 1.7, 20000)) <= 1e-6 * c.integral(c.dyIn * 1.7), [shape, lv, type, 'post-yield'].join(' '));
        assert.ok(Math.abs(c.loopArea(c.dyIn)) <= 1e-12);
        assert.ok(Math.abs(c.loopArea(c.dyIn * 0.4)) <= 1e-12, 'no hysteresis below yield');
      }
    }
  }
  // the parabola has a horizontal tangent at the ultimate point; the straight segment does not
  const p = Loss.capacityCurve(CSM.capacity.HC.W1), t = Loss.capacityCurve(CSM.capacity.HC.W1, 'trilinear');
  const slope = (c) => (c.ordinate(c.duIn) - c.ordinate(c.duIn * (1 - 1e-7))) / (c.duIn * 1e-7);
  assert.ok(slope(p) < 1e-4 && slope(t) > 0.05, 'slopes ' + slope(p) + ' ' + slope(t));
  assert.ok(p.ordinate(3) > t.ordinate(3) && Math.abs(p.ordinate(3) - t.ordinate(3)) < 0.2, 'the parabola lies above the chord, both through the same control points');
  for (const d of [0.5, 0.6, 1, 2, 5, 11.51, 15, 40]) {
    for (const c of [p, t]) assert.ok(Math.abs(c.loopArea(d) - masingNumeric(c.ordinate, d, 200000)) <= 1e-9 * Math.max(1e-300, c.loopArea(d)), 'loop area ' + c.shape + ' ' + d);
  }
  // tighter numeric integral on representative rows of both shapes (the trapezoid is O(h^2) at the kinks)
  for (const type of ['W1', 'S2H', 'URML', 'MH']) {
    for (const shape of ['parabola', 'trilinear']) {
      const c = Loss.capacityCurve(CSM.capacity.HC[type], shape);
      assert.ok(Math.abs(c.integral(c.duIn) - numericIntegral(c.ordinate, c.duIn, 1e6)) <= 1e-10 * c.integral(c.duIn), type + ' ' + shape);
      assert.ok(Math.abs(c.integral(c.dyIn * 2.5) - numericIntegral(c.ordinate, c.dyIn * 2.5, 1e6)) <= 1e-10 * c.integral(c.dyIn * 2.5), type + ' ' + shape + ' post-yield');
    }
  }
});

test('hysteresis loop area and damping: elastoplastic and bilinear closed forms', () => {
  const ep = Loss.capacityCurve({ dyIn: 0.5, ayG: 0.4, duIn: 5, auG: 0.4 }, 'trilinear');
  for (const d of [0.5, 0.6, 1, 2, 5, 7]) {
    const expect = d <= 0.5 ? 0 : 4 * 0.4 * (d - 0.5);
    assert.ok(Math.abs(ep.loopArea(d) - expect) < 1e-12, 'elastoplastic area ' + d);
    const damping = d <= 0.5 ? BE : BE + 0.8 * (200 / Math.PI) * (1 - 0.5 / d);
    assert.ok(Math.abs(Loss.effectiveDamping(ep, d, 0.8) - damping) < 1e-12, 'elastoplastic damping ' + d);
  }
  const bl = Loss.capacityCurve({ dyIn: 0.5, ayG: 0.4, duIn: 2.5, auG: 0.6 }, 'trilinear');
  const alpha = ((0.6 - 0.4) / 2) / (0.4 / 0.5);
  for (const d of [0.7, 1, 1.5, 2.4]) assert.ok(Math.abs(bl.loopArea(d) - 4 * (1 - alpha) * 0.4 * (d - 0.5)) < 1e-12, 'bilinear area ' + d);
  assert.equal(Loss.effectiveDamping(ep, 3, 0), BE, 'k = 0 removes the hysteretic part');
  assert.equal(Loss.effectiveDamping(ep, 3, 1, 7.5), 7.5 + (200 / Math.PI) * (1 - 0.5 / 3), 'B_E is an option');
  assert.equal(Loss.MAX_EFFECTIVE_DAMPING_PCT, 80);
});

test('performance point: elastic anchors on all three demand branches (Eq. 5-15 reproduced to 1e-12)', () => {
  const strong = (te) => ({ dyIn: 1000, ayG: 1000 / (G * te * te), duIn: 2000, auG: 1000 / (G * te * te) });
  for (const [sas, sa1] of [[0.5, 0.2], [1.2, 0.5], [0.05, 0.5]]) {
    const dem = Loss.demandSpectrum(sas, sa1, BE, TVD);
    for (const te of [0.05, 0.2, 0.5, 1.5, 12]) {
      const pp = Loss.performancePoint(strong(te), sas, sa1, { k: 1 });
      const expect = te <= dem.tavbSec ? dem.a0G * G * te * te : dem.cInPerSec * Math.min(te, TVD);
      assert.ok(rel(pp.dIn, expect) < 1e-12, 'Sd ' + te);
      assert.ok(rel(pp.aG, pp.dIn / (G * te * te)) < 1e-12, 'Sa ' + te);
      assert.equal(pp.beffPct, BE, 'no hysteresis while elastic');
      assert.equal(pp.branch, te <= dem.tavbSec ? 'acceleration' : (te <= TVD ? 'velocity' : 'displacement'));
    }
  }
  assert.deepEqual(Object.keys(Loss.performancePoint(strong(1), 0.5, 0.2, { k: 1 })).sort(), ['aG', 'beffPct', 'branch', 'dIn', 'demand', 'ductility', 'periodSec', 'unbounded']);
});

test('performance point: elastoplastic closed forms by independent iteration on both branches', () => {
  const ep = Loss.capacityCurve({ dyIn: 0.5, ayG: 0.4, duIn: 5, auG: 0.4 }, 'trilinear'); // Te = 0.357 s
  // velocity branch (T_AV below Te, and the plateau demand stays above Ay at every damping):
  // the fixed point solves D R_V(B(D))^2 = 9.8 SA1^2 / Ay
  for (const [sas, sa1, k] of [[2.5, 0.45, 0.4], [4, 0.6, 1], [1.5, 0.3, 0.2]]) {
    const pp = Loss.performancePoint(ep, sas, sa1, { k });
    const rhs = G * sa1 * sa1 / 0.4;
    let d = 2;
    for (let i = 0; i < 400; i++) {
      const b = BE + 100 * k * 4 * 0.4 * (d - 0.5) / (2 * Math.PI * d * 0.4);
      d = rhs / (Loss.reductionV(b) * Loss.reductionV(b));
    }
    assert.ok(rel(pp.dIn, d) < 1e-9, 'displacement ' + pp.dIn + ' vs ' + d);
    assert.equal(pp.aG, 0.4);
    assert.equal(pp.branch, 'velocity');
  }
  // acceleration branch: the reduced plateau meets Ay at R_A(B(D)) = SAS / Ay, so
  // B_H = (200 / pi) k (1 - Dy / D) must equal the damping that makes R_A that value
  {
    const sas = 0.6, sa1 = 0.3, k = 0.8; // T_AV = 0.5 s above Te
    const pp = Loss.performancePoint(ep, sas, sa1, { k });
    const b = Math.exp((3.21 - 2.12 / (sas / 0.4)) / 0.68);
    const d = 0.5 / (1 - (b - BE) / ((200 / Math.PI) * k));
    assert.ok(rel(pp.dIn, d) < 1e-9, 'displacement ' + pp.dIn + ' vs ' + d);
    assert.equal(pp.aG, 0.4);
    assert.equal(pp.branch, 'acceleration');
  }
});

test('performance point: 1500 random fixed points over every capacity row', () => {
  let worstCap = 0, worstDem = 0, onBranch = 0, yielded = 0;
  for (let i = 0; i < 1500; i++) {
    const lv = LEVELS[Math.floor(rnd() * 6)], type = TYPES[Math.floor(rnd() * TYPES.length)];
    const shape = rnd() < 0.7 ? 'parabola' : 'trilinear';
    const curve = Loss.capacityCurve(CSM.capacity[lv][type], shape);
    const sas = Math.pow(10, -4 + rnd() * 4.3), sa1 = sas * Math.pow(10, -0.9 + rnd() * 0.9);
    const opts = { k: rnd() < 0.1 ? 0 : rnd(), elasticDampingPct: rnd() < 0.2 ? 7.5 : 5, tvdSec: rnd() < 0.2 ? 4 : 10 };
    const r = fixedPointResidual(curve, sas, sa1, opts);
    worstCap = Math.max(worstCap, r.onCap);
    worstDem = Math.max(worstDem, r.onDem);
    if (r.onBranch) onBranch++;
    if (r.pp.dIn > curve.dyIn) yielded++;
    assert.ok(r.range, 'inside the demand range ' + JSON.stringify([lv, type, shape, sas, sa1, opts.k, r.pp.dIn]));
    assert.ok(r.inside >= 0, 'smallest intersection ' + JSON.stringify([lv, type, shape, sas, sa1, opts.k, r.pp.dIn, r.inside]));
    assert.ok(r.pp.aG > 0 && r.pp.dIn > 0 && isFinite(r.pp.dIn) && !r.pp.unbounded);
    assert.ok(r.pp.beffPct >= opts.elasticDampingPct && r.pp.beffPct <= Loss.MAX_EFFECTIVE_DAMPING_PCT + 1e-12);
    assert.ok(r.pp.ductility >= 0 && r.pp.ductility <= 1e6);
  }
  assert.equal(worstCap, 0);
  assert.ok(worstDem <= 1e-9, 'max demand residual ' + worstDem);
  assert.ok(yielded > 150, 'random cases exercised the post-yield range ' + yielded);
  assert.ok(onBranch >= 1, 'random cases exercised the constant-displacement branch ' + onBranch);
});

test('performance point: direction (damping pulls inward, straight segment pushes outward) and degenerate inputs', () => {
  for (const [type, lv] of [['W1', 'HC'], ['URML', 'PC'], ['C1M', 'HC'], ['S1M', 'HC'], ['MH', 'PC']]) {
    const curve = Loss.capacityCurve(CSM.capacity[lv][type]);
    for (const sas of [0.3, 0.8, 1.6, 3]) {
      let prev = 0;
      for (const k of [1, 0.8, 0.5, 0.3, 0.1, 0]) { // less hysteretic damping (longer shaking): never a smaller displacement
        const d = Loss.performancePoint(curve, sas, sas / 2.5, { k }).dIn;
        assert.ok(d >= prev * (1 - 1e-12), [type, sas, k, prev, d].join(' '));
        prev = d;
      }
      const parabola = Loss.performancePoint(curve, sas, sas / 2.5, { k: 0.6 }).dIn;
      const straight = Loss.performancePoint(curve, sas, sas / 2.5, { k: 0.6, shape: 'trilinear' }).dIn;
      assert.ok(straight >= parabola * (1 - 1e-12) && straight <= parabola * 1.15, [type, sas, parabola, straight].join(' '));
    }
  }
  const curve = Loss.capacityCurve(CSM.capacity.HC.W1);
  const none = Loss.performancePoint(curve, 0, 0.2, { k: 1 });
  assert.equal(none.dIn, 0, 'no short-period demand: zero response');
  assert.equal(none.aG, 0);
  const noVelocity = Loss.performancePoint(curve, 1.0, 0, { k: 1 });
  assert.ok(isFinite(noVelocity.dIn) && noVelocity.aG > 0, 'SA1 = 0 leaves the demand plateau unbounded but the point is finite: ' + JSON.stringify(noVelocity));
});

test('response is monotone in intensity for fixed spectral shape', () => {
  for (const [type, lv] of [['W1', 'HC'], ['W1', 'PC'], ['URML', 'PC'], ['C1M', 'HC'], ['S1M', 'HC'], ['MH', 'PC']]) {
    const curve = Loss.capacityCurve(CSM.capacity[lv][type]);
    for (const k of [1, 0.4, 0]) {
      let prev = 0;
      for (let i = 0; i < 200; i++) {
        const s = Math.pow(10, -3.5 + i * 7 / 199);
        const d = Loss.performancePoint(curve, s, s / 2.5, { k }).dIn;
        assert.ok(d >= prev, [type, lv, k, s, prev, d].join(' '));
        prev = d;
      }
    }
  }
});

test('duration class by return period (Section 5.6.1.1 annualized-loss rule)', () => {
  for (const rp of [1, 30, 100, 200, 316.2]) assert.equal(Loss.durationClass(rp), 'short', String(rp));
  for (const rp of [316.3, 500, 750, 1000, 1224.7]) assert.equal(Loss.durationClass(rp), 'moderate', String(rp));
  for (const rp of [1224.8, 1500, 2000, 2500, 1e6, Infinity]) assert.equal(Loss.durationClass(rp), 'long', String(rp));
  assert.ok(Math.abs(Loss.DURATION_SHORT_BELOW_YEARS - Math.sqrt(200 * 500)) < 1e-12 && Math.abs(Loss.DURATION_MODERATE_BELOW_YEARS - Math.sqrt(1000 * 1500)) < 1e-12);
});

test('response integrator: identical to the first pilot\'s integrator on the same grid; fallbacks; tail', () => {
  const grid = Loss.defaultGrid();
  const rates = grid.map((im) => 0.4 * Math.pow(im / Loss.GRID_LO_IN, -1.6));
  const f = Loss.lognormal(1.51, 0.81);
  const viaResponse = Loss.ratesFromResponse(grid, rates, f);
  const viaGrid = Loss.damageRates(grid, rates, [0.5, 1.51, 5.04, 12.6], [0.8, 0.81, 0.85, 0.97]).rates[1];
  assert.ok(Math.abs(viaResponse - viaGrid) <= 1e-14 * viaGrid, viaResponse + ' vs ' + viaGrid);
  // non-increasing response between two levels: trapezoid on the rate increment
  const back = Loss.ratesFromResponse([1, 1, 0.5], [0.1, 0.04, 0.01], f);
  const expect = 0.06 * f(1) + 0.03 * (f(1) + f(0.5)) / 2 + 0.01 * f(0.5);
  assert.ok(Math.abs(back - expect) < 1e-15, back + ' vs ' + expect);
  // a zero-rate top interval also falls back to the trapezoid
  const zero = Loss.ratesFromResponse([1, 2], [0.1, 0], f);
  assert.ok(Math.abs(zero - 0.1 * (f(1) + f(2)) / 2) < 1e-15);
  // everything fragile: the rate is the total rate of all levels (fine grid: the
  // 3-point rule integrates the exponential rate decay to round-off)
  const fine = Loss.logGrid(1, 8, 100), fineRates = fine.map((x, j) => 0.5 * Math.pow(1 / 50, j / 99));
  const all = Loss.ratesFromResponse(fine, fineRates, () => 1);
  assert.ok(Math.abs(all - 0.5) <= 1e-12, all);
  // on a coarse grid the same rule is only as good as 3-point quadrature on an exponential (documented, not hidden)
  const coarse = Loss.ratesFromResponse([1, 2, 4, 8], [0.5, 0.2, 0.05, 0.01], () => 1);
  assert.ok(Math.abs(coarse - 0.5) < 1e-5 && coarse !== 0.5, 'coarse grid: ' + coarse);
  assert.equal(Loss.ratesFromResponse([1, 2], [0, 0], f), 0);
  assert.throws(() => Loss.ratesFromResponse([1], [1], f));
  assert.throws(() => Loss.ratesFromResponse([1, 2], [1], f));
});

test('capacity-spectrum analysis equals the screening analysis when the building stays elastic', () => {
  const te = 1.5, strong = Loss.capacityCurve({ dyIn: 1000, ayG: 1000 / (G * te * te), duIn: 2000, auG: 1000 / (G * te * te) });
  const rv = Loss.reductionV(BE);
  // power-law hazard on SA1; the unreduced standardized spectrum gives Sd(Te) = 9.8 SA1 Te / R_V(5 %)
  const rateOfSa1 = (sa1) => 0.5 * Math.pow(sa1 / 0.3, -1.8);
  const sa1Grid = Loss.logGrid(1e-3, 3, 200);
  const levels = { sasG: sa1Grid.map((x) => x * 4), sa1G: sa1Grid, annualRates: sa1Grid.map(rateOfSa1) };
  const row = HAZUS.structural.HC.W1;
  const res = Loss.analyzeCapacitySpectrum(strong, levels, row, null, { kFor: () => 1 });
  assert.equal(res.response.inversions, 0);
  assert.ok(res.response.beffPct.every((b) => Math.abs(b - BE) <= 1e-12), 'no hysteresis while elastic');
  const screening = Loss.analyzeTypology((saGal) => {
    const sdIn = saGal.map((sa) => Loss.sdInches(sa, te));
    return sdIn.map((sd) => rateOfSa1(sd * rv / (G * te)));
  }, row, te, null, { sdLevels: levels.sasG.map((x, i) => G * sa1Grid[i] * te / rv) });
  for (let k = 0; k < 4; k++) assert.ok(rel(res.damageStateRates[k], screening.damageStateRates[k]) < 1e-9, 'state ' + k + ': ' + res.damageStateRates[k] + ' vs ' + screening.damageStateRates[k]);
  assert.equal(res.ealRatio, null, 'no repair ratios given');
});

test('hazard level helpers: rate inversion and the unreduced standardized displacement', () => {
  const grid = [1, 2, 4, 8, 16], rates = [0.5, 0.1, 0.02, 0.004, 0];
  assert.equal(Scorecard.invertRate(grid, rates, 0.5), 1);
  assert.equal(Scorecard.invertRate(grid, rates, 0.7), 1, 'above the top of the curve: the lowest level');
  assert.ok(Math.abs(Scorecard.invertRate(grid, rates, 0.01) - 2 * Math.pow(2, Math.log(10) / Math.log(5))) < 1e-12, 'log-log between grid points');
  assert.ok(Math.abs(Scorecard.invertRate(grid, rates, 0.001) - 8 * Math.pow(4, Math.log(2) / Math.log(5))) < 1e-12, 'zero-rate interval: slope of the previous interval');
  assert.equal(Scorecard.invertRate(grid, rates, 0), 16);
  const dem = Loss.demandSpectrum(1.0, 0.4, BE, TVD);
  assert.ok(Math.abs(Scorecard.elasticStandardSd(1.0, 0.4, 0.3) - G * dem.a0G * 0.09) < 1e-12, 'inside the acceleration domain');
  assert.ok(Math.abs(Scorecard.elasticStandardSd(1.0, 0.4, 1.2) - dem.cInPerSec * 1.2) < 1e-12, 'velocity domain');
  assert.equal(Scorecard.elasticStandardSd(1.0, 0.4, 15), dem.dEndIn, 'displacement domain');
  assert.ok(Math.abs(Scorecard.masingLoopAreaNumeric((x) => Math.min(0.8 * x, 0.4), 1, 200000) - 0.8) < 1e-9, 'independent Masing area on the elastoplastic case');
});

// ---------------------------------------------------------------------
//  Frozen California capacity-spectrum report — verdicts as measured.
//  Run #1 was voided (engine defects, disclosed in the header); run #2 is
//  the first valid measurement and H1 froze on FAIL for one criterion.
// ---------------------------------------------------------------------
const REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-csm-report.json');
const REPORT = fs.existsSync(REPORT_PATH) ? JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8')) : null;
const TYPOLOGY_IDS = ['W1-HC-RES1', 'W1-PC-RES1', 'URML-PC-RES1', 'C1M-HC-COM4', 'S1M-HC-COM4'];

test('frozen CSM report: verdicts stay as measured (H1 fails one criterion, H2 falsified at every site, H3 and H4 pass)', () => {
  assert.ok(REPORT, 'report file present');
  assert.equal(REPORT.schema, 'quake-sim-loss-california-csm-v1');
  assert.equal(REPORT.verdicts.partial, false);
  const v = REPORT.verdicts;
  // H1: three criteria pass, the relative loop-area criterion misses 1e-6 on W1-PC
  const h1 = v.H1_engine_fixed_point;
  assert.equal(h1.pass, false);
  assert.equal(h1.maxCapacityResidual, 0);
  assert.ok(h1.maxDemandResidual <= 1e-9 && h1.loopPoints === 552);
  assert.equal(+h1.maxLoopAreaRelDiff.toPrecision(4), 1.519e-6);
  assert.ok(h1.maxLoopAreaRelDiff > 1e-6 && h1.maxLoopAreaAbsDiffPoints <= 1e-3);
  assert.deepEqual(h1.worstLoopPoints.map((p) => p.typology + '@' + p.site), ['W1-PC-RES1@sandiego', 'W1-PC-RES1@losangeles', 'W1-PC-RES1@sanfrancisco']);
  assert.ok(h1.worstLoopPoints.every((p) => p.returnPeriodYears > 6e10 && p.dIn > 1800), 'every exceedance is at an absurd hazard level');
  // the disclosed post-run diagnostic: a 10x denser reference clears the criterion by two orders
  assert.ok(h1.maxLoopAreaRelDiffDenseReference <= 1e-7 && h1.denseReferencePoints === 19, String(h1.maxLoopAreaRelDiffDenseReference));
  assert.match(h1.diagnosis, /Verdict frozen as measured/);
  assert.match(h1.diagnosis, /changes no verdict/);
  // H2: neither half of the mechanism statement holds at every site
  const h2 = v.H2_capacity_shape_sign;
  assert.equal(h2.pass, false);
  assert.ok(h2.rows.every((r) => r.pass === false));
  const la = h2.rows.find((r) => r.site === 'losangeles').ratios;
  assert.deepEqual(TYPOLOGY_IDS.map((id) => +la[id].toPrecision(5)), [1.0361, 1.8536, 2.3841, 1.0047, 0.98089]);
  assert.equal(h2.rows.find((r) => r.site === 'losangeles').ductileBelowElastic, false, 'high-code wood and concrete sit just OUTSIDE the elastic displacement');
  assert.equal(h2.rows.find((r) => r.site === 'losangeles').brittleAbove2x, true);
  assert.equal(h2.rows.find((r) => r.site === 'sanfrancisco').ductileBelowElastic, false);
  for (const site of ['sandiego', 'sacramento', 'fresno']) {
    assert.equal(h2.rows.find((r) => r.site === site).ductileBelowElastic, true, site);
    assert.equal(h2.rows.find((r) => r.site === site).brittleAbove2x, false, site);
    assert.ok(h2.rows.find((r) => r.site === site).ratios['URML-PC-RES1'] > 1.6 && h2.rows.find((r) => r.site === site).ratios['URML-PC-RES1'] < 1.8);
  }
  // H3: the response hazard is monotone everywhere
  assert.equal(v.H3_monotone_response.pass, true);
  assert.equal(v.H3_monotone_response.totalInversions, 0);
  assert.equal(v.H3_monotone_response.rows.length, 25);
  // H4
  assert.equal(v.H4_plausibility_band.pass, true);
  assert.equal(v.H4_plausibility_band.urmlPcComplete50y, 0.26539823);
  assert.equal(v.H4_plausibility_band.w1HcComplete50y, 0.013865931);
});

test('frozen CSM report: headline numbers and the comparison with the screening pilot', () => {
  const la = REPORT.results.losangeles.typologies;
  assert.equal(+la['W1-HC-RES1'].ealRatio.toPrecision(4), 4.521e-4);
  assert.equal(+la['W1-PC-RES1'].ealRatio.toPrecision(4), 1.529e-3);
  assert.equal(+la['URML-PC-RES1'].ealRatio.toPrecision(4), 3.793e-3);
  assert.equal(+la['URML-PC-RES1'].damageStateProbs50y[3].toPrecision(3), 0.265);
  assert.equal(+la['W1-HC-RES1'].damageStateProbs50y[3].toPrecision(4), 0.01387);
  // the capacity curves and degradation factors actually consumed
  assert.deepEqual(la['URML-PC-RES1'].capacity, { dyIn: 0.24, ayG: 0.2, duIn: 2.397, auG: 0.4 });
  assert.deepEqual(la['URML-PC-RES1'].degradationK, { short: 0.4, moderate: 0.2, long: 0 });
  assert.deepEqual(la['W1-HC-RES1'].degradationK, { short: 1, moderate: 0.8, long: 0.5 });
  // RP475 response at Los Angeles
  const r = la['URML-PC-RES1'].response.rp475;
  assert.deepEqual([r.sasG, r.sa1G, r.dIn, r.aG, r.beffPct, r.duration, r.elasticStandardIn, r.ratioToElastic],
    [1.411504, 0.54908357, 4.0297139, 0.4, 14.32025, 'moderate', 1.6902752, 2.3841]);
  // the amplification of the brittle type grows with return period (longer shaking = less damping; k = 0 beyond RP 1225)
  const ratios = [100, 250, 475, 975, 1500, 2475].map((rp) => la['URML-PC-RES1'].response['rp' + rp].ratioToElastic);
  assert.deepEqual(ratios, [1.2801, 1.5644, 2.3841, 3.03, 6.9842, 8.3859]);
  assert.equal(la['URML-PC-RES1'].response.rp2475.beffPct, 5, 'k = 0.00 for pre-code URM under long shaking: no reduction at all');
  // versus the screening pilot: short-period wood and masonry lose more, mid-rise frames barely move
  for (const site of Object.keys(REPORT.versusScreening)) {
    for (const id of ['W1-HC-RES1', 'W1-PC-RES1', 'URML-PC-RES1']) assert.ok(REPORT.versusScreening[site][id].ealRatioCsmOverScreening > 1.1, site + ' ' + id);
    for (const id of ['C1M-HC-COM4', 'S1M-HC-COM4']) assert.ok(REPORT.versusScreening[site][id].ealRatioCsmOverScreening > 0.9 && REPORT.versusScreening[site][id].ealRatioCsmOverScreening < 1.05, site + ' ' + id);
    assert.ok(REPORT.versusScreening[site]['W1-HC-RES1'].csmComplete50y > REPORT.versusScreening[site]['W1-HC-RES1'].screeningComplete50y);
  }
  assert.equal(+REPORT.versusScreening.losangeles['W1-HC-RES1'].screeningEalRatio.toPrecision(4), 3.991e-4, 'the screening baseline is the frozen first pilot');
  // the yield-to-ultimate segment shape is nearly immaterial: straight vs parabola within 0.5 % in
  // displacement at every named return period (worst right at the yield point; median 0.006 %)
  let worstShape = 0;
  const shapeDiffs = [];
  for (const site of Object.values(REPORT.results)) {
    for (const t of Object.values(site.typologies)) {
      for (const rp of [100, 250, 475, 975, 1500, 2475]) { const x = t.response['rp' + rp].straightSegmentRelDiff; worstShape = Math.max(worstShape, x); shapeDiffs.push(x); }
    }
  }
  shapeDiffs.sort((a, b) => a - b);
  assert.equal(shapeDiffs.length, 150);
  assert.ok(worstShape <= 5e-3 && worstShape > 4e-3, 'max straight-vs-parabola difference ' + worstShape);
  assert.ok(shapeDiffs[75] < 1e-3, 'median straight-vs-parabola difference ' + shapeDiffs[75]);
  assert.deepEqual(REPORT.method.assumptions, { elasticDampingPct: 5, tvdSec: 10, capacityShape: 'parabola', durationBoundariesYears: [Math.sqrt(1e5), Math.sqrt(1.5e6)] });
  assert.equal(REPORT.provenance.hazusCsm.pdfSha256, CSM.provenance.source.sha256);
  assert.equal(REPORT.provenance.hazusCsm.dataFileSha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-csm.json'))).digest('hex'));
  assert.equal(REPORT.provenance.screeningBaseline.generatedAt, '2026-12-05');
  assert.deepEqual(Object.keys(REPORT.results).sort(), ['fresno', 'losangeles', 'sacramento', 'sandiego', 'sanfrancisco']);
});

test('void run and post-run diagnostic disclosed in the preregistration header', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california-csm.js'), 'utf8');
  assert.match(src, /Preregistration frozen 2026-12-06, BEFORE the first scoring run/);
  assert.match(src, /Run #1 \(2026-12-06, about 22:50 local\) is VOID/);
  assert.match(src, /No hypothesis, band or typology was\s+\/\/\s+changed after seeing them; the run below is the first valid measurement/);
  assert.match(src, /Post-run diagnostic \(2026-12-06, disclosed\)/);
  // the verdict still reads the preregistered criterion; the dense reference is not a verdict input
  assert.match(src, /h1\.maxLoopAreaRelDiff <= 1e-6 && h1\.maxLoopAreaAbsDiffPoints <= 1e-3 && loopPoints > 0/);
  assert.doesNotMatch(src, /pass = [^;]*DenseReference/, 'dense reference must not feed the verdict');
  // the screening pilot's own void-run disclosure stays in place
  assert.match(fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california.js'), 'utf8'), /Run #1 \(2026-12-05 15:02\) is VOID/);
});

test('live replay: Los Angeles URML-PC and W1-HC recompute to the frozen CSM values', () => {
  const levels = Scorecard.hazardLevels(Scorecard.SITES.losangeles);
  assert.equal(levels.sasG.length, 200);
  assert.ok(levels.annualRates.every((r, i) => i === 0 || r <= levels.annualRates[i - 1]), 'rates non-increasing');
  assert.ok(levels.sasG.every((x, i) => i === 0 || x > levels.sasG[i - 1]) && levels.sa1G.every((x, i) => i === 0 || x >= levels.sa1G[i - 1]), 'ordinates non-decreasing');
  for (const ty of Scorecard.TYPOLOGIES.filter((t) => t.id === 'URML-PC-RES1' || t.id === 'W1-HC-RES1')) {
    const frozen = REPORT.results.losangeles.typologies[ty.id];
    const got = Scorecard.computeTypology(ty, levels, 'losangeles');
    for (let k = 0; k < 4; k++) {
      assert.equal(+got.damageStateRates[k].toPrecision(6), +frozen.damageStateRates[k].toPrecision(6), ty.id + ' rate ' + k);
      assert.equal(+got.damageStateProbs50y[k].toPrecision(6), +frozen.damageStateProbs50y[k].toPrecision(6), ty.id + ' prob ' + k);
    }
    assert.equal(+got.ealRatio.toPrecision(6), +frozen.ealRatio.toPrecision(6), ty.id + ' EAL');
    assert.equal(got.responseInversions, 0);
    assert.equal(got.engineCheck.maxCapacityResidual, 0);
  }
  // the two hazard anchors of the report are the two curves at RP475
  const rp = levels.annualRates.map((r) => 1 / r);
  assert.equal(+Scorecard.invertRate(levels.gridGal, levels.annualRates, 1 / 475).toPrecision(8), REPORT.results.losangeles.hazard.sas475Gal);
  assert.equal(+(Scorecard.interpolateLog(475, rp, levels.sa1G) * Loss.STANDARD_GAL).toPrecision(8), REPORT.results.losangeles.hazard.sa1475Gal);
});
