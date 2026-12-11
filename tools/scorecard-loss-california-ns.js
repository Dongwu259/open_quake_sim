#!/usr/bin/env node
'use strict';
// tools/scorecard-loss-california-ns.js — v7.2.1 C3 follow-up (2): NONSTRUCTURAL
// damage and the building repair loss of the Hazus 6.1 capacity-spectrum
// method, on the same OUR-PSHA hazard and performance points as follow-up (1)
// (tools/scorecard-loss-california-csm.js, frozen): drift-sensitive components
// (Tables 5-24..5-27) driven by the peak displacement, acceleration-sensitive
// components (Tables 5-29..5-34) by the peak acceleration of the same point,
// the Section 5.6.1.3 floor (nonstructural Complete damage never below the
// structural one), repair-cost ratios of Tables 11-2/11-3/11-4.
//
// Preregistration frozen 2026-12-06, BEFORE the first scoring run.
// Everything of the hazard side, the capacity curves, the demand spectrum, the
// degradation factors and the structural fragilities is the frozen CSM
// scorecard's; this run adds the nonstructural consequence model. The
// structural EAL ratio of every site x typology must reproduce the frozen CSM
// report (reported as a consistency check, not a hypothesis).
//
// ── Hypotheses (frozen before the first run; verdicts recorded as measured) ──
//   H5 FLOOR (necessary condition of Section 5.6.1.3): for every site,
//      typology and damage state the exceedance rate of both nonstructural
//      families is at least the structural Complete-damage rate (1e-12).
//   H6 NONSTRUCTURAL DOMINANCE: drift- plus acceleration-sensitive damage
//      contributes more than 50 % of the building repair EAL for every pilot
//      typology at every site.
//   H7 DRIFT DOMINANCE: drift-sensitive loss exceeds acceleration-sensitive
//      loss (more than 50 % of the nonstructural EAL) for every pilot typology
//      at every site.
//   H8 PLAUSIBILITY (expert band, NOT a calibrated reference): the building
//      repair EAL ratio (structural + nonstructural, per year, fraction of the
//      building replacement cost) of W1-HC (RES1) at Los Angeles lies in
//      [1e-3, 3e-2].
//
// Disclosed before the first run: H7's direction was chosen after a smoke test
// of the engine on a SYNTHETIC power-law hazard (SAS/SA1 = 2.5, far more
// intense than any site) showed drift-dominance for W1, S1M and URML; H8's
// band after the same smoke test. No site x typology nonstructural value had
// been computed. Diagnostics without a verdict: the number of hazard levels on
// which the Section 5.6.1.3 floor is binding, 50-year damage probabilities,
// shares per family.
//
// Post-run correction (2026-12-06, disclosed; no hypothesis, band, typology or
// measured value changed): the verdict of a PARTIAL report (fewer sites than
// SITES) was not gated for H5 and H8 (H6 and H7 were), so a one-site report
// could read "pass". Found by tests/loss-nonstructural.test.js before
// anything shipped. Full-report verdicts are unaffected; the frozen report was
// re-run after the correction and reproduced byte-identical.
//
// Usage: node tools/scorecard-loss-california-ns.js [--write] [--only <siteKey>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Loss = require('../public/loss-estimation.js');
const CSM = require('../tools/scorecard-loss-california-csm.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json');
const CSM_DATA_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-csm.json');
const HAZUS_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json');
const MODEL_PATH = path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json');
const CSM_REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-csm-report.json');
const DATA = JSON.parse(fs.readFileSync(CSM_DATA_PATH, 'utf8'));
const HAZUS = JSON.parse(fs.readFileSync(HAZUS_PATH, 'utf8'));
const MODEL = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const p8 = (v) => +v.toPrecision(8);
const DURATION_INDEX = { short: 0, moderate: 1, long: 2 };

function kForType(type, level) {
  const row = DATA.degradationK[type][level];
  return (rp) => row[DURATION_INDEX[Loss.durationClass(rp)]];
}

