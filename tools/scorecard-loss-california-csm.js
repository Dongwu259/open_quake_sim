#!/usr/bin/env node
'use strict';
// tools/scorecard-loss-california-csm.js — v7.2.1 C3 follow-up ①: the OUR
// California region-pack PSHA (UCERF3 v3 pack, four-model NGA-West2 crustal
// tree) through the FEMA Hazus 6.1 CAPACITY-SPECTRUM method (Sections 5.4.1
// and 5.6.1), structural damage — replacing the equal-displacement screening
// demand of tools/scorecard-loss-california.js (that report stays frozen as
// the screening baseline).
//
// Preregistration frozen 2026-12-06, BEFORE the first scoring run.
// Consequence side: public/geojson/hazus-csm.json (Hazus 6.1 Earthquake Model
// Technical Manual, FEMA, public domain; PDF sha256 59b7e55a…; capacity curves
// Tables 5-10..5-15 and degradation factors Table 5-42 parsed verbatim by
// tools/extract-hazus-csm.py) + the structural fragilities of the first pilot
// (geojson/hazus-fragility.json). Hazard side: the shipped california pack at
// five California city sites, Vs30 600.
//
// ── Fixed choices (not tuned) ────────────────────────────────────────────
//   * Hazard curves at 0.3 s and 1.0 s on one gal grid (0.5–60,000 gal, 200
//     levels). Hazard level j = the 0.3-s curve's grid point j: SAS_j is that
//     grid value, SA1_j is the 1-s curve's ordinate at the same annual rate
//     (log-log between grid points), lambda_j is that rate.
//   * Demand spectrum of Eqs. 5-11..5-15 (standardized shape, T_VD = 10 s),
//     reduced by Eqs. 5-7/5-8 for the effective damping of Eq. 5-10 with
//     B_E = 5 % for every type (the manual prints no per-type values).
//   * Degradation factor k of Table 5-42 by the return-period duration class
//     of Section 5.6.1.1 (RP < sqrt(200·500) Short, ≤ sqrt(1000·1500)
//     Moderate, else Long).
//   * Capacity curve: linear to yield, PARABOLA to the ultimate point
//     (horizontal tangent there, as Figure 5-3 shows), plastic beyond. The
//     straight-segment alternative is a reported sensitivity, not an arm.
//   * Structural repair cost only (Table 11-2); nonstructural damage is the
//     next follow-up. One building each — no exposure inventory.
//
// ── Hypotheses (frozen before the first run; verdicts recorded as measured) ──
//   H1 ENGINE FIXED POINT (engineering acceptance, developed with the engine):
//      every performance point of every level, typology and site lies on the
//      capacity curve (|a_p - a(d_p)| <= 1e-12), lies on the demand spectrum
//      reduced for its own effective damping (relative residual <= 1e-9, or
//      sits on the constant-displacement branch below its top), and its
//      hysteretic damping equals the one obtained from a loop area computed by
//      an independent dense integration of the Masing loop (relative diff
//      <= 1e-6 on the subsample of levels with RP >= 20 yr, one level in four).
//   H2 CAPACITY-SHAPE SIGN (mechanism, falsifiable): at RP475, at every site,
//      the performance-point displacement of the ductile high-code types
//      W1-HC, C1M-HC and S1M-HC is BELOW the unreduced standardized-spectrum
//      displacement at their period Te, while the brittle pre-code masonry
//      URML-PC is ABOVE it by at least a factor of 2.
//   H3 MONOTONE RESPONSE: the peak displacement never decreases from one
//     hazard level to the next more intense one, for every typology and site
//     (zero inversions).
//   H4 PLAUSIBILITY (expert band, NOT a calibrated reference): 50-year
//      Complete-damage probability at Los Angeles of URML-PC (RES1) in
//      [0.10, 0.90] and of W1-HC (RES1) in [1e-5, 0.02].
//
// Disclosed before the first run: H2-H4 were written after exercising the
// engine on HYPOTHETICAL spectra (SAS 0.2-2 g, SA1 = SAS/2.5) and after timing
// one hazard curve at Los Angeles; no site x typology loss had been computed.
// Diagnostics reported without a verdict: performance points at named return
// periods, ratio to the first pilot's screening demand, structural AAL ratio
// versus the first pilot, parabola-versus-straight-segment sensitivity.
//
// ── Amendment (2026-12-06, disclosed before the first VALID run) ──────────
//   Run #1 (2026-12-06, about 22:50 local) is VOID — three engine defects, all removed
//   before any verdict was read as a measurement:
//     (a) the closed-form integral of the capacity curve carried a wrong
//         constant on and beyond the ultimate point (the hardening increment
//         averages 2/3 of itself over the parabola; 1/6 was coded), so the
//         hysteresis loop area of a post-ultimate response was too small —
//         zero for several types — and jumped at Du. H1's demand check
//         exposed it; the one S1M-HC response inversion per site came from it.
//     (b) a performance point that belongs on the demand's constant-
//         displacement branch was placed at the end of the UNREDUCED demand
//         instead of the end for its own damping (random fixed-point probe
//         run while the tests were written).
//     (c) with T_AVB beyond T_VD (a degenerate spectral shape the five sites
//         never produce: SAS/SA1 would have to reach the 10-s corner) the
//         demand plateau ran past T_VD; Eq. 5-13 governs every period beyond
//         T_VD. Caught by the elastic branch anchors of the test file.
//   The H1 check was corrected as well: it skipped points beyond the branch
//   instead of failing them, and compared RELATIVE loop-area differences at
//   near-yield points where the hysteretic damping is ~0 (ill-conditioned;
//   now relative above 0.1 percentage points and absolute 1e-3 points below).
//   Run #1 verdicts as measured with the defective engine, for the record:
//   H1 FAIL, H2 FAIL (all five sites), H3 FAIL (5 inversions), H4 PASS
//   (URML-PC 0.2735, W1-HC 0.0142). No hypothesis, band or typology was
//   changed after seeing them; the run below is the first valid measurement.
//
// ── Post-run diagnostic (2026-12-06, disclosed) ──────────────────────────
//   Run #2 froze H1 = FAIL on its relative loop-area criterion (W1-PC at
//   three sites, 1.52e-6 against 1e-6; the other three criteria pass). The
//   verdict stands. The exceedances lie at hazard levels with return periods
//   beyond 1e11 years where the 20,000-point reference integral cannot
//   resolve the yield-region features of a loop thousands of inches wide; a
//   200,000-point reference reads ~1e-8. The report now carries that dense
//   reading as clearly-labelled diagnostic fields. No verdict, criterion,
//   band or typology was changed.
//
// Usage: node tools/scorecard-loss-california-csm.js [--write] [--only <siteKey>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Physics = require('../public/physics.js');
const Loss = require('../public/loss-estimation.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'loss-california-csm-report.json');
const CSM_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-csm.json');
const HAZUS_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json');
const MODEL_PATH = path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json');
const SCREENING_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-report.json');
const CSM = JSON.parse(fs.readFileSync(CSM_PATH, 'utf8'));
const HAZUS = JSON.parse(fs.readFileSync(HAZUS_PATH, 'utf8'));
const MODEL = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

const SITES = {
  losangeles: { lat: 34.0522, lng: -118.2437, vs30: 600, label: 'Los Angeles' },
  sanfrancisco: { lat: 37.7749, lng: -122.4194, vs30: 600, label: 'San Francisco' },
  sandiego: { lat: 32.7157, lng: -117.1611, vs30: 600, label: 'San Diego' },
  sacramento: { lat: 38.5816, lng: -121.4944, vs30: 600, label: 'Sacramento' },
  fresno: { lat: 36.7378, lng: -119.7871, vs30: 600, label: 'Fresno' }
};
const TYPOLOGIES = [
  { id: 'W1-HC-RES1', type: 'W1', level: 'HC', occupancy: 'RES1' },
  { id: 'W1-PC-RES1', type: 'W1', level: 'PC', occupancy: 'RES1' },
  { id: 'URML-PC-RES1', type: 'URML', level: 'PC', occupancy: 'RES1' },
  { id: 'C1M-HC-COM4', type: 'C1M', level: 'HC', occupancy: 'COM4' },
  { id: 'S1M-HC-COM4', type: 'S1M', level: 'HC', occupancy: 'COM4' }
];
const DUCTILE_HIGH_CODE = ['W1-HC-RES1', 'C1M-HC-COM4', 'S1M-HC-COM4'];
const BRITTLE = 'URML-PC-RES1';
const IM_LO_GAL = 0.5, IM_HI_GAL = 60000, IM_N = 200;
const NAMED_RP = [100, 250, 475, 975, 1500, 2475];
const RP_PROXY = 475;
const G = Loss.STANDARD_GAL;
const DURATION_INDEX = { short: 0, moderate: 1, long: 2 };

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const p8 = (v) => +v.toPrecision(8);

/** Gal level at which a non-increasing rate sequence crosses `rate` (log-log between grid points). */
function invertRate(grid, rates, rate) {
  if (!(rate > 0)) return grid[grid.length - 1];
  if (rate >= rates[0]) return grid[0];
  for (let i = 0; i < grid.length - 1; i++) {
    if (rates[i] >= rate && rate > rates[i + 1]) {
      if (rates[i + 1] <= 0) { // extrapolate on the slope of the previous interval
        if (i === 0) return grid[i];
        const m = (Math.log(rates[i - 1]) - Math.log(rates[i])) / (Math.log(grid[i]) - Math.log(grid[i - 1]));
        return grid[i] * Math.exp((Math.log(rates[i]) - Math.log(rate)) / m);
      }
      const f = (Math.log(rates[i]) - Math.log(rate)) / (Math.log(rates[i]) - Math.log(rates[i + 1]));
      return grid[i] * Math.pow(grid[i + 1] / grid[i], f);
    }
  }
  return grid[grid.length - 1];
}

/** Hazard levels of one site: the 0.3-s grid, the 1-s ordinate at equal rate. */
function hazardLevels(site) {
  const grid = Loss.logGrid(IM_LO_GAL, IM_HI_GAL, IM_N);
  const h30 = Physics.hazardCurve(MODEL, site, 'sa:0.30', { years: 50, imLevels: grid }).meanRate;
  const h1 = Physics.hazardCurve(MODEL, site, 'sa:1.00', { years: 50, imLevels: grid }).meanRate;
  const levels = { gridGal: grid, sasG: [], sa1G: [], annualRates: [] };
  for (let j = 0; j < grid.length; j++) {
    levels.sasG.push(grid[j] / G);
    levels.sa1G.push(invertRate(grid, h1, h30[j]) / G);
    levels.annualRates.push(h30[j]);
  }
  levels.rateAt1sGrid = h1;
  return levels;
}

/** Independent Masing loop area: dense trapezoid of U(x) - L(x) on [-D, D]. */
function masingLoopAreaNumeric(a, D, n) {
  const A = a(D), h = 2 * D / n;
  const width = (x) => 4 * a(0.5 * (x + D)) - 2 * A;
  let s = 0.5 * (width(-D) + width(D));
  for (let i = 1; i < n; i++) s += width(-D + i * h);
  return s * h;
}

/** Unreduced standardized-spectrum displacement (inches) at period te. */
function elasticStandardSd(sasG, sa1G, te) {
  const dem = Loss.demandSpectrum(sasG, sa1G, Loss.DEFAULT_ELASTIC_DAMPING_PCT, Loss.DEFAULT_TVD_SEC);
  const sa = te <= dem.tavbSec ? dem.a0G : (te <= Loss.DEFAULT_TVD_SEC ? dem.cInPerSec / (Loss.G_IN_PER_S2 * te) : 0);
  return te <= Loss.DEFAULT_TVD_SEC ? Loss.G_IN_PER_S2 * sa * te * te : dem.dEndIn;
}

function interpolateLog(x, xs, ys) {
  if (!(x > 0) || x <= xs[0]) return ys[0];
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 0;
  while (xs[i + 1] <= x) i++;
  const f = Math.log(x / xs[i]) / Math.log(xs[i + 1] / xs[i]);
  const y0 = ys[i], y1 = ys[i + 1];
  return y0 > 0 && y1 > 0 ? Math.exp(Math.log(y0) + f * (Math.log(y1) - Math.log(y0))) : y0 + f * (y1 - y0);
}

function kForType(type, level) {
  const row = CSM.degradationK[type][level];
  return (rp) => row[DURATION_INDEX[Loss.durationClass(rp)]];
}

function computeTypology(ty, levels, siteKey) {
  const curve = Loss.capacityCurve(CSM.capacity[ty.level][ty.type]);
  const te = curve.periodSec;
  const row = HAZUS.structural[ty.level][ty.type];
  const repair = HAZUS.structuralRepairCostRatioPct[ty.occupancy];
  const res = Loss.analyzeCapacitySpectrum(curve, levels, row, repair, { years: 50, kFor: kForType(ty.type, ty.level) });
  const resp = res.response, n = resp.dIn.length;
  // H1 residuals
  let maxCap = 0, maxDemand = 0, maxLoopRel = 0, maxLoopAbs = 0, loopPoints = 0, onBranch = 0, maxLoopRelDense = 0, densePoints = 0, worstLoop = null;
  const kFn = kForType(ty.type, ty.level);
  for (let j = 0; j < n; j++) {
    const d = resp.dIn[j], a = resp.aG[j];
    maxCap = Math.max(maxCap, Math.abs(a - curve.ordinate(d)));
    const beff = Loss.effectiveDamping(curve, d, kFn(resp.returnPeriodYears[j]), Loss.DEFAULT_ELASTIC_DAMPING_PCT);
    const dem = Loss.demandSpectrum(levels.sasG[j], levels.sa1G[j], beff, Loss.DEFAULT_TVD_SEC);
    const s = dem.sa(d);
    if (d >= dem.dEndIn * (1 - 1e-9) && dem.dEndIn > dem.d1In && a <= dem.topAtEndG * (1 + 1e-12)) {
      onBranch++; // sits on the constant-displacement branch, below its top
    } else if (s == null) {
      maxDemand = Infinity; // beyond the demand for its own damping: a failed fixed point
    } else {
      maxDemand = Math.max(maxDemand, Math.abs(s - a) / Math.max(a, 1e-300));
    }
    if (resp.returnPeriodYears[j] >= 20 && j % 4 === 0 && d > curve.dyIn) {
      const kHere = kFn(resp.returnPeriodYears[j]);
      const numeric = 100 * kHere * masingLoopAreaNumeric(curve.ordinate, d, 20000) / (2 * Math.PI * d * a);
      const analytic = beff - Loss.DEFAULT_ELASTIC_DAMPING_PCT;
      maxLoopAbs = Math.max(maxLoopAbs, Math.abs(numeric - analytic));
      if (analytic >= 0.1) {
        const relDiff = Math.abs(numeric - analytic) / analytic;
        if (relDiff > maxLoopRel) { maxLoopRel = relDiff; worstLoop = { dIn: p8(d), aG: p8(a), returnPeriodYears: p8(resp.returnPeriodYears[j]), ductility: p8(d / curve.dyIn) }; }
        if (relDiff > 5e-7) { // only near the criterion: the dense reference costs 10x
          const dense = 100 * kHere * masingLoopAreaNumeric(curve.ordinate, d, 200000) / (2 * Math.PI * d * a);
          maxLoopRelDense = Math.max(maxLoopRelDense, Math.abs(dense - analytic) / analytic);
          densePoints++;
        }
      }
      loopPoints++;
    }
  }
  const rp = resp.returnPeriodYears;
  const at = {};
  for (const r of NAMED_RP) {
    const sas = interpolateLog(r, rp, levels.sasG), sa1 = interpolateLog(r, rp, levels.sa1G);
    const d = interpolateLog(r, rp, resp.dIn);
    at['rp' + r] = {
      sasG: p8(sas), sa1G: p8(sa1), dIn: p8(d), aG: p8(interpolateLog(r, rp, resp.aG)),
      beffPct: p8(interpolateLog(r, rp, resp.beffPct)),
      duration: Loss.durationClass(r),
      elasticStandardIn: p8(elasticStandardSd(sas, sa1, te)),
      straightSegmentDIn: p8(Loss.performancePoint(curve, sas, sa1, { k: kFn(r), shape: 'trilinear' }).dIn)
    };
    at['rp' + r].ratioToElastic = +(at['rp' + r].dIn / at['rp' + r].elasticStandardIn).toPrecision(5);
    at['rp' + r].straightSegmentRelDiff = +(Math.abs(at['rp' + r].straightSegmentDIn / at['rp' + r].dIn - 1)).toPrecision(4);
  }
  void siteKey;
  return {
    type: ty.type, designLevel: ty.level, occupancy: ty.occupancy, periodSec: +te.toFixed(4),
    capacity: { dyIn: curve.dyIn, ayG: curve.ayG, duIn: curve.duIn, auG: curve.auG },
    degradationK: { short: CSM.degradationK[ty.type][ty.level][0], moderate: CSM.degradationK[ty.type][ty.level][1], long: CSM.degradationK[ty.type][ty.level][2] },
    response: at,
    responseInversions: resp.inversions,
    engineCheck: { maxCapacityResidual: maxCap, maxDemandResidual: maxDemand, maxLoopAreaRelDiff: maxLoopRel, maxLoopAreaAbsDiffPoints: maxLoopAbs, loopPoints: loopPoints, pointsOnDisplacementBranch: onBranch,
      worstLoopPoint: worstLoop, maxLoopAreaRelDiffDenseReference: maxLoopRelDense, denseReferencePoints: densePoints },
    damageStateRates: res.damageStateRates.map(p8),
    damageStateProbs50y: res.damageStateProbs.map(p8),
    ealRatio: p8(res.ealRatio)
  };
}

function computeSite(siteKey, site) {
  const levels = hazardLevels(site);
  const out = {};
  for (const ty of TYPOLOGIES) out[ty.id] = computeTypology(ty, levels, siteKey);
  const at = (gal) => { const i = levels.gridGal.findIndex((x) => x >= gal); return i >= 0 ? levels.annualRates[i] : null; };
  return { typologies: out, hazard: {
    imGridGal: [IM_LO_GAL, IM_HI_GAL, IM_N],
    sas475Gal: p8(interpolateLog(475, levels.annualRates.map((r) => 1 / r), levels.gridGal)),
    sa1475Gal: p8(interpolateLog(475, levels.annualRates.map((r) => 1 / r), levels.sa1G) * G),
    sas2475Gal: p8(interpolateLog(2475, levels.annualRates.map((r) => 1 / r), levels.gridGal)),
    sa12475Gal: p8(interpolateLog(2475, levels.annualRates.map((r) => 1 / r), levels.sa1G) * G),
    rateAt: { 'sas0.5g': p8(at(0.5 * G)), 'sas1g': p8(at(G)), 'sas2g': p8(at(2 * G)), 'sas5g': p8(at(5 * G)), 'sas10g': p8(at(10 * G)), 'sas20g': p8(at(20 * G)), 'sas61g': p8(at(IM_HI_GAL)) }
  } };
}

function evaluate(results) {
  const siteKeys = Object.keys(results);
  const partial = siteKeys.length < Object.keys(SITES).length;
  const all = [];
  for (const k of siteKeys) for (const ty of TYPOLOGIES) all.push({ site: k, ty: ty.id, r: results[k].typologies[ty.id] });
  const loopPoints = all.reduce((s, x) => s + x.r.engineCheck.loopPoints, 0);
  const h1 = {
    maxCapacityResidual: Math.max(...all.map((x) => x.r.engineCheck.maxCapacityResidual)),
    maxDemandResidual: Math.max(...all.map((x) => x.r.engineCheck.maxDemandResidual)),
    maxLoopAreaRelDiff: Math.max(...all.map((x) => x.r.engineCheck.maxLoopAreaRelDiff)),
    maxLoopAreaAbsDiffPoints: Math.max(...all.map((x) => x.r.engineCheck.maxLoopAreaAbsDiffPoints)),
    loopPoints: loopPoints,
    maxLoopAreaRelDiffDenseReference: Math.max(...all.map((x) => x.r.engineCheck.maxLoopAreaRelDiffDenseReference)),
    denseReferencePoints: all.reduce((s, x) => s + x.r.engineCheck.denseReferencePoints, 0),
    worstLoopPoints: all.filter((x) => x.r.engineCheck.worstLoopPoint).sort((a, b) => b.r.engineCheck.maxLoopAreaRelDiff - a.r.engineCheck.maxLoopAreaRelDiff).slice(0, 3)
      .map((x) => Object.assign({ site: x.site, typology: x.ty, relDiff: x.r.engineCheck.maxLoopAreaRelDiff }, x.r.engineCheck.worstLoopPoint))
  };
  h1.pass = h1.maxCapacityResidual <= 1e-12 && isFinite(h1.maxDemandResidual) && h1.maxDemandResidual <= 1e-9 &&
    h1.maxLoopAreaRelDiff <= 1e-6 && h1.maxLoopAreaAbsDiffPoints <= 1e-3 && loopPoints > 0;
  // frozen as measured; the dense-reference fields are a disclosed post-run diagnostic, not a verdict input
  const offenders = [...new Set(all.filter((x) => x.r.engineCheck.maxLoopAreaRelDiff > 1e-6).map((x) => x.ty + '@' + x.site))];
  h1.diagnosis = h1.pass ? null : offenders.length ?
    'Verdict frozen as measured. The relative loop-area criterion fails for ' + offenders.join(', ') + ' (max ' + h1.maxLoopAreaRelDiff.toExponential(3) +
    ' against 1e-6, absolute ' + h1.maxLoopAreaAbsDiffPoints.toExponential(3) + ' points). Every exceedance sits at hazard levels with return periods beyond 1e11 years, ' +
    'where the Masing loop is thousands of inches wide and the 20,000-point reference integral cannot resolve the yield-region features. ' +
    'The same comparison with a 200,000-point reference (the density of tests/loss-csm.test.js, which locks the closed form to 1e-9) ' +
    'reads ' + h1.maxLoopAreaRelDiffDenseReference.toExponential(3) + ' on ' + h1.denseReferencePoints + ' points (maxLoopAreaRelDiffDenseReference); ' +
    'it is a diagnostic added after run #2 and changes no verdict.' : 'Verdict frozen as measured.';

  const h2rows = siteKeys.map((k) => {
    const at = (id) => results[k].typologies[id].response.rp475;
    const ductile = DUCTILE_HIGH_CODE.every((id) => at(id).dIn < at(id).elasticStandardIn);
    const brittle = at(BRITTLE).dIn >= 2 * at(BRITTLE).elasticStandardIn;
    return { site: k, ratios: Object.fromEntries(TYPOLOGIES.map((ty) => [ty.id, at(ty.id).ratioToElastic])), ductileBelowElastic: ductile, brittleAbove2x: brittle, pass: ductile && brittle };
  });
  const h3rows = all.map((x) => ({ site: x.site, typology: x.ty, inversions: x.r.responseInversions }));
  const la = results.losangeles && results.losangeles.typologies;
  const h4 = la ? { site: 'losangeles', urmlPcComplete50y: la[BRITTLE].damageStateProbs50y[3], urmlPcBand: [0.10, 0.90], w1HcComplete50y: la['W1-HC-RES1'].damageStateProbs50y[3], w1HcBand: [1e-5, 0.02] } : null;
  if (h4) h4.pass = h4.urmlPcComplete50y >= 0.10 && h4.urmlPcComplete50y <= 0.90 && h4.w1HcComplete50y >= 1e-5 && h4.w1HcComplete50y <= 0.02;
  return {
    partial: partial,
    H1_engine_fixed_point: Object.assign({ hypothesis: 'on the capacity curve (1e-12), on its own damped demand (1e-9; or on the constant-displacement branch below its top), loop area vs independent dense Masing integration (rel 1e-6 above 0.1 points, abs 1e-3 points)', evaluated: !partial }, h1),
    H2_capacity_shape_sign: { hypothesis: 'at RP475 every site: W1-HC, C1M-HC, S1M-HC peak displacement below the unreduced standardized-spectrum Sd(Te); URML-PC at least 2x above it', rows: h2rows, pass: !partial && h2rows.every((r) => r.pass), evaluated: !partial },
    H3_monotone_response: { hypothesis: 'zero non-increasing peak-displacement steps between consecutive hazard levels', rows: h3rows, totalInversions: h3rows.reduce((s, r) => s + r.inversions, 0), pass: !partial && h3rows.every((r) => r.inversions === 0), evaluated: !partial },
    H4_plausibility_band: h4 ? Object.assign({ hypothesis: 'Los Angeles 50-year Complete-damage probability: URML-PC in [0.10, 0.90], W1-HC in [1e-5, 0.02] (expert band, not a calibration)', evaluated: !partial }, h4) : null
  };
}

function buildReport(results) {
  const screening = fs.existsSync(SCREENING_PATH) ? JSON.parse(fs.readFileSync(SCREENING_PATH, 'utf8')) : null;
  const comparison = {};
  for (const k of Object.keys(results)) {
    comparison[k] = {};
    for (const ty of TYPOLOGIES) {
      const base = screening && screening.results[k] && screening.results[k][ty.id];
      if (!base) continue;
      comparison[k][ty.id] = {
        screeningEalRatio: base.ealRatio, csmEalRatio: results[k].typologies[ty.id].ealRatio,
        ealRatioCsmOverScreening: +(results[k].typologies[ty.id].ealRatio / base.ealRatio).toPrecision(5),
        screeningSd475In: base.sd475In, csmDp475In: results[k].typologies[ty.id].response.rp475.dIn,
        screeningComplete50y: base.damageStateProbs50y[3], csmComplete50y: results[k].typologies[ty.id].damageStateProbs50y[3]
      };
    }
  }
  return {
    schema: 'quake-sim-loss-california-csm-v1',
    generatedAt: new Date().toISOString().slice(0, 10),
    preregistration: 'tools/scorecard-loss-california-csm.js header (frozen 2026-12-06, before the first scoring run)',
    method: {
      demand: 'capacity spectrum (Hazus 6.1 Sections 5.4.1, 5.6.1): capacity curve parabola, standardized demand spectrum anchored at Sa(0.3 s) and Sa(1 s), Newmark-Hall reduction for hysteretic damping (Eqs. 5-7..5-15), Masing loop area, k of Table 5-42 by return-period duration class',
      assumptions: { elasticDampingPct: Loss.DEFAULT_ELASTIC_DAMPING_PCT, tvdSec: Loss.DEFAULT_TVD_SEC, capacityShape: 'parabola', durationBoundariesYears: [Loss.DURATION_SHORT_BELOW_YEARS, Loss.DURATION_MODERATE_BELOW_YEARS] },
      hazardLevels: 'the 0.3-s hazard curve on a ' + IM_LO_GAL + '-' + IM_HI_GAL + ' gal grid (' + IM_N + ' levels); SA1 = 1-s curve at equal annual rate',
      fragility: 'Hazus Eq. 5-3 lognormal in peak spectral displacement, published medians/betas, structural only',
      loss: 'structural repair-cost ratio only (Hazus Table 11-2); no nonstructural/contents/BI',
      integration: 'annual rate of each damage state by Gauss-Legendre between consecutive hazard levels',
      probabilities: 'Poisson, 50-year horizon',
      units: { displacement: 'inches', acceleration: 'g', rates: 'per year', ealRatio: 'fraction of structural replacement value per year' }
    },
    provenance: {
      hazusCsm: { title: CSM.provenance.source.title, url: CSM.provenance.source.url, pdfSha256: CSM.provenance.source.sha256, dataFileSha256: sha256File(CSM_PATH), validation: CSM.provenance.validation },
      hazusFragility: { dataFileSha256: sha256File(HAZUS_PATH) },
      hazard: { model: 'public/geojson/psha-source-model-california.json', sha256: sha256File(MODEL_PATH), schema: MODEL.schema, vs30: 600, gmpeTreeCrustal: MODEL.gmpeTree && MODEL.gmpeTree.crustal },
      screeningBaseline: screening ? { file: 'tools/data/loss-california-report.json', generatedAt: screening.generatedAt } : null
    },
    sites: Object.fromEntries(Object.entries(SITES).map(([k, s]) => [k, { label: s.label, lat: s.lat, lng: s.lng, vs30: s.vs30 }])),
    typologies: TYPOLOGIES,
    results: results,
    versusScreening: comparison,
    verdicts: evaluate(results)
  };
}

function main() {
  const only = process.argv.indexOf('--only');
  const keys = only >= 0 ? [process.argv[only + 1]] : Object.keys(SITES);
  for (const k of keys) if (!SITES[k]) throw new Error('unknown site ' + k);
  const results = {};
  for (const k of keys) {
    const t0 = Date.now();
    results[k] = computeSite(k, SITES[k]);
    console.error(k + ' done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const report = buildReport(results);
  if (process.argv.includes('--write')) {
    if (only >= 0) throw new Error('--write needs the full run (no --only)');
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  }
  console.log(JSON.stringify(report, null, 1));
}

module.exports = { invertRate, interpolateLog, hazardLevels, masingLoopAreaNumeric, elasticStandardSd, computeTypology, computeSite, evaluate, buildReport, SITES, TYPOLOGIES, NAMED_RP };
if (require.main === module) main();
