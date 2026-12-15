// ================================================================
//  tests/measurement-validity.test.js — the measurability / uncertainty-
//  budget model (public/measurement-validity.js; plan section 9).
//  Anchors: the closed-form budget recomputed independently from the
//  plan's formulas (section 9.1) with the plan's example inputs
//  (section 9.2), the validity table behaviour (abstention below
//  delta_min, measurable above), the focal/distance and tau sensitivity
//  tables, the tau <= k_var infeasible branch, and the decision/margin
//  contract.
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MV = require(path.join(ROOT, 'public', 'measurement-validity.js'));

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= (tol || 1e-12) * Math.max(1, Math.abs(b)), (msg || '') + ' ' + a + ' vs ' + b);

test('budget: the plan example geometry reproduces the closed-form budget', () => {
  const p = MV.DEFAULT_PARAMS;
  const theta = (p.pixelPitchUm * 1e-6) / (p.focalLengthMm * 1e-3);
  const gsd = theta * p.distanceM * 1000;
  const sigmaFix = Math.sqrt((p.sigmaSubPx * gsd) ** 2 + (p.sigmaCamPx * gsd) ** 2 + (p.sigmaOopPx * gsd) ** 2);
  const kVar = Math.sqrt(p.uRel ** 2 + (2 * Math.PI * p.fsHz * p.sigmaTms / 1000) ** 2);
  const deltaMin = sigmaFix / Math.sqrt(p.tau ** 2 - kVar ** 2);
  const b = MV.budget();
  near(b.thetaPxRad, 7.6e-5, 1e-12);
  near(b.gsdMmPerPx, 3.04, 1e-12);
  assert.equal(+b.sigmaMeasMm.toFixed(3), 0.152);
  assert.equal(+b.sigmaCamMm.toFixed(2), 0.30);
  assert.equal(+b.sigmaOopMm.toFixed(2), 0.15);
  near(b.sigmaFixMm, sigmaFix, 1e-12);
  near(b.kVar, kVar, 1e-12);
  near(b.timingTerm, 2 * Math.PI * p.fsHz * p.sigmaTms / 1000, 1e-12);
  near(b.deltaMinMm, deltaMin, 1e-12);
  assert.equal(+b.sigmaFixMm.toFixed(3), 0.368);
  assert.equal(+b.kVar.toFixed(4), 0.0391);
  assert.equal(+b.deltaMinMm.toFixed(2), 1.49);
  assert.equal(b.feasible, true);
});

test('validity: E(d) and the measurable gate follow sigma_total <= tau*d', () => {
  const b = MV.budget();
  for (const d of [0.5, 1.0, 1.2, 2.0, 5.0, 10.0]) {
    const v = MV.validity(d);
    const s = Math.sqrt(b.sigmaFixMm ** 2 + (b.kVar * d) ** 2);
    near(v.sigmaTotalMm, s, 1e-12);
    near(v.ratio, s / d, 1e-12);
    near(v.E, 1 - s / (b.tau * d), 1e-12);
    assert.equal(v.measurable, v.E >= 0);
  }
  // the plan's illustrative table behaviour
  assert.equal(MV.validity(1.0).measurable, false);
  assert.ok(MV.validity(1.0).E < 0);
  assert.equal(MV.validity(2.0).measurable, true);
  assert.equal(MV.validity(2.0).E > 0.24 && MV.validity(2.0).E < 0.25, true);
  assert.equal(+MV.validity(5.0).E.toFixed(2), 0.67);
  assert.equal(+MV.validity(10.0).E.toFixed(2), 0.79);
  // the delta_min crossing: below is abstained, above is measurable
  const dm = MV.deltaMinMm();
  assert.equal(dm, b.deltaMinMm);
  assert.equal(MV.validity(dm * 0.99).measurable, false);
  assert.equal(MV.validity(dm * 1.01).measurable, true);
  assert.ok(MV.validity(dm * 0.99).E < 0);
  assert.ok(MV.validity(dm * 1.01).E > 0);
  // monotone in d above delta_min
  let prev = -Infinity;
  for (const d of [dm * 1.01, 2, 3, 5, 8, 12, 20]) {
    const e = MV.validity(d).E;
    assert.ok(e > prev);
    prev = e;
  }
});

