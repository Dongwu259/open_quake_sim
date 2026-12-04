// ================================================================
//  Earthquake Simulator Pro v7.2.1 — loss estimation core (PSHA -> risk)
//
//  Turns a site hazard curve into annual rates of structural damage states
//  and a structural repair-cost loss ratio for one building typology, using
//  the FEMA Hazus 6.1 consequence model (public domain; the structural
//  fragility tables are pinned verbatim in geojson/hazus-fragility.json by
//  tools/extract-hazus-fragility.py — median spectral displacement in inches
//  and lognormal beta per damage state, per building type and design level).
//
//  METHOD (screening level — the simplifications are part of the contract):
//   Demand  Sd(Te) = Sa(Te) * Te^2 / (4 pi^2)        (pseudo-spectral
//           displacement of the 5 %-damped elastic spectrum at the building
//           period Te; inches). This is the equal-displacement
//           approximation of Hazus's capacity-spectrum performance point:
//           faithful for flexible buildings (Te >~ 1 s), UNCONSERVATIVE for
//           short stiff ones (Te <~ 0.5 s) whose inelastic displacement
//           exceeds the elastic one. Hazus itself reduces the demand spectrum
//           for hysteretic damping (ATC-40 capacity spectrum method) — that
//           step is NOT reproduced here.
//   Fragility  P(DS >= ds | Sd) = Phi( ln(Sd / median_ds) / beta_ds )
//           (Hazus Eq. 5-3). The published betas already carry demand and
//           capacity variability for a large-magnitude WUS soil-site
//           spectrum shape; they are used as published.
//   Integration  lambda_DS = integral of P(DS|Sd) over -d(lambda(Sd)):
//           on a log-spaced Sd grid, the hazard rate is taken log-linear
  //           between grid points and P is integrated with 3-point
  //           Gauss-Legendre inside each interval (no extra hazard
  //           evaluations; the grid is the working resolution — an interval
  //           whose top rate is 0 falls back to a trapezoid). Beyond the top
  //           of the grid every event is credited with the top level's
  //           exceedance probability.
