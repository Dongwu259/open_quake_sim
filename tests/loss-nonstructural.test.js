// ================================================================
//  tests/loss-nonstructural.test.js — v7.2.1 C3 follow-up (2): Hazus 6.1
//  nonstructural damage (drift- and acceleration-sensitive components) and
//  the building repair loss on the capacity-spectrum performance points.
//  Locks: the nonstructural tables of the pinned data file (the manual's own
//  median rules re-derived in JS), the Section 5.6.1.3 floor, the two demand
//  channels of the same performance point, the loss algebra of Section 11.2,
//  and the frozen California report (verdicts frozen as measured) with a live
//  replay of Los Angeles.
//  Run with:  node --test tests/loss-nonstructural.test.js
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
const Scorecard = require('../tools/scorecard-loss-california-ns.js');
const CsmScorecard = require('../tools/scorecard-loss-california-csm.js');
const LEVELS = ['SC', 'VC', 'HC', 'MC', 'LC', 'PC'];
const TYPES = Object.keys(CSM.capacity.HC);
const NSD_TABLE_OF = { SC: 'SC', VC: 'VC', HC: 'HC', MC: 'MC', LC: 'LC', PC: 'PC' };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const powerLawLevels = (rate0 = 0.5) => {
  const sas = Loss.logGrid(1e-3, 60, 200);
  return { sasG: sas, sa1G: sas.map((x) => x / 2.5), annualRates: sas.map((x) => rate0 * Math.pow(x / 0.3, -2.2)) };
};

test('data: drift-sensitive medians = drift ratio x height x alpha2 (Section 5.4.2.3), identical across design levels', () => {
  let checked = 0;
  for (const lv of LEVELS) {
    const table = CSM.nonstructuralDrift[NSD_TABLE_OF[lv]];
    assert.equal(Object.keys(table).length, 36, lv);
    for (const type of TYPES) {
      const row = table[type], p = HAZUS.buildingPeriod[type];
      const modal = p.heightFt * 12 * p.alpha2;
      for (let k = 0; k < 4; k++) {
        assert.ok(near(row.median[k], CSM.nonstructuralDrift.driftRatio[k] * modal, 0.0051 + 0.5e-6 * modal), [lv, type, k, row.median[k]].join(' '));
        assert.equal(row.median[k], CSM.nonstructuralDrift.HC[type].median[k], 'same median in every design level ' + type);
        assert.ok(row.beta[k] > 0.6 && row.beta[k] < 1.25, 'beta range ' + type);
        checked++;
      }
      assert.ok(row.median[0] < row.median[1] < row.median[2] < row.median[3]);
    }
  }
  assert.equal(checked, 864);
  assert.deepEqual(CSM.nonstructuralDrift.PC.W1, { median: [0.5, 1.01, 3.15, 6.3], beta: [1.07, 1.11, 1.11, 1.15], notPermittedByCurrentCode: false });
});

test('data: acceleration-sensitive medians follow Table 5-28 (MH: Moderate-Code x Table 5-6 factor; types not permitted: Low-Code values)', () => {
  const factor = { SC: 1.5, VC: 1.3, HC: 1, MC: 1, LC: 1, PC: 1 };
  const pfa = CSM.nonstructuralAccel.pfaG;
  assert.deepEqual(pfa.SC.map((x, i) => x / pfa.HC[i]), [1.5, 1.5, 1.5, 1.5]);
  assert.deepEqual(pfa.VC.map((x, i) => x / pfa.HC[i]), [1.3, 1.3, 1.3, 1.3]);
  for (const lv of LEVELS) {
    const table = CSM.nonstructuralAccel[lv];
    assert.equal(Object.keys(table).length, 36, lv);
    for (const type of TYPES) {
      const row = table[type];
      const expect = type === 'MH' ? pfa.MC.map((x) => x * factor[lv]) : (row.notPermittedByCurrentCode ? pfa.LC : pfa[lv]);
      for (let k = 0; k < 4; k++) assert.ok(near(row.median[k], expect[k], 1e-12), [lv, type, k, row.median[k], expect[k]].join(' '));
      assert.ok(row.beta.every((b) => b > 0.6 && b < 0.8));
    }
  }
  assert.deepEqual(CSM.nonstructuralAccel.SC.MH.median, [0.375, 0.75, 1.5, 3]);
  assert.deepEqual(CSM.nonstructuralAccel.PC.URML.median, [0.2, 0.4, 0.8, 1.6]);
  assert.equal(CSM.nonstructuralAccel.HC.URML.notPermittedByCurrentCode, true);
});

