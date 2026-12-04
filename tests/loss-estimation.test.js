// ================================================================
//  tests/loss-estimation.test.js — v7.2.1 batch C3: PSHA -> structural
//  damage and loss with the FEMA Hazus 6.1 consequence model.
//  Locks: the pinned fragility data file (source identity, row counts, the
//  manual's own Eq. 5-4 re-validated in JS, the one documented erratum),
//  the demand conversion, a double-precision normal CDF, the integrator
//  against an INDEPENDENT closed form (power-law hazard x lognormal
//  fragility), the loss algebra, the frozen California pilot report
//  (verdicts frozen as measured) with a live replay of Los Angeles.
//  Run with:  node --test tests/loss-estimation.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const Loss = require('../public/loss-estimation.js');
const Physics = require('../public/physics.js');
const HAZUS = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json'), 'utf8'));
const REPORT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'loss-california-report.json'), 'utf8'));
const Scorecard = require('../tools/scorecard-loss-california.js');
const rel = (a, b) => Math.abs(a - b) / Math.abs(b);

test('data pin: Hazus 6.1 manual identity, row counts and verbatim spot rows', () => {
  assert.equal(HAZUS.schema, 'quake-sim-hazus-fragility-v1');
  const s = HAZUS.provenance.source;
  assert.equal(s.url, 'https://www.fema.gov/sites/default/files/documents/fema_hazus-earthquake-model-technical-manual-6-1.pdf');
  assert.equal(s.sha256, '59b7e55aac842e0c1b8185ef76f58172496e50f52b615af613c359a10f095754');
  assert.equal(s.bytes, 13742737);
  assert.equal(s.pages, 477);
  assert.equal(HAZUS.provenance.designLevels.join(','), 'SC,VC,HC,MC,LC,PC');
  assert.deepEqual(HAZUS.provenance.validation.rowCounts, { buildingPeriod: 36, SC: 36, VC: 36, HC: 36, MC: 36, LC: 36, PC: 36, repairCostRatio: 28 });
  // values read independently from the manual's plain text layer
  const w1hc = HAZUS.structural.HC.W1;
  assert.deepEqual(w1hc.medianIn, [0.5, 1.51, 5.04, 12.6]);
  assert.deepEqual(w1hc.beta, [0.8, 0.81, 0.85, 0.97]);
  assert.deepEqual(w1hc.driftRatio, [0.004, 0.012, 0.04, 0.1]);
  assert.deepEqual(HAZUS.structuralRepairCostRatioPct.RES1, [0.5, 2.3, 11.7, 23.4]);
  assert.deepEqual(HAZUS.structuralRepairCostRatioPct.COM4, [0.4, 1.9, 9.6, 19.2]);
  assert.deepEqual(HAZUS.structural.SC.W1.medianIn, [0.625, 1.8875, 6.3, 15.75]);
  assert.deepEqual(HAZUS.structural.PC.URML.medianIn, [0.32, 0.65, 1.62, 3.78]);
  for (const [t, te] of [['W1', 0.35], ['W2', 0.4], ['C1M', 0.75], ['S1M', 1.08], ['S1H', 2.21], ['URML', 0.35], ['MH', 0.35]]) {
    assert.equal(HAZUS.buildingPeriod[t].periodSec, te, 'Te ' + t);
  }
});

test('data pin: the manual\'s Eq. 5-4 (median = drift x modal height) re-validated in JS; the one erratum is kept verbatim', () => {
  let checked = 0, errata = 0;
  for (const lv of HAZUS.provenance.designLevels) {
    for (const [type, row] of Object.entries(HAZUS.structural[lv])) {
      assert.ok(row.medianIn[0] < row.medianIn[1] < row.medianIn[2] < row.medianIn[3], lv + '/' + type + ' medians increase');
      assert.ok(row.beta.every((b) => b > 0.3 && b < 1.3), lv + '/' + type + ' betas');
      if (!row.driftRatio || row.modalHeightIn == null) continue;
      for (let k = 0; k < 4; k++) {
        const dev = Math.abs(row.medianIn[k] - row.driftRatio[k] * row.modalHeightIn);
        const tol = 0.5e-4 * row.modalHeightIn + 0.03;
        if (row.errata && dev > tol) { errata++; continue; }
        assert.ok(dev <= tol, lv + '/' + type + ' DS' + k + ': ' + row.medianIn[k] + ' vs ' + (row.driftRatio[k] * row.modalHeightIn));
        checked++;
      }
    }
  }
  assert.equal(checked, 511, 'medians within rounding (512 minus the erratum)');
  assert.equal(errata, 1);
  // Hazus Table 5-19 prints drift 0.00700 for MH/Complete but median 8.40 in = 0.0700 x 120 in
  assert.equal(HAZUS.structural.HC.MH.driftRatio[3], 0.007);
  assert.equal(HAZUS.structural.HC.MH.medianIn[3], 8.4);
  assert.equal(HAZUS.provenance.validation.errata.length, 1);
  assert.equal(HAZUS.provenance.validation.errata[0].type, 'MH');
});

