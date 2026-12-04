#!/usr/bin/env node
'use strict';
// tools/scorecard-loss-california.js — v7.2.1 C3 loss pilot: OUR California
// region-pack PSHA (UCERF3 v3 pack, four-model NGA-West2 crustal tree) fed
// through the FEMA Hazus 6.1 structural consequence model.
//
// Preregistration frozen 2026-12-05, BEFORE the first scoring run.
// Consequence side: public/geojson/hazus-fragility.json (Hazus 6.1 Earthquake
// Model Technical Manual, FEMA, public domain; PDF sha256 59b7e55a…; tables
// parsed verbatim by tools/extract-hazus-fragility.py). Hazard side: the
// shipped california pack evaluated at five California city sites, Vs30 600,
// on the Sd grid of public/loss-estimation.js (0.001–300 in, 140 levels).
//
// ── Scope / honesty frame ────────────────────────────────────────────────
//   Measurement ONLY. NO calibration, NO pack change, NO fragility change.
//   This is a SCREENING-LEVEL structural loss estimate, not Hazus software:
//     * Demand = elastic 5 %-damped spectral displacement at the Hazus
//       building period Te (equal-displacement approximation). Hazus's own
//       demand is the ATC-40 capacity-spectrum performance point with
//       hysteretic damping reduction — NOT reproduced. Unconservative for
//       short stiff buildings (Te <~ 0.5 s: W1, URML), fair for flexible ones.
//     * STRUCTURAL repair cost only (Hazus Table 11-2 ratios by occupancy):
//       no nonstructural, contents, inventory or business-interruption loss.
//     * One building each: no exposure inventory is claimed. "California
//       pilot" means California HAZARD x Hazus typologies, not a California
//       loss total.
//     * Published betas are used as published (they embed demand/capacity
//       variability for a large-magnitude WUS soil-site spectrum shape).
//
// ── Hypotheses (frozen before the first run; verdicts recorded as measured) ──
//   H1 ENGINE (engineering acceptance, developed jointly with the engine —
//      not a scientific verdict): power-law hazard x lognormal fragility has
//      a closed form; damageRates must agree within 1e-6 relative on four
//      cases spanning the pilot's medians/betas, at the working grid.
//   H2 REGIONAL CONSISTENCY: for each typology, the structural AAL ratio
//      ranks the five sites in the same order as the site's Sa(Te) at RP475
//      (Spearman rank correlation = 1.0 over 5 sites).
//   H3 VULNERABILITY ORDER: at every site the Complete-damage annual rate of
//      pre-code unreinforced masonry (URML/PC) exceeds that of high-code
//      light wood frame (W1/HC) by a factor in [3, 3000].
//   H4 PLAUSIBILITY (expert band, NOT a calibrated reference): the W1/HC
//      structural AAL ratio (RES1 repair ratios) at Los Angeles lies in
//      [1e-4, 1e-2] per year of structural replacement value.
//
// ── Amendment (2026-12-05, disclosed before the first VALID run) ──────────
//   Run #1 (2026-12-05 15:02) is VOID: a scorecard bug cached the hazard
//   curves by building period only, so after Los Angeles the other four
//   cities reused its curves (0.0 s each, every value identical). Its H2/H3
//   "passes" were artifacts of identical inputs. No hypothesis, band or
//   typology was changed after seeing it; the cache key now carries the site
//   and the run below is the first valid measurement.
//
// Usage: node tools/scorecard-loss-california.js [--write] [--only <siteKey>]
//   --only recomputes a single site (test replay); partial reports are not
//   verdict-bearing. stdout always prints the full report JSON.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Physics = require('../public/physics.js');
const Loss = require('../public/loss-estimation.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'loss-california-report.json');
const HAZUS_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json');
const MODEL_PATH = path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json');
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
const RP_PROXY = 475;

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const p8 = (v) => +v.toPrecision(8);

/** Closed form for lambda(im) = lambda0 (im/im0)^(-m) and a lognormal fragility. */
function closedForm(lambda0, im0, m, median, beta) {
  const x0 = Math.log(im0), mu = Math.log(median);
  const z0 = (x0 - mu) / beta;
  return lambda0 * (Loss.normCdf(z0) + Math.exp(-m * (mu - x0) + m * m * beta * beta / 2) * (1 - Loss.normCdf(z0 + m * beta)));
}

function engineAcceptance() {
  const cases = [
    { name: 'W1-HC complete', median: 12.6, beta: 0.97, m: 2.2, lambda0: 20 },
    { name: 'URML-PC slight', median: 0.32, beta: 1.15, m: 1.8, lambda0: 20 },
    { name: 'C1M-HC moderate', median: 3.0, beta: 0.67, m: 2.6, lambda0: 5 },
    { name: 'steep hazard', median: 1.0, beta: 0.5, m: 3.5, lambda0: 2 }
  ];
  const rows = cases.map((c) => {
    const exact = closedForm(c.lambda0, Loss.GRID_LO_IN, c.m, c.median, c.beta);
    const grid = Loss.defaultGrid();
    const rates = grid.map((im) => c.lambda0 * Math.pow(im / Loss.GRID_LO_IN, -c.m));
    const got = Loss.damageRates(grid, rates, [c.median, 10 * c.median, 100 * c.median, 1000 * c.median], [c.beta, c.beta, c.beta, c.beta]);
    const rel = Math.abs(got.rates[0] - exact) / exact;
    return { case: c.name, medianIn: c.median, beta: c.beta, hazardExponent: c.m, closedForm: p8(exact), numerical: p8(got.rates[0]), relDiff: +rel.toPrecision(4), pass: rel <= 1e-6 };
  });
  return { hypotheses: 'relDiff <= 1e-6 on every case at the 140-level working grid', cases: rows, pass: rows.every((r) => r.pass) };
}

/** Hazard curve on the Sd grid, inverted at an RP by log-log interpolation of the grid. */
function hazardForSite(site, periodSec) {
  const sd = Loss.defaultGrid();
  const sa = sd.map((s) => Loss.saGalForSd(s, periodSec));
  const hz = Physics.hazardCurve(MODEL, site, 'sa:' + periodSec.toFixed(2), { years: 50, imLevels: sa });
  const rates = hz.meanRate.slice();
  function invert(rp) {
    const target = 1 / rp;
    if (rates[0] < target) return null;
    for (let i = 1; i < sd.length; i++) {
      if (rates[i] <= target) {
        if (rates[i - 1] <= 0) return sd[i - 1];
        const f = (Math.log(rates[i - 1]) - Math.log(target)) / (Math.log(rates[i - 1]) - Math.log(rates[i]));
        return sd[i - 1] * Math.pow(sd[i] / sd[i - 1], f);
      }
    }
    return null; // beyond the grid
  }
  return { sd, sa, rates, invertSd: invert, diagnostics: hz.diagnostics || null };
}

function computeSite(siteKey, site, hazards) {
  const out = {};
  for (const ty of TYPOLOGIES) {
    const periodSec = HAZUS.buildingPeriod[ty.type].periodSec;
    // cache key MUST carry the site: the first run keyed it by period only and
    // credited Los Angeles's hazard curves to the other four cities (void run —
    // see the amendment in the header)
    const key = siteKey + '|' + periodSec;
    let hz = hazards.get(key);
    if (!hz) { hz = hazardForSite(site, periodSec); hazards.set(key, hz); }
    const row = HAZUS.structural[ty.level][ty.type];
    const repair = HAZUS.structuralRepairCostRatioPct[ty.occupancy];
    const res = Loss.analyzeTypology(() => hz.rates, row, periodSec, repair, { years: 50 });
    const sd475 = hz.invertSd(RP_PROXY);
    out[ty.id] = {
      type: ty.type, designLevel: ty.level, occupancy: ty.occupancy, periodSec: periodSec,
      medianIn: row.medianIn, beta: row.beta, repairRatioPct: repair,
      sd475In: sd475 == null ? null : p8(sd475),
      sa475Gal: sd475 == null ? null : p8(Loss.saGalForSd(sd475, periodSec)),
      damageStateRates: res.damageStateRates.map(p8),
      damageStateProbs50y: res.damageStateProbs.map(p8),
      ealRatio: p8(res.ealRatio)
    };
  }
  return out;
}

function spearman(a, b) {
  const rank = (arr) => arr.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]).map((p, r) => [p[1], r + 1]).sort((x, y) => x[0] - y[0]).map((p) => p[1]);
  const ra = rank(a), rb = rank(b), n = a.length;
  let d2 = 0;
  for (let i = 0; i < n; i++) d2 += (ra[i] - rb[i]) * (ra[i] - rb[i]);
  return 1 - 6 * d2 / (n * (n * n - 1));
}