test('Section 5.6.1.3 floor: nonstructural Complete damage never below the structural one, lighter states follow', () => {
  const levels = powerLawLevels();
  const curve = Loss.capacityCurve(CSM.capacity.PC.URML);
  const kFor = (rp) => CSM.degradationK.URML.PC[{ short: 0, moderate: 1, long: 2 }[Loss.durationClass(rp)]];
  const response = Loss.responseHazard(curve, levels, { kFor });
  const structural = HAZUS.structural.PC.URML;
  const structuralComplete = Loss.ratesFromResponse(response.dIn, levels.annualRates, Loss.lognormal(structural.medianIn[3], structural.beta[3]));
  // nonstructural components far STRONGER than the structure: every state is floored at the structural Complete rate
  const strong = { median: [1e6, 1e7, 1e8, 1e9], beta: [0.7, 0.7, 0.7, 0.7] };
  const floored = Loss.nonstructuralRates(response, levels.annualRates, curve, structural, strong, strong);
  for (const fam of ['drift', 'accel']) {
    assert.equal(floored[fam].rates.length, 4);
    for (let k = 0; k < 4; k++) assert.ok(near(floored[fam].rates[k], structuralComplete, 1e-15 * structuralComplete), fam + ' state ' + k + ': ' + floored[fam].rates[k] + ' vs ' + structuralComplete);
    for (let k = 0; k < 4; k++) assert.ok(near(floored[fam].probs[k], 1 - Math.exp(-50 * structuralComplete), 1e-15));
  }
  // a structure that never reaches Complete (median beyond every response): the floor is inactive and both
  // channels are plain integrals of their own fragility — drift at d_p, acceleration at a_p = ordinate(d_p)
  const weak = { medianIn: [1e-9, 1e-8, 1e7, 1e9], beta: [0.8, 0.8, 0.8, 0.8] };
  const drift = CSM.nonstructuralDrift.PC.URML, accel = CSM.nonstructuralAccel.PC.URML;
  const plain = Loss.nonstructuralRates(response, levels.annualRates, curve, weak, drift, accel);
  for (let k = 0; k < 4; k++) {
    const f = Loss.lognormal(drift.median[k], drift.beta[k]);
    assert.ok(near(plain.drift.rates[k], Loss.ratesFromResponse(response.dIn, levels.annualRates, f), 1e-15 * Math.max(1e-300, plain.drift.rates[k])), 'drift channel ' + k);
    const g = Loss.lognormal(accel.median[k], accel.beta[k]);
    assert.ok(near(plain.accel.rates[k], Loss.ratesFromResponse(response.dIn, levels.annualRates, (d) => g(curve.ordinate(d))), 1e-15 * Math.max(1e-300, plain.accel.rates[k])), 'acceleration channel ' + k);
  }
  // the real URML-PC rows on this hazard: the floor binds on EVERY level for the acceleration-sensitive
  // family (its Complete rate IS the structural one) and on most but not all levels for drift — the
  // Complete rate stays at or above the structural one (H5 of the frozen report; the level count is
  // the same 166 / 200 as at every real site)
  const real = Loss.nonstructuralRates(response, levels.annualRates, curve, structural, drift, accel);
  assert.ok(real.drift.rates[3] >= structuralComplete * (1 - 1e-12) && real.drift.rates[3] / structuralComplete < 1 + 1e-8, 'drift Complete / structural Complete = ' + real.drift.rates[3] / structuralComplete);
  assert.ok(near(real.accel.rates[3], structuralComplete, 1e-15 * structuralComplete));
  let bindingDrift = 0, bindingAccel = 0;
  for (let j = 0; j < response.dIn.length; j++) {
    const ps = Loss.fragility(response.dIn[j], structural.medianIn[3], structural.beta[3]);
    if (ps > Loss.fragility(response.dIn[j], drift.median[3], drift.beta[3])) bindingDrift++;
    if (ps > Loss.fragility(curve.ordinate(response.dIn[j]), accel.median[3], accel.beta[3])) bindingAccel++;
  }
  assert.deepEqual([bindingDrift, bindingAccel, response.dIn.length], [166, 200, 200]);
  // the published table orders: drift-sensitive medians below the structural ones, acceleration medians in g
  for (const lv of LEVELS) for (const type of TYPES) {
    assert.ok(CSM.nonstructuralDrift[lv][type].median[3] < 1000 && CSM.nonstructuralAccel[lv][type].median[3] < 10);
  }
});