/** Nonstructural damage and building loss of one typology on given hazard levels. */
function computeTypology(ty, levels) {
  const curve = Loss.capacityCurve(DATA.capacity[ty.level][ty.type]);
  const fragilities = {
    structural: HAZUS.structural[ty.level][ty.type],
    nonstructuralDrift: DATA.nonstructuralDrift[ty.level][ty.type],
    nonstructuralAccel: DATA.nonstructuralAccel[ty.level][ty.type]
  };
  const repair = {
    structural: DATA.repairCostRatioPct.structural[ty.occupancy],
    acceleration: DATA.repairCostRatioPct.acceleration[ty.occupancy],
    drift: DATA.repairCostRatioPct.drift[ty.occupancy]
  };
  const res = Loss.analyzeBuilding(curve, levels, fragilities, repair, { years: 50, kFor: kForType(ty.type, ty.level) });
  // on how many hazard levels is the floor binding (structural Complete above BOTH nonstructural Complete probabilities)?
  let floorBinding = 0, floorBindingDrift = 0, floorBindingAccel = 0;
  for (let j = 0; j < res.response.dIn.length; j++) {
    const d = res.response.dIn[j], a = res.response.aG[j];
    const ps = Loss.fragility(d, fragilities.structural.medianIn[3], fragilities.structural.beta[3]);
    const pd = Loss.fragility(d, fragilities.nonstructuralDrift.median[3], fragilities.nonstructuralDrift.beta[3]);
    const pa = Loss.fragility(a, fragilities.nonstructuralAccel.median[3], fragilities.nonstructuralAccel.beta[3]);
    if (ps > pd) floorBindingDrift++;
    if (ps > pa) floorBindingAccel++;
    if (ps > pd && ps > pa) floorBinding++;
  }
  return {
    type: ty.type, designLevel: ty.level, occupancy: ty.occupancy,
    damageStateRates: { structural: res.structural.rates.map(p8), nonstructuralDrift: res.nonstructuralDrift.rates.map(p8), nonstructuralAccel: res.nonstructuralAccel.rates.map(p8) },
    damageStateProbs50y: { structural: res.structural.probs.map(p8), nonstructuralDrift: res.nonstructuralDrift.probs.map(p8), nonstructuralAccel: res.nonstructuralAccel.probs.map(p8) },
    ealRatio: { structural: p8(res.loss.ealRatio.structural), nonstructuralDrift: p8(res.loss.ealRatio.nonstructuralDrift), nonstructuralAccel: p8(res.loss.ealRatio.nonstructuralAccel), building: p8(res.loss.buildingEalRatio) },
    nonstructuralShare: +res.loss.nonstructuralShare.toPrecision(6),
    driftShareOfNonstructural: +res.loss.driftShareOfNonstructural.toPrecision(6),
    repairRatioPct: repair,
    floorBindingLevels: { both: floorBinding, drift: floorBindingDrift, accel: floorBindingAccel, of: res.response.dIn.length },
    responseInversions: res.response.inversions
  };
}

function computeSite(siteKey) {
  const levels = CSM.hazardLevels(CSM.SITES[siteKey]);
  const out = {};
  for (const ty of CSM.TYPOLOGIES) out[ty.id] = computeTypology(ty, levels);
  return { typologies: out, hazardLevels: levels.sasG.length };
}

function evaluate(results) {
  const siteKeys = Object.keys(results);
  const partial = siteKeys.length < Object.keys(CSM.SITES).length;
  const all = [];
  for (const k of siteKeys) for (const ty of CSM.TYPOLOGIES) all.push({ site: k, ty: ty.id, r: results[k].typologies[ty.id] });
  let minRatio = Infinity, worst = null;
  for (const x of all) {
    for (const fam of ['nonstructuralDrift', 'nonstructuralAccel']) {
      for (let k = 0; k < 4; k++) {
        const ratio = x.r.damageStateRates[fam][k] / x.r.damageStateRates.structural[3];
        if (ratio < minRatio) { minRatio = ratio; worst = { site: x.site, typology: x.ty, family: fam, state: k, ratio: p8(ratio) }; }
      }
    }
  }
  const h5 = { worstRatio: minRatio, worst: worst, pass: !partial && isFinite(minRatio) && minRatio >= 1 - 1e-12 };
  const shares = all.map((x) => ({ site: x.site, typology: x.ty, nonstructuralShare: x.r.nonstructuralShare, driftShareOfNonstructural: x.r.driftShareOfNonstructural, buildingEalRatio: x.r.ealRatio.building }));
  const h6 = { rows: shares, minNonstructuralShare: Math.min(...shares.map((s) => s.nonstructuralShare)), pass: shares.every((s) => s.nonstructuralShare > 0.5) };
  const h7 = { minDriftShare: Math.min(...shares.map((s) => s.driftShareOfNonstructural)), maxDriftShare: Math.max(...shares.map((s) => s.driftShareOfNonstructural)), pass: shares.every((s) => s.driftShareOfNonstructural > 0.5) };
  const la = results.losangeles && results.losangeles.typologies['W1-HC-RES1'];
  const h8 = la ? { site: 'losangeles', typology: 'W1-HC-RES1', buildingEalRatio: la.ealRatio.building, band: [1e-3, 3e-2] } : null;
  if (h8) h8.pass = !partial && h8.buildingEalRatio >= 1e-3 && h8.buildingEalRatio <= 3e-2;
  return {
    partial: partial,
    H5_floor: Object.assign({ hypothesis: 'every nonstructural exceedance rate >= the structural Complete-damage rate (Section 5.6.1.3)', evaluated: !partial }, h5),
    H6_nonstructural_dominance: { hypothesis: 'nonstructural damage > 50 % of the building repair EAL for every typology at every site', rows: h6.rows, minNonstructuralShare: h6.minNonstructuralShare, pass: !partial && h6.pass, evaluated: !partial },
    H7_drift_dominance: { hypothesis: 'drift-sensitive > 50 % of the nonstructural EAL for every typology at every site', minDriftShare: h7.minDriftShare, maxDriftShare: h7.maxDriftShare, pass: !partial && h7.pass, evaluated: !partial },
    H8_plausibility_band: h8 ? Object.assign({ hypothesis: 'W1-HC RES1 building repair EAL ratio at Los Angeles in [1e-3, 3e-2] per year (expert band, not a calibration)', evaluated: !partial }, h8) : null
  };
}