test('demand conversion: 1 g at 1 s is 9.7797 in of spectral displacement; inverse is exact', () => {
  const expect = 9.80665 / (4 * Math.PI * Math.PI) / 0.0254;
  assert.ok(rel(Loss.sdInches(980.665, 1), expect) < 1e-14);
  assert.ok(rel(Loss.sdInches(980.665, 0.35), expect * 0.1225) < 1e-14, 'Sd scales with Te^2');
  for (const [sa, te] of [[1000, 0.35], [500, 1.08], [3, 2.21], [245000, 0.35]]) {
    assert.ok(rel(Loss.saGalForSd(Loss.sdInches(sa, te), te), sa) < 1e-12);
  }
  // LA RP475 Sa(0.35) ~ 1258 gal -> Sd 1.54 in, between W1-HC Moderate (1.51) and Extensive (5.04)
  const sd = Loss.sdInches(1257.6539, 0.35);
  assert.ok(sd > 1.5 && sd < 1.6, 'sd ' + sd);
});

test('normal CDF is double precision in the tails (the PSHA engine\'s A&S approximant is not)', () => {
  const ref = { '-8': 6.22096057427178e-16, '-6': 9.86587645037698e-10, '-5': 2.86651571923535e-7, '-4': 3.16712418331199e-5,
    '-3.5': 2.32629079005751e-4, '-3': 0.00134989803163009, '-2': 0.0227501319481792, '-1.96': 0.0249978951482204,
    '-1': 0.158655253931457, '0': 0.5, '1': 0.841344746068543, '2': 0.977249868051821, '3': 0.99865010196837, '4': 0.999968328758167 };
  for (const k of Object.keys(ref)) assert.ok(rel(Loss.normCdf(+k), ref[k]) < 1e-9, 'Phi(' + k + ')');
  assert.equal(Loss.normCdf(0), 0.5);
  for (const x of [-3, -2, -1, 1, 2, 3]) assert.ok(Math.abs(Loss.normCdf(x) + Loss.normCdf(-x) - 1) < 1e-15, 'symmetry');
  // documented reason for not reusing the engine's approximant: its tail bias
  assert.ok(Math.abs(Physics.normCdf(-5) - ref['-5']) / ref['-5'] > 1e-3, 'A&S 7.1.26 carries a large RELATIVE tail error');
});

test('fragility: lognormal in Sd, 0.5 at the median, monotone', () => {
  assert.equal(Loss.fragility(2, 2, 0.8), 0.5);
  assert.equal(Loss.fragility(0, 2, 0.8), 0);
  assert.equal(Loss.fragility(-1, 2, 0.8), 0);
  let prev = -1;
  for (const sd of [0.01, 0.1, 0.5, 1, 2, 4, 8, 16, 64, 300]) {
    const p = Loss.fragility(sd, 2, 0.8);
    assert.ok(p > prev, 'monotone at ' + sd);
    prev = p;
  }
  // +1 lognormal standard deviation level = median * e^beta -> Phi(1)
  assert.ok(Math.abs(Loss.fragility(2 * Math.exp(0.8), 2, 0.8) - Loss.normCdf(1)) < 1e-15);
});