test('building repair loss (Eqs. 11-1..11-8): three independent families, shares, Complete columns sum to the replacement value', () => {
  const repair = { structural: CSM.repairCostRatioPct.structural.RES1, acceleration: CSM.repairCostRatioPct.acceleration.RES1, drift: CSM.repairCostRatioPct.drift.RES1 };
  assert.deepEqual(repair, { structural: [0.5, 2.3, 11.7, 23.4], acceleration: [0.5, 2.7, 8.0, 26.6], drift: [1.0, 5.0, 25.0, 50.0] });
  const rates = { structural: [0.02, 0.006, 0.001, 0.0002], nonstructuralDrift: [0.03, 0.012, 0.003, 0.0005], nonstructuralAccel: [0.04, 0.01, 0.004, 0.0006] };
  const loss = Loss.buildingLoss(rates, repair);
  const ealOf = (r, rc) => rc.reduce((s, p, k) => s + (p / 100 - (k ? rc[k - 1] / 100 : 0)) * r[k], 0);
  assert.ok(near(loss.ealRatio.structural, ealOf(rates.structural, repair.structural), 1e-18));
  assert.ok(near(loss.ealRatio.nonstructuralDrift, ealOf(rates.nonstructuralDrift, repair.drift), 1e-18));
  assert.ok(near(loss.ealRatio.nonstructuralAccel, ealOf(rates.nonstructuralAccel, repair.acceleration), 1e-18));
  assert.ok(near(loss.buildingEalRatio, ealOf(rates.structural, repair.structural) + ealOf(rates.nonstructuralDrift, repair.drift) + ealOf(rates.nonstructuralAccel, repair.acceleration), 1e-18));
  assert.ok(near(loss.nonstructuralShare, (loss.ealRatio.nonstructuralDrift + loss.ealRatio.nonstructuralAccel) / loss.buildingEalRatio, 1e-15));
  assert.ok(near(loss.driftShareOfNonstructural, loss.ealRatio.nonstructuralDrift / (loss.ealRatio.nonstructuralDrift + loss.ealRatio.nonstructuralAccel), 1e-15));
  assert.deepEqual(Object.keys(loss.ep), ['structural', 'nonstructuralAccel', 'nonstructuralDrift']);
  // structural-only input: the building loss is the structural one and both shares are 0
  const only = Loss.buildingLoss({ structural: rates.structural }, repair);
  assert.ok(near(only.buildingEalRatio, ealOf(rates.structural, repair.structural), 1e-18) && only.nonstructuralShare === 0 && only.driftShareOfNonstructural === 0);
  // every event a Complete event (exceedance rates are cumulative: such an event exceeds all four
  // states): the three Complete ratios (23.4 + 26.6 + 50) are the replacement value
  const all = [0.01, 0.01, 0.01, 0.01];
  const total = Loss.buildingLoss({ structural: all, nonstructuralDrift: all, nonstructuralAccel: all }, repair);
  assert.ok(near(total.buildingEalRatio, 0.01, 1e-18), 'a building that always completes loses 100 %: ' + total.buildingEalRatio);
  assert.ok(near(total.nonstructuralShare, 0.766, 1e-15) && near(total.driftShareOfNonstructural, 50 / 76.6, 1e-15));
  // a Complete rate with no lighter state priced (an inconsistent bookkeeping row) prices only the
  // Complete INCREMENT of the family: its ratio less the Extensive one
  const increment = Loss.buildingLoss({ structural: [0, 0, 0, 0.01] }, repair);
  assert.ok(near(increment.buildingEalRatio, 0.01 * (0.234 - 0.117), 1e-18));
  const zero = Loss.buildingLoss({ structural: [0, 0, 0, 0] }, repair);
  assert.equal(zero.buildingEalRatio, 0);
});