function evaluate(results) {
  const siteKeys = Object.keys(results);
  const partial = siteKeys.length < Object.keys(SITES).length;
  const h1 = engineAcceptance();
  const h2 = TYPOLOGIES.map((ty) => {
    const eal = siteKeys.map((k) => results[k][ty.id].ealRatio);
    const proxy = siteKeys.map((k) => results[k][ty.id].sd475In);
    const evaluable = proxy.every((v) => v != null);
    const rho = evaluable && siteKeys.length >= 3 ? spearman(eal, proxy) : null;
    return { typology: ty.id, ealRatio: eal.map((v) => p8(v)), sd475In: proxy, spearman: rho == null ? null : +rho.toFixed(6), pass: rho === 1 };
  });
  const h3 = siteKeys.map((k) => {
    const a = results[k]['URML-PC-RES1'].damageStateRates[3], b = results[k]['W1-HC-RES1'].damageStateRates[3];
    const ratio = a / b;
    return { site: k, urmlPcCompleteRate: a, w1HcCompleteRate: b, ratio: p8(ratio), pass: ratio >= 3 && ratio <= 3000 };
  });
  const h4row = results.losangeles && results.losangeles['W1-HC-RES1'];
  const h4 = h4row ? { site: 'losangeles', typology: 'W1-HC-RES1', ealRatio: h4row.ealRatio, band: [1e-4, 1e-2], pass: h4row.ealRatio >= 1e-4 && h4row.ealRatio <= 1e-2 } : null;
  return {
    partial: partial,
    H1_engine_closed_form: h1,
    H2_regional_consistency: { hypothesis: 'Spearman(AAL, Sa(Te) RP475) = 1 per typology', rows: h2, pass: !partial && h2.every((r) => r.pass), evaluated: !partial },
    H3_vulnerability_order: { hypothesis: 'URML-PC complete rate / W1-HC complete rate in [3, 3000] at every site', rows: h3, pass: !partial && h3.every((r) => r.pass), evaluated: !partial },
    H4_plausibility_band: h4 ? Object.assign({ hypothesis: 'W1-HC RES1 structural AAL ratio at Los Angeles in [1e-4, 1e-2] per year (expert band, not a calibration)', evaluated: !partial }, h4) : null
  };
}