//   Loss  EAL = sum_k (r_k - r_(k-1)) * lambda_k, with r_k the Hazus
//           structural repair-cost ratio of damage state k (Table 11-2, by
//           occupancy class) — STRUCTURAL damage only: nonstructural,
//           contents, inventory and business-interruption losses are out of
//           scope, so this is a lower bound on building loss.
//
//  Pure functions, no dependencies; UMD (browser global LossEstimation /
//  node require). The hazard side is supplied by the caller as annual rates
//  on the Sd grid — in this code base Physics.hazardCurve(model, site,
//  'sa:<Te>', {imLevels: <gal>}) supplies them (see saGalForSd).
// ================================================================
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LossEstimation = factory();
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  // inches of pseudo-spectral displacement per gal at Te = 1 s:
  // 1 gal = 0.01 m/s^2; Sd = a T^2 / (4 pi^2) metres; 1 in = 0.0254 m
  var SD_IN_PER_GAL_S2 = 0.01 / (4 * Math.PI * Math.PI) / 0.0254;
  var DAMAGE_STATES = ['slight', 'moderate', 'extensive', 'complete'];
  var GRID_LO_IN = 0.001;  // P(Slight) of the most fragile published median (0.32 in) is ~2e-7 here
  var GRID_HI_IN = 300;    // >= exp(3.09 beta) x the Complete median of the pilot typologies
  var GRID_N = 140;

  /** Complementary error function, double precision:
   *  Maclaurin series for y <= 3, continued fraction (backward recurrence,
   *  120 levels) for the tail. The PSHA engine's Abramowitz-Stegun 7.1.26
   *  approximant carries an ABSOLUTE error of 1.5e-7, which is a large
   *  RELATIVE error inside the lower tail where fragility integrals live —
   *  measured 2.9e-5 relative bias on a closed-form anchor — hence this. */
  function erfc(y) {
    var sign = 1;
    if (y < 0) { sign = -1; y = -y; }
    var r;
    if (y <= 3) {
      // erf(y) = 2/sqrt(pi) sum (-1)^n y^(2n+1) / (n! (2n+1))
      var term = y, sum = y;
      for (var n = 1; n < 200; n++) {
        term *= -y * y / n;
        var add = term / (2 * n + 1);
        sum += add;
        if (Math.abs(add) < 1e-19) break;
      }
      r = 1 - 2 / Math.sqrt(Math.PI) * sum;
    } else {
      // erfc(y) = exp(-y^2) / (y sqrt(pi)) * 1/(1 + a1/(1 + a2/(1 + ...))), a_n = n/(2 y^2)
      var f = 0, a = 1 / (2 * y * y);
      for (var k = 120; k >= 1; k--) f = k * a / (1 + f);
      r = Math.exp(-y * y) / (y * Math.sqrt(Math.PI)) / (1 + f);
    }
    return sign === 1 ? r : 2 - r;
  }

  /** Standard normal CDF, double precision. */
  function normCdf(x) {
    return 0.5 * erfc(-x / Math.SQRT2);
  }

  /** Spectral displacement (inches) from spectral acceleration (gal) at period Te. */
  function sdInches(saGal, periodSec) {
    return saGal * periodSec * periodSec * SD_IN_PER_GAL_S2;
  }
  /** Spectral acceleration (gal) that produces spectral displacement sdIn at Te. */
  function saGalForSd(sdIn, periodSec) {
    return sdIn / (periodSec * periodSec * SD_IN_PER_GAL_S2);
  }

  /** Log-spaced ascending grid. */
  function logGrid(lo, hi, n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(lo * Math.pow(hi / lo, i / (n - 1)));
    return out;
  }
  function defaultGrid() { return logGrid(GRID_LO_IN, GRID_HI_IN, GRID_N); }

  /** Hazus Eq. 5-3: P(in or exceeding a damage state | Sd). */
  function fragility(sdIn, medianIn, beta) {
    if (!(sdIn > 0)) return 0;
    return normCdf(Math.log(sdIn / medianIn) / beta);
  }

  /**
   * Annual rate of reaching or exceeding each of the 4 damage states.
   *  sdLevels    ascending Sd grid (inches)
   *  annualRates mean annual rate of exceeding sdLevels[i] (non-increasing)
   *  medianIn / betas  4 values (slight moderate extensive complete)
   * Returns { rates: [4 annual rates], probs: {years: [4]} } — probs are
   * Poisson probabilities over `options.years` (default 50).
   */
  function damageRates(sdLevels, annualRates, medianIn, betas, options) {
    options = options || {};
    var n = sdLevels.length;
    if (n < 2 || annualRates.length !== n) throw new Error('grid/rate length mismatch');
    var rates = [];
    // 3-point Gauss-Legendre nodes on [0, 1] (weights 5/18, 8/18, 5/18)
    var G = [0.5 - Math.sqrt(3 / 5) / 2, 0.5, 0.5 + Math.sqrt(3 / 5) / 2];
    var W = [5 / 18, 8 / 18, 5 / 18];
    for (var k = 0; k < 4; k++) {
      var acc = 0, pPrev = fragility(sdLevels[0], medianIn[k], betas[k]);
      for (var i = 0; i < n - 1; i++) {
        var dr = annualRates[i] - annualRates[i + 1];
        pPrev = fragility(sdLevels[i + 1], medianIn[k], betas[k]);
        if (!(dr > 0)) continue;
        // lambda(x) log-linear between the grid points (x = ln Sd):
        // integral of P d(-lambda) over the interval by Gauss-Legendre
        var h = Math.log(sdLevels[i + 1] / sdLevels[i]);
        var m = Math.log(annualRates[i] / annualRates[i + 1]) / h;
        if (!(m > 0) || !isFinite(m)) { acc += dr * (fragility(sdLevels[i], medianIn[k], betas[k]) + pPrev) / 2; continue; }
        var sum = 0;
        for (var g = 0; g < 3; g++) {
          var sdG = sdLevels[i] * Math.exp(h * G[g]);
          sum += W[g] * fragility(sdG, medianIn[k], betas[k]) * m * Math.exp(-m * h * G[g]);
        }
        acc += annualRates[i] * h * sum;
      }
      acc += annualRates[n - 1] * pPrev; // beyond the grid top: keep the top exceedance probability
      rates.push(acc);
    }
    var years = options.years != null ? options.years : 50;
    var probs = rates.map(function (r) { return damageProbability(r, years); });
    return { rates: rates, probs: probs, years: years, damageStates: DAMAGE_STATES.slice() };
  }

  /** Poisson probability of at least one event at annual rate r within `years`. */
  function damageProbability(rate, years) {
    return 1 - Math.exp(-rate * years);
  }

  /**
   * Expected annual structural repair-cost loss ratio (fraction of the
   *  building replacement value per year) and the loss-exceedance curve.
   *  repairRatioPct: 4 percentages (slight moderate extensive complete).
   */
  function annualLoss(dsRates, repairRatioPct) {
    var r = repairRatioPct.map(function (p) { return p / 100; });
    var eal = 0, ep = [{ lossRatio: 0, rate: dsRates[0] }];
    for (var k = 0; k < 4; k++) {
      eal += (r[k] - (k ? r[k - 1] : 0)) * dsRates[k];
      ep.push({ lossRatio: r[k], rate: dsRates[k] });
    }
    return { ealRatio: eal, ep: ep };
  }

  /**
   * One typology at one site.
   *  hazardFn(saGalGrid) -> mean annual exceedance rates on that grid
   *  row  {medianIn:[4], beta:[4]}   periodSec  repairRatioPct [4]
   * Returns everything plus the Sd/Sa grids for reproducibility.
   */
  function analyzeTypology(hazardFn, row, periodSec, repairRatioPct, options) {
    options = options || {};
    var sd = options.sdLevels || defaultGrid();
    var sa = sd.map(function (s) { return saGalForSd(s, periodSec); });
    var rates = hazardFn(sa);
    var ds = damageRates(sd, rates, row.medianIn, row.beta, options);
    var loss = repairRatioPct ? annualLoss(ds.rates, repairRatioPct) : null;
    return { periodSec: periodSec, sdLevelsIn: sd, saLevelsGal: sa, hazardRates: rates,
      damageStateRates: ds.rates, damageStateProbs: ds.probs, years: ds.years,
      ealRatio: loss ? loss.ealRatio : null, ep: loss ? loss.ep : null };
  }

  return {
    SD_IN_PER_GAL_S2: SD_IN_PER_GAL_S2,
    DAMAGE_STATES: DAMAGE_STATES,
    GRID_LO_IN: GRID_LO_IN,
    GRID_HI_IN: GRID_HI_IN,
    GRID_N: GRID_N,
    normCdf: normCdf,
    sdInches: sdInches,
    saGalForSd: saGalForSd,
    logGrid: logGrid,
    defaultGrid: defaultGrid,
    fragility: fragility,
    damageRates: damageRates,
    damageProbability: damageProbability,
    annualLoss: annualLoss,
    analyzeTypology: analyzeTypology
  };
}));