function buildReport(results) {
  const csmReport = JSON.parse(fs.readFileSync(CSM_REPORT_PATH, 'utf8'));
  const structuralConsistency = {};
  for (const k of Object.keys(results)) {
    structuralConsistency[k] = {};
    for (const ty of CSM.TYPOLOGIES) {
      const frozen = csmReport.results[k] && csmReport.results[k].typologies[ty.id];
      const here = results[k].typologies[ty.id];
      structuralConsistency[k][ty.id] = frozen ? {
        ealRatioIdentical: here.ealRatio.structural === frozen.ealRatio,
        ratesIdentical: JSON.stringify(here.damageStateRates.structural) === JSON.stringify(frozen.damageStateRates)
      } : null;
    }
  }
  return {
    schema: 'quake-sim-loss-california-ns-v1',
    generatedAt: new Date().toISOString().slice(0, 10),
    preregistration: 'tools/scorecard-loss-california-ns.js header (frozen 2026-12-06, before the first scoring run)',
    method: {
      demand: 'the frozen CSM performance points (tools/scorecard-loss-california-csm.js): capacity curve, standardized demand spectrum, hysteretic damping, degradation factor by return-period duration class',
      nonstructural: 'Hazus 6.1 Sections 5.4.2.3 / 5.4.2.4 / 5.6.1.3: drift-sensitive fragility at the peak displacement, acceleration-sensitive fragility at the peak acceleration of the same point; nonstructural Complete damage never below the structural one (floor on the exceedance probability, lighter states follow)',
      loss: 'building repair EAL = structural + acceleration-sensitive + drift-sensitive (Eqs. 11-1..11-8), each family by its repair-cost ratio table; a fraction of the building replacement cost per year. Contents, inventory and business interruption stay out of scope.',
      probabilities: 'Poisson, 50-year horizon',
      units: { ealRatio: 'fraction of building replacement cost per year', rates: 'per year' }
    },
    provenance: {
      hazusCsm: { title: DATA.provenance.source.title, url: DATA.provenance.source.url, pdfSha256: DATA.provenance.source.sha256, dataFileSha256: sha256File(CSM_DATA_PATH), validation: DATA.provenance.validation },
      hazusFragility: { dataFileSha256: sha256File(HAZUS_PATH) },
      hazard: { model: 'public/geojson/psha-source-model-california.json', sha256: sha256File(MODEL_PATH), schema: MODEL.schema, vs30: 600 },
      csmReport: { file: 'tools/data/loss-california-csm-report.json', generatedAt: csmReport.generatedAt }
    },
    sites: CSM.SITES && Object.fromEntries(Object.entries(CSM.SITES).map(([k, s]) => [k, { label: s.label, lat: s.lat, lng: s.lng, vs30: s.vs30 }])),
    typologies: CSM.TYPOLOGIES,
    results: results,
    structuralConsistencyWithCsmReport: structuralConsistency,
    verdicts: evaluate(results)
  };
}

function main() {
  const only = process.argv.indexOf('--only');
  const keys = only >= 0 ? [process.argv[only + 1]] : Object.keys(CSM.SITES);
  for (const k of keys) if (!CSM.SITES[k]) throw new Error('unknown site ' + k);
  const results = {};
  for (const k of keys) {
    const t0 = Date.now();
    results[k] = computeSite(k);
    console.error(k + ' done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const report = buildReport(results);
  if (process.argv.includes('--write')) {
    if (only >= 0) throw new Error('--write needs the full run (no --only)');
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  }
  console.log(JSON.stringify(report, null, 1));
}

module.exports = { computeTypology, computeSite, evaluate, buildReport };
if (require.main === module) main();