function buildReport(results) {
  return {
    schema: 'quake-sim-loss-california-v1',
    generatedAt: new Date().toISOString().slice(0, 10),
    preregistration: 'tools/scorecard-loss-california.js header (frozen 2026-12-05, before the first scoring run)',
    method: {
      demand: 'elastic 5%-damped spectral displacement Sd(Te) = Sa(Te) Te^2/(4 pi^2) — equal-displacement approximation (screening level; NOT the Hazus ATC-40 capacity-spectrum performance point)',
      fragility: 'Hazus Eq. 5-3 lognormal in Sd, published medians/betas, structural only',
      loss: 'structural repair-cost ratio only (Hazus Table 11-2); no nonstructural/contents/BI',
      integration: 'annual rate of each damage state by Gauss-Legendre over a log Sd grid (' + Loss.GRID_LO_IN + '-' + Loss.GRID_HI_IN + ' in, ' + Loss.GRID_N + ' levels)',
      probabilities: 'Poisson, 50-year horizon',
      units: { sd: 'inches', sa: 'gal', rates: 'per year', ealRatio: 'fraction of structural replacement value per year' }
    },
    provenance: {
      hazus: { title: HAZUS.provenance.source.title, url: HAZUS.provenance.source.url, pdfSha256: HAZUS.provenance.source.sha256, dataFileSha256: sha256File(HAZUS_PATH), validation: HAZUS.provenance.validation },
      hazard: { model: 'public/geojson/psha-source-model-california.json', sha256: sha256File(MODEL_PATH), schema: MODEL.schema, vs30: 600, gmpeTreeCrustal: MODEL.gmpeTree && MODEL.gmpeTree.crustal },
      engine: { file: 'public/loss-estimation.js', sdInPerGalS2: Loss.SD_IN_PER_GAL_S2, grid: [Loss.GRID_LO_IN, Loss.GRID_HI_IN, Loss.GRID_N] }
    },
    sites: Object.fromEntries(Object.entries(SITES).map(([k, s]) => [k, { label: s.label, lat: s.lat, lng: s.lng, vs30: s.vs30 }])),
    typologies: TYPOLOGIES,
    results: results,
    verdicts: evaluate(results)
  };
}

function main() {
  const only = process.argv.indexOf('--only');
  const keys = only >= 0 ? [process.argv[only + 1]] : Object.keys(SITES);
  for (const k of keys) if (!SITES[k]) throw new Error('unknown site ' + k);
  const hazards = new Map();
  const results = {};
  for (const k of keys) {
    const t0 = Date.now();
    results[k] = computeSite(k, SITES[k], hazards);
    console.error(k + ' done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const report = buildReport(results);
  if (process.argv.includes('--write')) {
    if (only >= 0) throw new Error('--write needs the full run (no --only)');
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  }
  console.log(JSON.stringify(report, null, 1));
}

module.exports = { closedForm, engineAcceptance, spearman, computeSite, buildReport, SITES, TYPOLOGIES, hazardForSite };
if (require.main === module) main();