test('integrator matches an independent closed form (power-law hazard x lognormal fragility) to 1e-6', () => {
  // integral of Phi((ln im - mu)/beta) over -d(lambda), lambda = lambda0 (im/im0)^(-m):
  // lambda0 * [ Phi(z0) + exp(-m (mu - x0) + m^2 beta^2 / 2) * (1 - Phi(z0 + m beta)) ]
  function closed(lambda0, im0, m, median, beta) {
    const x0 = Math.log(im0), mu = Math.log(median), z0 = (x0 - mu) / beta;
    const Phi = (x) => { // reference normal CDF by Simpson on the density (independent of the engine)
      if (x < 0) return 1 - Phi(-x);
      if (x > 8) return 1;
      const n = 4000, h = x / n, f = (t) => Math.exp(-t * t / 2) / Math.sqrt(2 * Math.PI);
      let s = f(0) + f(x);
      for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(i * h);
      return 0.5 + s * h / 3;
    };
    return lambda0 * (Phi(z0) + Math.exp(-m * (mu - x0) + m * m * beta * beta / 2) * (1 - Phi(z0 + m * beta)));
  }
  const cases = [
    { median: 12.6, beta: 0.97, m: 2.2, lambda0: 20 },
    { median: 0.32, beta: 1.15, m: 1.8, lambda0: 20 },
    { median: 3.0, beta: 0.67, m: 2.6, lambda0: 5 },
    { median: 1.0, beta: 0.5, m: 3.5, lambda0: 2 }
  ];
  const grid = Loss.defaultGrid();
  for (const c of cases) {
    const rates = grid.map((im) => c.lambda0 * Math.pow(im / Loss.GRID_LO_IN, -c.m));
    const got = Loss.damageRates(grid, rates, [c.median, c.median, c.median, c.median], [c.beta, c.beta, c.beta, c.beta]);
    const exact = closed(c.lambda0, Loss.GRID_LO_IN, c.m, c.median, c.beta);
    assert.ok(rel(got.rates[0], exact) < 1e-6, 'case ' + JSON.stringify(c) + ': ' + got.rates[0] + ' vs ' + exact);
    assert.ok(got.rates.every((r) => Math.abs(r - got.rates[0]) < 1e-15 * Math.max(1, got.rates[0])), 'four identical states agree');
    // the scorecard's own closed form agrees with this re-derivation
    assert.ok(rel(Scorecard.closedForm(c.lambda0, Loss.GRID_LO_IN, c.m, c.median, c.beta), exact) < 1e-6);
    // refinement: doubling the grid moves nothing beyond 1e-6
    const grid2 = Loss.logGrid(Loss.GRID_LO_IN, Loss.GRID_HI_IN, 2 * Loss.GRID_N - 1);
    const rates2 = grid2.map((im) => c.lambda0 * Math.pow(im / Loss.GRID_LO_IN, -c.m));
    const got2 = Loss.damageRates(grid2, rates2, [c.median, c.median, c.median, c.median], [c.beta, c.beta, c.beta, c.beta]);
    assert.ok(rel(got2.rates[0], got.rates[0]) < 1e-6, 'grid refinement');
  }
});