test('analyzeBuilding: the structural part is the frozen CSM path; both nonstructural families and the loss ride the same performance points', () => {
  const levels = powerLawLevels();
  const curve = Loss.capacityCurve(CSM.capacity.HC.S1M);
  const kFor = (rp) => CSM.degradationK.S1M.HC[{ short: 0, moderate: 1, long: 2 }[Loss.durationClass(rp)]];
  const fragilities = { structural: HAZUS.structural.HC.S1M, nonstructuralDrift: CSM.nonstructuralDrift.HC.S1M, nonstructuralAccel: CSM.nonstructuralAccel.HC.S1M };
  const repair = { structural: CSM.repairCostRatioPct.structural.COM4, acceleration: CSM.repairCostRatioPct.acceleration.COM4, drift: CSM.repairCostRatioPct.drift.COM4 };
  const full = Loss.analyzeBuilding(curve, levels, fragilities, repair, { kFor, years: 50 });
  const structuralOnly = Loss.analyzeCapacitySpectrum(curve, levels, fragilities.structural, repair.structural, { kFor });
  assert.deepEqual(full.structural.rates, structuralOnly.damageStateRates);
  assert.equal(full.structuralEalRatio, structuralOnly.ealRatio);
  assert.equal(full.loss.ealRatio.structural, structuralOnly.ealRatio);
  assert.deepEqual(Object.keys(full).sort(), ['loss', 'nonstructuralAccel', 'nonstructuralDrift', 'response', 'structural', 'structuralEalRatio'].sort());
  assert.equal(full.nonstructuralDrift.years, 50);
  assert.ok(full.nonstructuralDrift.probs.every((p, k) => p >= full.nonstructuralDrift.probs[k + 1] || k === 3), 'exceedance probabilities decrease with the state');
  // no repair table: rates only
  const bare = Loss.analyzeBuilding(curve, levels, fragilities, null, { kFor });
  assert.equal(bare.loss, undefined);
  assert.equal(bare.structuralEalRatio, undefined);
  // drift only
  const driftOnly = Loss.analyzeBuilding(curve, levels, { structural: fragilities.structural, nonstructuralDrift: fragilities.nonstructuralDrift }, repair, { kFor });
  assert.equal(driftOnly.nonstructuralAccel, undefined);
  assert.equal(driftOnly.loss.ealRatio.nonstructuralAccel, 0);
  assert.deepEqual(driftOnly.loss.ep.nonstructuralAccel, []);
  assert.ok(driftOnly.loss.buildingEalRatio > driftOnly.loss.ealRatio.structural);
});