test('decision: measurable/abstain verdicts carry the delta_min margin', () => {
  const dm = MV.deltaMinMm();
  const low = MV.decision(1.0);
  assert.equal(low.measurable, false);
  assert.equal(low.reason, 'below-delta-min');
  assert.equal(low.feasible, true);
  near(low.marginMm, 1.0 - dm, 1e-12);
  const high = MV.decision(2.0);
  assert.equal(high.measurable, true);
  assert.equal(high.reason, 'measurable');
  near(high.marginMm, 2.0 - dm, 1e-12);
  assert.equal(high.deltaMinMm, dm);
  // non-positive amplitude abstains
  assert.equal(MV.validity(0).measurable, false);
  assert.equal(MV.validity(-1).measurable, false);
  assert.equal(MV.decision(0).measurable, false);
});

test('tau <= k_var: delta_min has no solution and every amplitude is unmeasurable', () => {
  const infeasible = { tau: 0.03 };
  const b = MV.budget(infeasible);
  assert.ok(b.kVar > 0.03);
  assert.equal(b.feasible, false);
  assert.equal(b.deltaMinMm, null);
  assert.equal(MV.deltaMinMm(infeasible), null);
  for (const d of [0.1, 1, 10, 100, 10000]) {
    const v = MV.validity(d, infeasible);
    assert.equal(v.measurable, false);
    assert.ok(v.E <= 0);
    const dec = MV.decision(d, infeasible);
    assert.equal(dec.measurable, false);
    assert.equal(dec.reason, 'tau-not-above-kvar');
    assert.equal(dec.marginMm, null);
  }
});

test('sensitivity tables: focal/distance grid and tau grid recompute exactly', () => {
  const foci = [24, 50, 85], dists = [15, 25, 40, 60];
  const rows = MV.sensitivityFocalDistance(null, foci, dists);
  assert.equal(rows.length, foci.length);
  for (let i = 0; i < foci.length; i++) {
    assert.equal(rows[i].focalLengthMm, foci[i]);
    for (let j = 0; j < dists.length; j++) {
      const p = MV.resolve({ focalLengthMm: foci[i], distanceM: dists[j] });
      const gsd = (p.pixelPitchUm * 1e-6 / (p.focalLengthMm * 1e-3)) * p.distanceM * 1000;
      const sfix = Math.sqrt(p.sigmaSubPx ** 2 + p.sigmaCamPx ** 2 + p.sigmaOopPx ** 2) * gsd;
      const k = Math.sqrt(p.uRel ** 2 + (2 * Math.PI * p.fsHz * p.sigmaTms / 1000) ** 2);
      const expect = sfix / Math.sqrt(p.tau ** 2 - k ** 2);
      near(rows[i].deltaMinMm[j], expect, 1e-12);
    }
  }
  // the plan's rounded table: f=50 -> R=15/25/40/60 ~ 0.57/0.94/1.51/2.26; f=24 -> ~1.18 at 15 m
  near(rows[1].deltaMinMm[0], 0.559, 0.01);
  near(rows[1].deltaMinMm[2], 1.491, 0.01);
  near(rows[2].deltaMinMm[3], 1.316, 0.01);
  near(rows[0].deltaMinMm[0], 1.165, 0.01);

  const taus = [0.15, 0.20, 0.25, 0.35, 0.50];
  const trows = MV.sensitivityTau(null, taus);
  for (let i = 0; i < taus.length; i++) {
    const p = MV.resolve({ tau: taus[i] });
    const b = MV.budget(p);
    near(trows[i].deltaMinMm, b.deltaMinMm, 1e-12);
    assert.equal(trows[i].feasible, true);
  }
  // delta_min falls as tau is widened (the "moral hazard" table)
  for (let i = 1; i < trows.length; i++) assert.ok(trows[i].deltaMinMm < trows[i - 1].deltaMinMm);
  near(trows[2].deltaMinMm, 1.491, 0.01);
  near(trows[0].deltaMinMm, 2.543, 0.01);
  near(trows[4].deltaMinMm, 0.739, 0.01);
});