test('integrator limits: zero hazard -> zero; nested states ordered; beyond-top events keep the top probability', () => {
  const grid = Loss.defaultGrid();
  const zero = Loss.damageRates(grid, grid.map(() => 0), [1, 2, 3, 4], [0.8, 0.8, 0.8, 0.8]);
  assert.deepEqual(zero.rates, [0, 0, 0, 0]);
  const flat = grid.map((im) => 0.4 * Math.pow(im / Loss.GRID_LO_IN, -1.6));
  const r = Loss.damageRates(grid, flat, [0.5, 1.51, 5.04, 12.6], [0.8, 0.81, 0.85, 0.97]).rates;
  assert.ok(r[0] > r[1] && r[1] > r[2] && r[2] > r[3], 'slight > moderate > extensive > complete');
  assert.ok(r[0] <= flat[0], 'no damage state can be exceeded more often than the bottom of the grid');
  // a two-level grid: one coarse interval + the beyond-top tail 0.02 * P(2)
  const two = Loss.damageRates([1, 2], [0.1, 0.02], [1, 10, 100, 1000], [0.8, 0.8, 0.8, 0.8]);
  const p2 = Loss.normCdf(Math.log(2) / 0.8);
  const m = Math.log(0.1 / 0.02) / Math.log(2);
  const N = 2000, h = Math.log(2) / N;
  const f = (x) => 0.1 * m * Math.exp(-m * x) * Loss.normCdf(x / 0.8); // x = ln Sd
  let s = f(0) + f(Math.log(2));
  for (let i = 1; i < N; i++) s += (i % 2 ? 4 : 2) * f(i * h);
  const ref = s * h / 3 + 0.02 * p2;
  assert.ok(two.rates[0] > 0.065 && two.rates[0] < 0.067, 'two-level grid: ' + two.rates[0]);
  assert.ok(Math.abs(two.rates[0] - ref) / ref < 1e-3, 'single coarse interval: 3-point rule within 0.1% of Simpson (ref ' + ref + ')');
  // a median far beyond the grid contributes nothing measurable
  const far = Loss.damageRates([1, 2], [0.1, 0.02], [1e6, 1e7, 1e8, 1e9], [0.8, 0.8, 0.8, 0.8]);
  assert.ok(far.rates.every((x) => x >= 0 && x < 1e-30), 'negligible when the median is far beyond the grid');
  // beyond the grid top every event keeps the top level's probability: with P
  // constant at 0.5 the answer is 0.5 x (bottom rate) only because of the tail term
  const flatP = Loss.damageRates([1, 2], [0.1, 0.02], [1, 1, 1, 1], [1e6, 1e6, 1e6, 1e6]);
  assert.ok(Math.abs(flatP.rates[0] - 0.05) < 1e-6, 'tail: ' + flatP.rates[0]);
  // a zero-rate top interval falls back to the linear-in-rate trapezoid
  const lin = Loss.damageRates([1, 2], [0.1, 0], [1, 1, 1, 1], [0.8, 0.8, 0.8, 0.8]);
  assert.ok(Math.abs(lin.rates[0] - 0.05 * (0.5 + p2)) < 1e-15, 'trapezoid fallback: ' + lin.rates[0]);
  assert.throws(() => Loss.damageRates([1], [1], [1, 1, 1, 1], [1, 1, 1, 1]));
  assert.throws(() => Loss.damageRates([1, 2], [0.1], [1, 1, 1, 1], [1, 1, 1, 1]));
});

test('loss algebra: EAL = sum of repair-ratio increments x damage-state rates; EP curve; Poisson probabilities', () => {
  const aal = Loss.annualLoss([0.01, 0.004, 0.001, 0.0002], [0.5, 2.3, 11.7, 23.4]);
  assert.ok(Math.abs(aal.ealRatio - (0.005 * 0.01 + 0.018 * 0.004 + 0.094 * 0.001 + 0.117 * 0.0002)) < 1e-18);
  // step curve: loss level r_k is reached at least whenever DS >= k
  const near = (a, b) => Math.abs(a - b) < 1e-15;
  assert.ok(aal.ep.every((p, i) => near(p.lossRatio, [0, 0.005, 0.023, 0.117, 0.234][i])), JSON.stringify(aal.ep));
  assert.ok(aal.ep.every((p, i) => near(p.rate, [0.01, 0.01, 0.004, 0.001, 0.0002][i])), JSON.stringify(aal.ep));
  assert.ok(Math.abs(Loss.damageProbability(0.02, 50) - (1 - Math.exp(-1))) < 1e-15);
  assert.equal(Loss.damageProbability(0, 50), 0);
  // W1-HC vs W1-PC at the same hazard: pre-code wood is more fragile in every state
  const grid = Loss.defaultGrid();
  const flat = grid.map((im) => 0.4 * Math.pow(im / Loss.GRID_LO_IN, -1.6));
  const hc = Loss.damageRates(grid, flat, HAZUS.structural.HC.W1.medianIn, HAZUS.structural.HC.W1.beta).rates;
  const pc = Loss.damageRates(grid, flat, HAZUS.structural.PC.W1.medianIn, HAZUS.structural.PC.W1.beta).rates;
  for (let k = 0; k < 4; k++) assert.ok(pc[k] > hc[k], 'pre-code > high-code state ' + k);
});