test('frozen nonstructural report: verdicts stay as measured (H5 and H6 pass, H7 falsified at two inland cities, H8 passes)', () => {
  const REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json');
  const REPORT = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  assert.equal(REPORT.schema, 'quake-sim-loss-california-ns-v1');
  const v = REPORT.verdicts;
  assert.equal(v.partial, false);
  assert.equal(v.H5_floor.pass, true);
  assert.equal(v.H5_floor.worstRatio, 1);
  assert.equal(v.H5_floor.worst.typology, 'URML-PC-RES1', 'the floor binds exactly for pre-code masonry');
  assert.equal(v.H6_nonstructural_dominance.pass, true);
  assert.equal(v.H6_nonstructural_dominance.minNonstructuralShare, 0.610175);
  assert.ok(v.H6_nonstructural_dominance.rows.every((r) => r.nonstructuralShare > 0.5) && v.H6_nonstructural_dominance.rows.length === 25);
  assert.equal(v.H7_drift_dominance.pass, false);
  assert.equal(v.H7_drift_dominance.minDriftShare, 0.482473);
  assert.equal(v.H7_drift_dominance.maxDriftShare, 0.765737);
  const below = v.H6_nonstructural_dominance.rows.filter((r) => r.driftShareOfNonstructural <= 0.5).map((r) => r.site + '/' + r.typology);
  assert.deepEqual(below, ['sacramento/C1M-HC-COM4', 'fresno/C1M-HC-COM4']);
  assert.equal(v.H8_plausibility_band.pass, true);
  assert.equal(v.H8_plausibility_band.buildingEalRatio, 0.0030614042);
  // headline: Los Angeles building repair EAL and its decomposition
  const la = REPORT.results.losangeles.typologies;
  assert.deepEqual(la['W1-HC-RES1'].ealRatio, { structural: 0.00045207287, nonstructuralDrift: 0.0017341734, nonstructuralAccel: 0.00087515792, building: 0.0030614042 });
  assert.equal(la['URML-PC-RES1'].ealRatio.building, 0.01104817);
  assert.equal(la['W1-PC-RES1'].ealRatio.building, 0.0065919682);
  assert.equal(la['C1M-HC-COM4'].ealRatio.building, 0.0011003388);
  assert.equal(la['S1M-HC-COM4'].ealRatio.building, 0.001100081);
  // the structural-only figures of follow-up (1) were a lower bound: the building repair EAL is
  // 2.57-7.27x the structural one (wood frame high-code the most, pre-code masonry the least)
  const ratios = [];
  for (const site of Object.values(REPORT.results)) {
    for (const t of Object.values(site.typologies)) {
      ratios.push(t.ealRatio.building / t.ealRatio.structural);
      assert.ok(t.ealRatio.building > t.ealRatio.structural * 2.5 && t.ealRatio.building < t.ealRatio.structural * 7.5, t.type);
      // p8-rounded parts: the building figure is their sum within the rounding of four printed values
      assert.ok(Math.abs(t.ealRatio.building - (t.ealRatio.structural + t.ealRatio.nonstructuralDrift + t.ealRatio.nonstructuralAccel)) <= 1e-7 * t.ealRatio.building, t.type);
      assert.equal(t.responseInversions, 0);
      assert.deepEqual(t.repairRatioPct, {
        structural: CSM.repairCostRatioPct.structural[t.occupancy],
        acceleration: CSM.repairCostRatioPct.acceleration[t.occupancy],
        drift: CSM.repairCostRatioPct.drift[t.occupancy]
      });
    }
  }
  assert.equal(Math.min(...ratios), 2.5652535048976284, 'fresno URML-PC');
  assert.equal(Math.max(...ratios), 7.273591467581214, 'sacramento W1-HC');
  // the floor is binding on most levels for URML-PC and for the Complete state of acceleration-sensitive components everywhere
  assert.equal(la['URML-PC-RES1'].floorBindingLevels.both, 166);
  assert.ok(la['W1-HC-RES1'].floorBindingLevels.both === 0 && la['W1-HC-RES1'].floorBindingLevels.accel > 150);
  // 50-year probabilities, Los Angeles W1-HC: nonstructural damage is the likelier outcome
  assert.equal(la['W1-HC-RES1'].damageStateProbs50y.nonstructuralDrift[1], 0.55172065);
  assert.equal(la['W1-HC-RES1'].damageStateProbs50y.structural[3], 0.013865931, 'same structural figure as the frozen CSM report');
  assert.equal(la['URML-PC-RES1'].damageStateProbs50y.nonstructuralDrift[3], la['URML-PC-RES1'].damageStateProbs50y.structural[3]);
  // consistency with the frozen CSM report: every structural figure identical
  for (const site of Object.values(REPORT.structuralConsistencyWithCsmReport)) {
    for (const c of Object.values(site)) assert.ok(c.ealRatioIdentical && c.ratesIdentical);
  }
  assert.equal(REPORT.provenance.hazusCsm.dataFileSha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-csm.json'))).digest('hex'));
  assert.equal(REPORT.provenance.csmReport.generatedAt, '2026-12-06');
  assert.match(REPORT.method.loss, /Contents, inventory and business interruption stay out of scope/);
});

test('preregistration header: frozen before the first run, the smoke-test disclosure is on record', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california-ns.js'), 'utf8');
  assert.match(src, /Preregistration frozen 2026-12-06, BEFORE the first scoring run/);
  assert.match(src, /Disclosed before the first run: H7's direction was chosen after a smoke test/);
  assert.match(src, /SYNTHETIC power-law hazard/);
  // disclosed post-run correction: partial reports carry no verdict for any hypothesis
  assert.match(src, /Post-run correction \(2026-12-06, disclosed; no hypothesis, band, typology or/);
  assert.match(src, /reproduced byte-identical/);
  // a partial report is never verdict-bearing
  const REPORT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json'), 'utf8'));
  const partial = Scorecard.evaluate({ losangeles: REPORT.results.losangeles });
  assert.equal(partial.partial, true);
  for (const h of ['H5_floor', 'H6_nonstructural_dominance', 'H7_drift_dominance', 'H8_plausibility_band']) {
    assert.equal(partial[h].evaluated, false, h);
    assert.equal(partial[h].pass, false, h);
  }
  assert.equal(Scorecard.evaluate(REPORT.results).H7_drift_dominance.pass, false, 'the frozen full result re-evaluates identically');
  assert.equal(Scorecard.evaluate(REPORT.results).H6_nonstructural_dominance.pass, true);
});

test('live replay: Los Angeles URML-PC and W1-HC nonstructural rates recompute to the frozen values', () => {
  const REPORT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json'), 'utf8'));
  const levels = CsmScorecard.hazardLevels(CsmScorecard.SITES.losangeles);
  for (const ty of CsmScorecard.TYPOLOGIES.filter((t) => t.id === 'URML-PC-RES1' || t.id === 'W1-HC-RES1')) {
    const frozen = REPORT.results.losangeles.typologies[ty.id];
    const got = Scorecard.computeTypology(ty, levels);
    for (const fam of ['structural', 'nonstructuralDrift', 'nonstructuralAccel']) {
      for (let k = 0; k < 4; k++) {
        assert.equal(+got.damageStateRates[fam][k].toPrecision(6), +frozen.damageStateRates[fam][k].toPrecision(6), ty.id + ' ' + fam + ' rate ' + k);
        assert.equal(+got.damageStateProbs50y[fam][k].toPrecision(6), +frozen.damageStateProbs50y[fam][k].toPrecision(6), ty.id + ' ' + fam + ' prob ' + k);
      }
    }
    for (const key of Object.keys(frozen.ealRatio)) assert.equal(+got.ealRatio[key].toPrecision(6), +frozen.ealRatio[key].toPrecision(6), ty.id + ' EAL ' + key);
    assert.equal(got.nonstructuralShare, frozen.nonstructuralShare);
    assert.equal(got.floorBindingLevels.both, frozen.floorBindingLevels.both);
  }
});