test('frozen report: verdicts stay as measured (H2 falsified on URML-PC, Spearman 0.9)', () => {
  assert.equal(REPORT.schema, 'quake-sim-loss-california-v1');
  assert.equal(REPORT.verdicts.partial, false);
  assert.equal(REPORT.verdicts.H1_engine_closed_form.pass, true);
  assert.ok(REPORT.verdicts.H1_engine_closed_form.cases.every((c) => c.relDiff <= 1e-6));
  const h2 = REPORT.verdicts.H2_regional_consistency;
  assert.equal(h2.pass, false);
  assert.deepEqual(h2.rows.map((r) => r.spearman), [1, 1, 0.9, 1, 1]);
  assert.equal(h2.rows[2].typology, 'URML-PC-RES1');
  assert.equal(REPORT.verdicts.H3_vulnerability_order.pass, true);
  for (const row of REPORT.verdicts.H3_vulnerability_order.rows) assert.ok(row.ratio >= 3 && row.ratio <= 3000);
  assert.equal(REPORT.verdicts.H4_plausibility_band.pass, true);
  const la = REPORT.results.losangeles;
  assert.equal(+la['W1-HC-RES1'].ealRatio.toPrecision(4), 3.991e-4);
  // the falsification itself: Los Angeles AAL above San Francisco for the fragile
  // typology although San Francisco's RP475 Sd is the higher one
  assert.ok(REPORT.results.sanfrancisco['URML-PC-RES1'].sd475In > la['URML-PC-RES1'].sd475In);
  assert.ok(la['URML-PC-RES1'].ealRatio > REPORT.results.sanfrancisco['URML-PC-RES1'].ealRatio);
  // headline numbers (toPrecision(8) storage)
  assert.equal(+la['URML-PC-RES1'].damageStateProbs50y[3].toPrecision(3), 0.171);
  assert.equal(+la['W1-HC-RES1'].damageStateProbs50y[3].toPrecision(3), 0.00732);
  assert.equal(REPORT.provenance.hazus.pdfSha256, HAZUS.provenance.source.sha256);
  assert.deepEqual(REPORT.sites.losangeles, { label: 'Los Angeles', lat: 34.0522, lng: -118.2437, vs30: 600 });
});

test('void run disclosed in the preregistration header (cache keyed by period only)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california.js'), 'utf8');
  assert.ok(/Run #1 \(2026-12-05 15:02\) is VOID/.test(src));
  assert.ok(/const key = siteKey \+ '\|' \+ periodSec;/.test(src), 'cache key carries the site');
  assert.ok(/Preregistration frozen 2026-12-05, BEFORE the first scoring run/.test(src));
  assert.ok(/equal-displacement approximation/.test(REPORT.method.demand), 'screening-level demand is disclosed in the report');
});

test('live replay: Los Angeles typologies at Te = 0.35 s recompute to the frozen values', () => {
  const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json'), 'utf8'));
  const site = Scorecard.SITES.losangeles;
  const hz = Scorecard.hazardForSite(site, 0.35);
  for (const ty of Scorecard.TYPOLOGIES.filter((t) => t.type === 'W1' || t.type === 'URML')) {
    const frozen = REPORT.results.losangeles[ty.id];
    const res = Loss.analyzeTypology(() => hz.rates, HAZUS.structural[ty.level][ty.type], 0.35, HAZUS.structuralRepairCostRatioPct[ty.occupancy]);
    for (let k = 0; k < 4; k++) {
      assert.equal(+res.damageStateRates[k].toPrecision(6), +frozen.damageStateRates[k].toPrecision(6), ty.id + ' rate ' + k);
      assert.equal(+res.damageStateProbs[k].toPrecision(6), +frozen.damageStateProbs50y[k].toPrecision(6), ty.id + ' prob ' + k);
    }
    assert.equal(+res.ealRatio.toPrecision(6), +frozen.ealRatio.toPrecision(6), ty.id + ' EAL');
  }
  const sd475 = hz.invertSd(475);
  assert.equal(+sd475.toPrecision(6), +REPORT.results.losangeles['W1-HC-RES1'].sd475In.toPrecision(6));
});

test('rank helper and partial-report guard', () => {
  assert.equal(Scorecard.spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(Scorecard.spearman([1, 2, 3], [30, 20, 10]), -1);
  assert.equal(Scorecard.spearman([3, 1, 2], [30, 10, 20]), 1);
  assert.equal(Scorecard.engineAcceptance().pass, true);
});
