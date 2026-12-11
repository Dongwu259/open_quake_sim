// ================================================================
//  Earthquake Simulator Pro v7.2.1 — loss estimation core (PSHA -> risk)
//
//  Turns a site hazard curve into annual rates of structural and
//  nonstructural damage states and a building repair-cost loss ratio for one
//  building typology, using the FEMA Hazus 6.1 consequence model (public
//  domain; the structural fragility tables are pinned verbatim in
//  geojson/hazus-fragility.json by tools/extract-hazus-fragility.py — median
//  spectral displacement in inches and lognormal beta per damage state, per
//  building type and design level; capacity curves, nonstructural fragility
//  and the nonstructural repair-cost ratios in geojson/hazus-csm.json by
//  tools/extract-hazus-csm.py).
//
//  METHOD — two demand models share the same fragility, integration and loss
//  machinery; the simplifications are part of the contract:
//   (A) Capacity spectrum, Hazus 6.1 Sections 5.4.1 / 5.6.1 — the default.
//       Demand is the intersection ("performance point") of the building's
//       capacity curve (Tables 5-10..5-15, pinned verbatim in
//       geojson/hazus-csm.json by tools/extract-hazus-csm.py) with the
//       standardized demand spectrum anchored at Sa(0.3 s) and Sa(1 s),
//       reduced for hysteretic damping (Eqs. 5-7 .. 5-15; degradation factor
//       of Table 5-42 chosen by the shaking duration class of the return
//       period, Section 5.6.1.1). The point's displacement drives structural
//       and drift-sensitive nonstructural fragility, its acceleration drives
//       acceleration-sensitive nonstructural fragility (Section 5.6.1.3).
//       Stated assumptions where the manual is silent: elastic damping
//       B_E = 5 % for every type; T_VD = 10 s; the yield-to-ultimate segment
//       is a parabola with a horizontal tangent at Du (Figure 5-3).
//   (B) Screening approximation (first pilot, kept for comparison):
//       Demand = Sd(Te) = Sa(Te) Te^2 / (4 pi^2) of the 5 %-damped elastic
//       spectrum (equal-displacement approximation). No capacity curve, no
//       damping reduction.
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
//           repair-cost ratio of damage state k for its family: structural
//           (Table 11-2), drift-sensitive nonstructural (11-3) and
//           acceleration-sensitive nonstructural (11-4) by occupancy class
//           (Section 11.2.1, Eqs. 11-1 .. 11-8, the three families
//           independent). The building repair loss is their sum — still a
//           lower bound on building loss: contents, inventory and business-
//           interruption losses stay out of scope.
//   Nonstructural (Section 5.6.1.3): drift-sensitive components (Tables
//           5-24 .. 5-27) are driven by the peak displacement of the
//           performance point, acceleration-sensitive ones (Tables 5-29 ..
//           5-34) by its peak acceleration; a nonstructural Complete-damage
//           probability below the structural one is raised to it, and the
//           lighter exceedance probabilities follow (they cannot fall below
//           the Complete one).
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
  // 3-point Gauss-Legendre nodes and weights on [0, 1]
  var GL_N = [0.5 - Math.sqrt(3 / 5) / 2, 0.5, 0.5 + Math.sqrt(3 / 5) / 2];
  var GL_W = [5 / 18, 8 / 18, 5 / 18];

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
          var sdG = sdLevels[i] * Math.exp(h * GL_N[g]);
          sum += GL_W[g] * fragility(sdG, medianIn[k], betas[k]) * m * Math.exp(-m * h * GL_N[g]);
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

  // ------------------------------------------------------------------
  //  Capacity-spectrum method — Hazus 6.1 Sections 5.4.1 and 5.6.1.
  //  Demand is no longer the elastic Sd(Te): the building's capacity curve
  //  (yield point Dy Ay, ultimate point Du Au) is intersected with the
  //  standardized demand spectrum (anchored at the short-period SAS and the
  //  1-second SA1 ordinates) reduced for hysteretic damping. The same
  //  intersection supplies the peak acceleration a_p that drives
  //  acceleration-sensitive nonstructural damage (Section 5.6.1.3).
  // ------------------------------------------------------------------
  var G_IN_PER_S2 = 9.8;              // Eq. 5-15 (Eq. 4-3): Sd[in] = 9.8 * Sa[g] * T^2
  var STANDARD_GAL = 980.665;         // g in gal — hazard curves are in gal
  var DEFAULT_ELASTIC_DAMPING_PCT = 5;  // B_E: the manual gives no per-type values (Section 5.6.1.1)
  var DEFAULT_TVD_SEC = 10;           // Section 4: T_VD = 10 s when the magnitude is unknown
  var MAX_EFFECTIVE_DAMPING_PCT = 80; // R_A is undefined at exp(3.21 / 0.68) = 83.4 %
  // Section 5.6.1.1, annualized loss: 100- and 200-year motions are Short
  // duration, 500/750/1000-year Moderate, 1500/2000/2500-year Long. The two
  // boundaries are the geometric midpoints of the named return periods; more
  // frequent motions than 100 years are taken as Short (small events).
  var DURATION_SHORT_BELOW_YEARS = Math.sqrt(200 * 500);
  var DURATION_MODERATE_BELOW_YEARS = Math.sqrt(1000 * 1500);

  /** Duration class of a return period for the degradation factor (Section 5.6.1.1). */
  function durationClass(returnPeriodYears) {
    if (!(returnPeriodYears > DURATION_SHORT_BELOW_YEARS)) return 'short';
    if (returnPeriodYears <= DURATION_MODERATE_BELOW_YEARS) return 'moderate';
    return 'long';
  }

  /** Eq. 5-7: acceleration-domain reduction factor at effective damping (percent). */
  function reductionA(beffPct) { return 2.12 / (3.21 - 0.68 * Math.log(beffPct)); }
  /** Eq. 5-8: velocity-domain reduction factor at effective damping (percent). */
  function reductionV(beffPct) { return 1.65 / (2.31 - 0.41 * Math.log(beffPct)); }

  /**
   * Building capacity curve in ADRS (inches, g). Linear from the origin to the
   * yield point, then to the ultimate point, then plastic at Au.
   *  shape 'parabola' (default) — the manual gives no equation for the
   *    yield-to-ultimate segment; Figure 5-3 shows a smooth concave transition
   *    with a horizontal tangent at the ultimate point, which the unique
   *    parabola through both points with zero slope at Du reproduces;
   *  shape 'trilinear' — straight strain-hardening segment (sensitivity arm).
   */
  function capacityCurve(cap, shape) {
    var dy = cap.dyIn, ay = cap.ayG, du = cap.duIn, au = cap.auG;
    var hard = au - ay, span = du - dy, linear = shape === 'trilinear';
    // mean of the hardening increment over the segment: 1/2 (straight) or
    // integral of 2u - u^2 on [0, 1] = 2/3 (parabola)
    var integralAtYield = ay * dy / 2;
    var integralAtDu = integralAtYield + span * (ay + (linear ? hard / 2 : 2 * hard / 3));
    function ordinate(d) {
      if (!(d > 0)) return 0;
      if (d <= dy) return ay * d / dy;
      if (d >= du) return au;
      var u = (d - dy) / span;
      return ay + hard * (linear ? u : 2 * u - u * u);
    }
    function integral(d) {  // integral of the ordinate from 0 to d
      if (!(d > 0)) return 0;
      if (d <= dy) return ay * d * d / (2 * dy);
      if (d >= du) return integralAtDu + au * (d - du);
      var u = (d - dy) / span;
      return integralAtYield + span * (ay * u + (linear ? hard * u * u / 2 : hard * (u * u - u * u * u / 3)));
    }
    return {
      dyIn: dy, ayG: ay, duIn: du, auG: au, shape: linear ? 'trilinear' : 'parabola',
      periodSec: Math.sqrt(dy / (G_IN_PER_S2 * ay)),
      ordinate: ordinate, integral: integral,
      // area enclosed by the hysteresis loop of a symmetrical push-pull to
      // +/- d (Section 5.6.1.1 "Area"): the Masing loop of the backbone, i.e.
      // 8 * integral(d) - 4 * ordinate(d) * d — exactly 4 Ay (d - Dy) for an
      // elastoplastic backbone and 0 below yield
      loopArea: function (d) { return Math.max(0, 8 * integral(d) - 4 * ordinate(d) * d); }
    };
  }

  /** Eq. 5-9 / 5-10: effective damping (percent) at displacement d of a capacity curve. */
  function effectiveDamping(curve, dIn, k, elasticDampingPct) {
    var be = elasticDampingPct != null ? elasticDampingPct : DEFAULT_ELASTIC_DAMPING_PCT;
    var a = curve.ordinate(dIn);
    var hysteretic = dIn > 0 && a > 0 ? 100 * k * curve.loopArea(dIn) / (2 * Math.PI * dIn * a) : 0;
    return Math.min(MAX_EFFECTIVE_DAMPING_PCT, be + Math.max(0, hysteretic));
  }

  /**
   * Demand spectrum of Section 5.6.1.2 in ADRS, reduced for effective damping.
   *  sasG  5 %-damped short-period (0.3 s) spectral acceleration (g)
   *  sa1G  5 %-damped 1-second spectral acceleration (g)
   * sa(d) returns the demand ordinate at displacement d (inches), or null beyond
   * the constant-displacement branch.
   */
  function demandSpectrum(sasG, sa1G, beffPct, tvdSec) {
    var ra = reductionA(beffPct), rv = reductionV(beffPct);
    var a0 = sasG / ra;                              // Eq. 5-11: acceleration domain
    var c = G_IN_PER_S2 * sa1G / rv;                 // velocity domain: Sd = c T (Eqs. 5-12, 5-15)
    var tav = sa1G > 0 ? sa1G / sasG : Infinity;     // Eq. 4-8
    var tavb = tav * ra / rv;                        // Eq. 5-14
    var dEnd = isFinite(tav) ? c * tvdSec : Infinity;          // start of the displacement domain (Eq. 5-13)
    // the plateau ends where the velocity domain starts, or at T_VD when
    // T_AVB > T_VD (Eqs. 5-13 governs every period beyond T_VD)
    var d1 = isFinite(tav) ? Math.min(c * tavb, dEnd) : Infinity;
    return {
      ra: ra, rv: rv, a0G: a0, cInPerSec: c, tavSec: tav, tavbSec: tavb, d1In: d1, dEndIn: dEnd,
      topAtEndG: dEnd > d1 ? c * c / (G_IN_PER_S2 * dEnd) : a0,
      sa: function (d) {
        if (!(d > 0)) return a0;
        if (d <= d1) return a0;
        if (d <= dEnd) return c * c / (G_IN_PER_S2 * d);
        return null;
      }
    };
  }

  /**
   * Performance point: intersection of the capacity curve with the demand
   * spectrum reduced for the damping of that very point (Section 5.6.1).
   *  cap     {dyIn ayG duIn auG} or a capacityCurve
   *  options k                  degradation factor (Table 5-42)
   *          elasticDampingPct B_E (default 5)
   *          tvdSec             end of the velocity domain (default 10 s)
   *          shape              'parabola' (default) | 'trilinear'
   * The residual "demand minus capacity" never rises with displacement (the
   * demand never rises and the capacity never falls), so the intersection
   * below the demand's constant-displacement branch is unique and bisection
   * finds it. That branch itself sits at the end of the demand for the damping
   * of the point, so the branch's own position is solved first (D = end(B(D)),
   * a single crossing because the end never grows with damping); when the
   * capacity at that displacement is below the top of the branch, the
   * performance point sits on the branch.
   */
  function performancePoint(cap, sasG, sa1G, options) {
    options = options || {};
    var curve = cap.ordinate ? cap : capacityCurve(cap, options.shape);
    var k = options.k != null ? options.k : 1;
    var be = options.elasticDampingPct != null ? options.elasticDampingPct : DEFAULT_ELASTIC_DAMPING_PCT;
    var tvd = options.tvdSec != null ? options.tvdSec : DEFAULT_TVD_SEC;
    function demandAt(d) { return demandSpectrum(sasG, sa1G, effectiveDamping(curve, d, k, be), tvd); }
    function residual(d) {
      var s = demandAt(d).sa(d);
      return (s == null ? 0 : s) - curve.ordinate(d);
    }
    function bisect(fn, lo, hi) {  // fn(lo) <= 0 < fn(hi): returns the smallest argument with fn > 0
      for (var i = 0; i < 400 && hi - lo > 1e-15 * hi; i++) {
        var mid = 0.5 * (lo + hi);
        if (fn(mid) > 0) hi = mid; else lo = mid;
      }
      return hi;
    }
    var hi = demandAt(0).dEndIn;   // the widest the demand ever gets: at the minimum damping
    var unbounded = false;
    if (!(sasG > 0)) hi = 0;
    else if (!isFinite(hi)) {      // no velocity or displacement domain: the demand never leaves its plateau
      hi = 1e-9;
      while (residual(hi) > 0) { if (hi > 1e12) { unbounded = true; break; } hi *= 2; }
      if (!unbounded) hi = bisect(function (d) { return -residual(d); }, hi * 1e-12, hi);
    } else {
      // position of the constant-displacement branch for its own damping
      var cross = bisect(function (d) { return d - demandAt(d).dEndIn; }, 0, hi);
      hi = residual(cross) > 0 ? cross : bisect(function (d) { return -residual(d); }, cross * 1e-12, cross);
      var dem = demandAt(hi);
      if (hi > dem.dEndIn) hi = dem.dEndIn;  // land exactly on the branch
    }
    var a = curve.ordinate(hi);
    var dem = demandAt(hi);
    return {
      dIn: unbounded ? Infinity : hi, aG: a, unbounded: unbounded,
      beffPct: effectiveDamping(curve, hi, k, be),
      ductility: curve.dyIn > 0 ? hi / curve.dyIn : 0,
      periodSec: a > 0 ? Math.sqrt(hi / (G_IN_PER_S2 * a)) : 0,
      branch: hi >= dem.dEndIn * (1 - 1e-12) ? 'displacement' : (hi >= dem.d1In ? 'velocity' : 'acceleration'),
      demand: { tavbSec: dem.tavbSec, d1In: dem.d1In, dEndIn: dem.dEndIn, ra: dem.ra, rv: dem.rv }
    };
  }

  /**
   * Performance points of a sequence of hazard levels.
   *  levels   { sasG: [...], sa1G: [...], annualRates: [...] } — ascending
   *           intensity, non-increasing rates (both ordinates in g)
   *  options  kFor(returnPeriodYears) -> degradation factor of the building
   *           (plus the performancePoint options)
   * Returns parallel arrays and the number of level pairs whose peak
   * displacement does not increase (a non-monotone response).
   */
  function responseHazard(curve, levels, options) {
    options = options || {};
    var kFor = options.kFor || function () { return 1; };
    var ppOpts = { elasticDampingPct: options.elasticDampingPct, tvdSec: options.tvdSec, shape: options.shape };
    var out = { dIn: [], aG: [], beffPct: [], branch: [], returnPeriodYears: [], inversions: 0 };
    for (var j = 0; j < levels.sasG.length; j++) {
      var rate = levels.annualRates[j];
      var rp = rate > 0 ? 1 / rate : Infinity;
      ppOpts.k = kFor(rp);
      var pp = performancePoint(curve, levels.sasG[j], levels.sa1G[j], ppOpts);
      out.dIn.push(pp.dIn); out.aG.push(pp.aG); out.beffPct.push(pp.beffPct); out.branch.push(pp.branch);
      out.returnPeriodYears.push(rp);
      if (j > 0 && pp.dIn < out.dIn[j - 1]) out.inversions++;
    }
    return out;
  }

  /**
   * Annual rate of exceeding a damage state from a sequence of hazard levels.
   *  dLevels[j]     peak displacement of hazard level j (inches)
   *  annualRates[j] mean annual rate of level j (non-increasing)
   *  probAt(d)      exceedance probability of the damage state at response d
   * Same quadrature as damageRates: the rate is log-linear between consecutive
   * levels and the probability is integrated with 3-point Gauss-Legendre inside
   * each interval; a pair whose response does not increase falls back to a
   * trapezoid. Beyond the rarest level every event keeps that level's
   * probability.
   */
  function ratesFromResponse(dLevels, annualRates, probAt) {
    var n = dLevels.length;
    if (n < 2 || annualRates.length !== n) throw new Error('level/rate length mismatch');
    var acc = 0;
    for (var i = 0; i < n - 1; i++) {
      var dr = annualRates[i] - annualRates[i + 1];
      if (!(dr > 0)) continue;
      var x0 = dLevels[i], x1 = dLevels[i + 1];
      var h = x1 > x0 ? Math.log(x1 / x0) : 0;
      var m = h > 0 ? Math.log(annualRates[i] / annualRates[i + 1]) / h : 0;
      if (!(m > 0) || !isFinite(m)) { acc += dr * (probAt(x0) + probAt(x1)) / 2; continue; }
      var sum = 0;
      for (var g = 0; g < 3; g++) {
        sum += GL_W[g] * probAt(x0 * Math.exp(h * GL_N[g])) * m * Math.exp(-m * h * GL_N[g]);
      }
      acc += annualRates[i] * h * sum;
    }
    return acc + annualRates[n - 1] * probAt(dLevels[n - 1]);
  }

  /** Lognormal exceedance function Phi(ln(x / median) / beta). */
  function lognormal(median, beta) {
    return function (x) { return fragility(x, median, beta); };
  }

  /**
   * Structural damage of one typology under the capacity-spectrum method.
   *  curve    capacityCurve of the building
   *  levels   hazard levels (see responseHazard)
   *  row      structural fragility {medianIn:[4], beta:[4]}
   *  repairRatioPct  4 percentages (optional)
   */
  function analyzeCapacitySpectrum(curve, levels, row, repairRatioPct, options) {
    var response = responseHazard(curve, levels, options);
    var rates = row.medianIn.map(function (med, k) {
      return ratesFromResponse(response.dIn, levels.annualRates, lognormal(med, row.beta[k]));
    });
    var years = options && options.years != null ? options.years : 50;
    var probs = rates.map(function (r) { return damageProbability(r, years); });
    var loss = repairRatioPct ? annualLoss(rates, repairRatioPct) : null;
    return {
      response: response, damageStateRates: rates, damageStateProbs: probs, years: years,
      ealRatio: loss ? loss.ealRatio : null, ep: loss ? loss.ep : null
    };
  }

  function interpolateResponse(response, returnPeriodYears, field) {
    var rp = response.returnPeriodYears, vals = response[field];
    var i = 0;
    while (i < rp.length - 1 && rp[i + 1] <= returnPeriodYears) i++;
    if (!(rp[0] > 0) || returnPeriodYears <= rp[0]) return vals[0];
    if (returnPeriodYears >= rp[rp.length - 1]) return vals[vals.length - 1];
    var f = Math.log(returnPeriodYears / rp[i]) / Math.log(rp[i + 1] / rp[i]);
    return Math.exp(Math.log(vals[i]) + f * (Math.log(vals[i + 1]) - Math.log(vals[i])));
  }

  // ------------------------------------------------------------------
  //  Nonstructural damage (Sections 5.4.2.3, 5.4.2.4, 5.6.1.3) and the
  //  building repair loss (Section 11.2.1).
  // ------------------------------------------------------------------
  /**
   * Annual rates of the nonstructural damage states of a performance-point
   * sequence. Drift-sensitive components are driven by the peak displacement,
   * acceleration-sensitive ones by the peak acceleration of the SAME point (the
   * capacity ordinate at d_p: "average upper-floor demand is represented by
   * response at the point of the push-over mode displacement").
   * Section 5.6.1.3: a nonstructural Complete-damage probability below the
   * structural one is raised to it; the lighter states follow because these are
   * exceedance probabilities.
   *  response    responseHazard output
   *  curve       the capacity curve (a_p = ordinate at d_p)
   *  structural  {medianIn, beta}  structural fragility (the floor)
   *  drift       {median, beta}    drift-sensitive fragility (inches), optional
   *  accel       {median, beta}    acceleration-sensitive fragility (g), optional
   */
  function nonstructuralRates(response, annualRates, curve, structural, drift, accel, options) {
    var years = options && options.years != null ? options.years : 50;
    var floor = lognormal(structural.medianIn[3], structural.beta[3]);
    function integrate(row, demand) {  // the pinned tables carry one "median" key per row (inches or g)
      var rates = row.median.map(function (med, k) {
        var f = lognormal(med, row.beta[k]);
        return ratesFromResponse(response.dIn, annualRates, function (d) { return Math.max(f(demand(d)), floor(d)); });
      });
      return { rates: rates, probs: rates.map(function (r) { return damageProbability(r, years); }), years: years };
    }
    var out = {};
    if (drift) out.drift = integrate(drift, function (d) { return d; });
    if (accel) out.accel = integrate(accel, function (d) { return curve.ordinate(d); });
    return out;
  }

  /**
   * Building repair loss (Eqs. 11-1 .. 11-8): structural, acceleration-sensitive
   * and drift-sensitive damage are independent, each converts to a fraction of
   * the building replacement cost through its own repair-cost ratio table.
   *  dsRates     {structural: [4], nonstructuralDrift?: [4], nonstructuralAccel?: [4]}
   *  repairRatioPct  {structural, acceleration, drift} — 4 percentages each
   */
  function buildingLoss(dsRates, repairRatioPct) {
    var parts = { structural: dsRates.structural || [0, 0, 0, 0], nonstructuralAccel: dsRates.nonstructuralAccel || null, nonstructuralDrift: dsRates.nonstructuralDrift || null };
    var eal = {}, ep = {};
    for (var key of Object.keys(parts)) {
      var table = key === 'structural' ? 'structural' : (key === 'nonstructuralAccel' ? 'acceleration' : 'drift');
      if (parts[key]) { var l = annualLoss(parts[key], repairRatioPct[table]); eal[key] = l.ealRatio; ep[key] = l.ep; }
      else { eal[key] = 0; ep[key] = []; }
    }
    var total = eal.structural + eal.nonstructuralAccel + eal.nonstructuralDrift;
    var nonstructural = eal.nonstructuralAccel + eal.nonstructuralDrift;
    return {
      ealRatio: eal, buildingEalRatio: total, ep: ep,
      nonstructuralShare: total > 0 ? nonstructural / total : 0,
      driftShareOfNonstructural: nonstructural > 0 ? eal.nonstructuralDrift / nonstructural : 0
    };
  }

  /**
   * One building under the capacity-spectrum method: structural and
   * nonstructural damage rates and the building repair loss.
   *  fragilities {structural, nonstructuralDrift?, nonstructuralAccel?}
   *  repairRatioPct {structural, acceleration?, drift?}
   */
  function analyzeBuilding(curve, levels, fragilities, repairRatioPct, options) {
    var res = analyzeCapacitySpectrum(curve, levels, fragilities.structural, null, options);
    var years = options && options.years != null ? options.years : 50;
    var out = { response: res.response, structural: { rates: res.damageStateRates, probs: res.damageStateProbs, years: years } };
    var ns = nonstructuralRates(res.response, levels.annualRates, curve, fragilities.structural, fragilities.nonstructuralDrift, fragilities.nonstructuralAccel, { years: years });
    var dsRates = { structural: res.damageStateRates };
    if (ns.drift) { out.nonstructuralDrift = ns.drift; dsRates.nonstructuralDrift = ns.drift.rates; }
    if (ns.accel) { out.nonstructuralAccel = ns.accel; dsRates.nonstructuralAccel = ns.accel.rates; }
    if (repairRatioPct) {
      out.loss = buildingLoss(dsRates, repairRatioPct);
      out.structuralEalRatio = out.loss.ealRatio.structural;
    }
    return out;
  }

  // ------------------------------------------------------------------
  //  Building exposure (NSI cross-tabulation) -> Hazus classes -> portfolio
  //  loss (Hazus 6.1 Table 5-1, Tables 5-4 / 5-5, Section 5.6.3 Eq. 5-29;
  //  design-level benchmark years: Hazus Inventory Technical Manual 6.0,
  //  Table 5-23, California row).
  // ------------------------------------------------------------------
  // Structural system of each of the 36 specific building types (Table 5-1).
  var SBT_SYSTEM = {
    W1: 'W', W2: 'W',
    S1L: 'S1', S1M: 'S1', S1H: 'S1', S2L: 'S2', S2M: 'S2', S2H: 'S2', S3: 'S3',
    S4L: 'S4', S4M: 'S4', S4H: 'S4', S5L: 'S5', S5M: 'S5', S5H: 'S5',
    C1L: 'C1', C1M: 'C1', C1H: 'C1', C2L: 'C2', C2M: 'C2', C2H: 'C2', C3L: 'C3', C3M: 'C3', C3H: 'C3',
    PC1: 'PC1', PC2L: 'PC2', PC2M: 'PC2', PC2H: 'PC2',
    RM1L: 'RM1', RM1M: 'RM1', RM2L: 'RM2', RM2M: 'RM2', RM2H: 'RM2', URML: 'URM', URMM: 'URM',
    MH: 'MH'
  };
  // Height variant of each structural system for low-rise (1-3), mid-rise
  // (4-7) and high-rise (8+) buildings — the Table 5-1 story ranges. RM1 has
  // no high-rise variant; URM and W1 switch to their other variant at 3 stories.
  var SYSTEM_VARIANT = {
    W: { low: 'W1', mid: 'W2', high: 'W2' },
    S1: { low: 'S1L', mid: 'S1M', high: 'S1H' }, S2: { low: 'S2L', mid: 'S2M', high: 'S2H' }, S3: { low: 'S3', mid: 'S3', high: 'S3' },
    S4: { low: 'S4L', mid: 'S4M', high: 'S4H' }, S5: { low: 'S5L', mid: 'S5M', high: 'S5H' },
    C1: { low: 'C1L', mid: 'C1M', high: 'C1H' }, C2: { low: 'C2L', mid: 'C2M', high: 'C2H' }, C3: { low: 'C3L', mid: 'C3M', high: 'C3H' },
    PC1: { low: 'PC1', mid: 'PC1', high: 'PC1' }, PC2: { low: 'PC2L', mid: 'PC2M', high: 'PC2H' },
    RM1: { low: 'RM1L', mid: 'RM1M', high: 'RM1M' }, RM2: { low: 'RM2L', mid: 'RM2M', high: 'RM2H' },
    URM: { low: 'URML', mid: 'URMM', high: 'URMM' }, MH: { low: 'MH', mid: 'MH', high: 'MH' }
  };
  // NSI wall material (bldgtype) of each structural system.
  var SYSTEM_MATERIAL = {
    W: 'W', S1: 'S', S2: 'S', S3: 'S', S4: 'S', S5: 'S',
    C1: 'C', C2: 'C', C3: 'C', PC1: 'C', PC2: 'C', RM1: 'M', RM2: 'M', URM: 'M', MH: 'H'
  };
  // Height class of the cross-tabulation geometry bins (num_story, sqft).
  var GEOMETRY_HEIGHT = { w1conv: 'low', w1eng: 'low', le2gt5000: 'low', le2null: 'low', le2: 'low', s3: 'low', s4_7: 'mid', s8p: 'high' };
  var HEIGHT_SHEET = { low: 'LowRise', mid: 'MidRise', high: 'HighRise' };
  var HEIGHT_FALLBACK = { high: ['high', 'mid', 'low'], mid: ['mid', 'low'], low: ['low'] };
  var DURATION_INDEX = { short: 0, moderate: 1, long: 2 };

  /** Table 5-1 variant of a structural system for a geometry bin (URM and W1
   *  end at two stories, so a three-story building takes their other variant). */
  function variantFor(system, geom) {
    if (system === 'URM' && geom === 's3') return 'URMM';
    if (system === 'W' && geom === 's3') return 'W2';
    return SYSTEM_VARIANT[system][GEOMETRY_HEIGHT[geom]];
  }

  /** Scheme era of a year-built bin. */
  function schemeEra(yearBin) {
    return yearBin === 'lt1940' || yearBin === 'y1940_1950' ? 'Pre1950' : yearBin === 'y1951_1970' ? '1950-1970' : 'Post1970';
  }

  /**
   * Scheme distribution (percent of the class in each specific building type)
   * of an occupancy class for a height class and era. A class without a row
   * (or with an empty row) in the sheet of its height takes the next lower
   * height sheet (IN-CORE's rule).
   */
  function schemeRow(sheets, occupancy, height, era) {
    var key = occupancy === 'RES3A-F' ? 'RES3' : occupancy;
    for (var i = 0; i < HEIGHT_FALLBACK[height].length; i++) {
      var sheet = sheets[HEIGHT_SHEET[HEIGHT_FALLBACK[height][i]] + '-' + era];
      var row = sheet && sheet.rows[key];
      if (row && Object.keys(row).some(function (t) { return row[t] > 0; })) return { row: row, sheetHeight: HEIGHT_FALLBACK[height][i] };
    }
    return null;
  }

  /**
   * Hazus specific building types of one exposure cell, as shares (expected
   * value — no draw). Wood is direct by the Table 5-1 geometry: W1 up to two
   * stories and 5,000 sq ft (a wood building of unknown size is taken as W1),
   * W2 otherwise. Every other material takes the scheme row of the occupancy
   * class, height class and era, keeps the types of that material and gives
   * each the Table 5-1 variant of the cell's geometry: the scheme supplies
   * the structural system, Table 5-1 the height. RES1 has no scheme row
   * (the Hazus general building stock maps it to W1): with res1NonWood =
   * 'wood' its non-wood cells follow the wood rule (IN-CORE), otherwise they
   * stay unmapped.
   *  Returns { shares: {sbt: fraction}, unmapped: 0|1, reason }.
   */
  function mapExposureCell(sheets, occupancy, material, geom, yearBin, res1NonWood) {
    var wood = material === 'W' || (material != null && occupancy === 'RES1' && res1NonWood === 'wood');
    if (wood) {
      return { shares: (geom === 'le2gt5000' || geom === 's3' || geom === 's4_7' || geom === 's8p') ? { W2: 1 } : { W1: 1 }, unmapped: 0, reason: null };
    }
    var found = schemeRow(sheets, occupancy, GEOMETRY_HEIGHT[geom], schemeEra(yearBin));
    if (!found) return { shares: {}, unmapped: 1, reason: 'no scheme row for the occupancy class' };
    var acc = {}, total = 0;
    for (var sbt in found.row) {
      var system = SBT_SYSTEM[sbt];
      if (material != null && SYSTEM_MATERIAL[system] !== material) continue;
      var v = variantFor(system, geom);
      acc[v] = (acc[v] || 0) + found.row[sbt];
      total += found.row[sbt];
    }
    if (!(total > 0)) return { shares: {}, unmapped: 1, reason: 'material absent from the scheme row' };
    for (var k in acc) acc[k] /= total;
    return { shares: acc, unmapped: 0, reason: null };
  }

  /**
   * Design level of an IBC-era building from the design spectral
   * accelerations (in g, two thirds of the MCE ground motion) — Tables 5-4
   * and 5-5: low-rise buildings and W1 by SDS, mid- and high-rise by SD1;
   * small W1 (<= 1,500 sq ft, conventional) by its own SDS breakpoints.
   */
  function ibcDesignLevel(sbt, geom, site) {
    var byShort = sbt === 'W1' || GEOMETRY_HEIGHT[geom] === 'low';
    var x = byShort ? site.sdsG : site.sd1G;
    if (sbt === 'W1' && geom !== 'w1eng') return x < 0.5 ? 'LC' : x < 1.17 ? 'MC' : x < 1.4 ? 'HC' : x < 1.75 ? 'VC' : 'SC';
    if (byShort) return x < 0.45 ? 'LC' : x < 0.9 ? 'MC' : x < 1.4 ? 'HC' : x < 1.75 ? 'VC' : 'SC';
    return x < 0.2 ? 'LC' : x < 0.4 ? 'MC' : x < 0.8 ? 'HC' : x < 1.15 ? 'VC' : 'SC';
  }

  // Year-built bin -> design level before the IBC era: the California
  // benchmark years of the Hazus Inventory Technical Manual 6.0, Table 5-23
  // (pre-1940 Pre-Code, 1941-1975 Low-Code, 1976-1994 Moderate-Code,
  // 1995-2000 High-Code). The pilot's 2003-and-later bin is the IBC era of
  // the Hazus 6.1 earthquake model ("generally began in the early 2000's"):
  // Tables 5-4 / 5-5 at the site, or High-Code without a site.
  var BENCHMARK_LEVEL = { lt1940: 'PC', y1940_1950: 'LC', y1951_1970: 'LC', y1971_1975: 'LC', y1976_1994: 'MC', y1995_2002: 'HC' };
  function designLevelFor(yearBin, sbt, geom, site) {
    if (yearBin === 'y2003p') return site ? ibcDesignLevel(sbt, geom, site) : 'HC';
    var level = BENCHMARK_LEVEL[yearBin];
    if (level == null) throw new Error('unknown year bin ' + yearBin);
    return level;
  }

  /**
   * Portfolio of one county under one site hazard: every mapped exposure cell
   * takes the building repair EAL ratio of its Hazus types (shares) at the
   * site's performance points; Eq. 5-29 (floor-area weights) gives the
   * damage probabilities of each occupancy class.
   *  hazus  { capacity, structural, nonstructuralDrift, nonstructuralAccel,
   *           degradationK, repair } — the pinned tables
   *  options { site: {sdsG, sd1G} (IBC era by Tables 5-4 / 5-5; absent =
   *            High-Code), res1NonWood, years, responseCache }
   * A cell's value is its share of the floor area of its class x material
   * (NSI values are a cost per square foot). Records the cross-tabulation
   * does not split — unknown year, a combination below the split threshold,
   * unknown wall material — take the area-weighted mean ratio of the finest
   * mapped level available (their material x geometry, else material, else
   * occupancy class) and are reported as imputed.
   */
  function portfolioLoss(exposure, countyFips, levels, hazus, options) {
    options = options || {};
    var site = options.site || null;
    var years = options.years != null ? options.years : 50;
    var res1NonWood = options.res1NonWood || 'unmapped';
    var cache = options.responseCache || (options.responseCache = {});
    var county = exposure.counties[countyFips];
    if (!county) return null;
    var sheets = exposure.scheme.sheets;
    var FAMILIES = ['structural', 'nonstructuralDrift', 'nonstructuralAccel'];
    function unitLoss(sbt, level, occupancy) {
      var key = sbt + '|' + level;
      var response = cache[key];
      var cap = hazus.capacity[level][sbt];
      if (!response) {
        response = responseHazard(capacityCurve(cap), levels, { kFor: function (rp) { return hazus.degradationK[sbt][level][DURATION_INDEX[durationClass(rp)]]; } });
        cache[key] = response;
      }
      var sRow = hazus.structural[level][sbt];
      var sRates = sRow.medianIn.map(function (med, k) { return ratesFromResponse(response.dIn, levels.annualRates, lognormal(med, sRow.beta[k])); });
      var ns = nonstructuralRates(response, levels.annualRates, capacityCurve(cap), sRow, hazus.nonstructuralDrift[level][sbt], hazus.nonstructuralAccel[level][sbt], { years: years });
      var loss = buildingLoss({ structural: sRates, nonstructuralDrift: ns.drift.rates, nonstructuralAccel: ns.accel.rates },
        { structural: hazus.repair.structural[occupancy], acceleration: hazus.repair.acceleration[occupancy], drift: hazus.repair.drift[occupancy] });
      return { ealRatio: loss.buildingEalRatio, probs: { structural: sRates.map(function (r) { return damageProbability(r, years); }), nonstructuralDrift: ns.drift.probs, nonstructuralAccel: ns.accel.probs } };
    }
    function levelAccount() { return { mappedSqft: 0, ratioArea: 0 }; }
    var out = { county: countyFips, label: county.label, byOccupancy: {}, types: {} };
    var t = { count: 0, sqft: 0, valueUsd: 0, mappedValueUsd: 0, imputedValueUsd: 0, unmappedValueUsd: 0, ealUsd: 0 };
    for (var occ in county.classes) {
      var cls = county.classes[occ];
      var classLevel = levelAccount();
      var rest = [];   // { sqft, valueUsd, levels: [geometry, material, class] accounts, finest first }
      var o = { count: cls.count, sqft: cls.sqft, valueUsd: cls.valueUsd, mappedSqft: 0, imputedSqft: 0, unmappedSqft: 0, ealUsd: 0,
        probArea: { structural: [0, 0, 0, 0], nonstructuralDrift: [0, 0, 0, 0], nonstructuralAccel: [0, 0, 0, 0] } };
      var materialsSqft = 0;
      for (var m in cls.materials) {
        var mat = cls.materials[m];
        materialsSqft += mat.sqft;
        var matLevel = levelAccount();
        for (var g in mat.geometries) {
          var geo = mat.geometries[g];
          var geoLevel = levelAccount();
          var yearSqft = 0;
          for (var y in geo.years || {}) {
            var cell = geo.years[y];
            yearSqft += cell.sqft;
            var value = mat.sqft > 0 ? mat.valueUsd * cell.sqft / mat.sqft : 0;
            var mapped = mapExposureCell(sheets, occ, m, g, y, res1NonWood);
            if (mapped.unmapped) { o.unmappedSqft += cell.sqft; continue; }
            var eal = 0;
            for (var sbt in mapped.shares) {
              var share = mapped.shares[sbt];
              var level = designLevelFor(y, sbt, g, site);
              var ul = unitLoss(sbt, level, occ);
              eal += share * ul.ealRatio;
              var typeKey = sbt + '-' + level;
              var tr = out.types[typeKey] || (out.types[typeKey] = { sqft: 0, valueUsd: 0, ealUsd: 0 });
              tr.sqft += share * cell.sqft; tr.valueUsd += share * value; tr.ealUsd += share * ul.ealRatio * value;
              for (var f = 0; f < FAMILIES.length; f++) for (var k = 0; k < 4; k++) o.probArea[FAMILIES[f]][k] += share * cell.sqft * ul.probs[FAMILIES[f]][k];
            }
            geoLevel.mappedSqft += cell.sqft; geoLevel.ratioArea += eal * cell.sqft;
            o.ealUsd += eal * value;
          }
          var restSqft = geo.sqft - yearSqft;
          if (restSqft > 1e-9 * Math.max(1, geo.sqft)) {
            // records of unknown year, or a whole combination below the split threshold
            rest.push({ sqft: restSqft, valueUsd: mat.sqft > 0 ? mat.valueUsd * restSqft / mat.sqft : 0, levels: [geoLevel, matLevel, classLevel] });
          }
          matLevel.mappedSqft += geoLevel.mappedSqft; matLevel.ratioArea += geoLevel.ratioArea;
        }
        classLevel.mappedSqft += matLevel.mappedSqft; classLevel.ratioArea += matLevel.ratioArea;
      }
      // records of the class with none of the five wall materials
      var classRestSqft = cls.sqft - materialsSqft;
      if (classRestSqft > 1e-9 * Math.max(1, cls.sqft)) rest.push({ sqft: classRestSqft, valueUsd: cls.sqft > 0 ? cls.valueUsd * classRestSqft / cls.sqft : 0, levels: [classLevel] });
      for (var r = 0; r < rest.length; r++) {
        var finest = null;
        for (var i = 0; i < rest[r].levels.length && !finest; i++) if (rest[r].levels[i].mappedSqft > 0) finest = rest[r].levels[i];
        if (!finest) { o.unmappedSqft += rest[r].sqft; continue; }
        o.imputedSqft += rest[r].sqft;
        o.ealUsd += (finest.ratioArea / finest.mappedSqft) * rest[r].valueUsd;
      }
      o.mappedSqft = classLevel.mappedSqft;
      o.ealRatio = classLevel.mappedSqft > 0 ? classLevel.ratioArea / classLevel.mappedSqft : null;
      o.probs50y = {};
      for (var f2 = 0; f2 < FAMILIES.length; f2++) o.probs50y[FAMILIES[f2]] = o.probArea[FAMILIES[f2]].map(function (p) { return classLevel.mappedSqft > 0 ? p / classLevel.mappedSqft : null; });
      delete o.probArea;
      var frac = cls.sqft > 0 ? cls.valueUsd / cls.sqft : 0;   // class value per square foot
      out.byOccupancy[occ] = o;
      t.count += cls.count; t.sqft += cls.sqft; t.valueUsd += cls.valueUsd;
      t.mappedValueUsd += o.mappedSqft * frac; t.imputedValueUsd += o.imputedSqft * frac; t.unmappedValueUsd += o.unmappedSqft * frac;
      t.ealUsd += o.ealUsd;
    }
    t.ealRatio = t.valueUsd > 0 ? t.ealUsd / t.valueUsd : null;
    out.total = t;
    return out;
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
    analyzeTypology: analyzeTypology,
    // capacity-spectrum method
    G_IN_PER_S2: G_IN_PER_S2,
    STANDARD_GAL: STANDARD_GAL,
    DEFAULT_ELASTIC_DAMPING_PCT: DEFAULT_ELASTIC_DAMPING_PCT,
    DEFAULT_TVD_SEC: DEFAULT_TVD_SEC,
    MAX_EFFECTIVE_DAMPING_PCT: MAX_EFFECTIVE_DAMPING_PCT,
    DURATION_SHORT_BELOW_YEARS: DURATION_SHORT_BELOW_YEARS,
    DURATION_MODERATE_BELOW_YEARS: DURATION_MODERATE_BELOW_YEARS,
    durationClass: durationClass,
    reductionA: reductionA,
    reductionV: reductionV,
    capacityCurve: capacityCurve,
    effectiveDamping: effectiveDamping,
    demandSpectrum: demandSpectrum,
    performancePoint: performancePoint,
    responseHazard: responseHazard,
    ratesFromResponse: ratesFromResponse,
    lognormal: lognormal,
    analyzeCapacitySpectrum: analyzeCapacitySpectrum,
    interpolateResponse: interpolateResponse,
    nonstructuralRates: nonstructuralRates,
    buildingLoss: buildingLoss,
    analyzeBuilding: analyzeBuilding,
    // building exposure -> Hazus classes -> portfolio loss
    SBT_SYSTEM: SBT_SYSTEM,
    SYSTEM_VARIANT: SYSTEM_VARIANT,
    SYSTEM_MATERIAL: SYSTEM_MATERIAL,
    GEOMETRY_HEIGHT: GEOMETRY_HEIGHT,
    variantFor: variantFor,
    schemeEra: schemeEra,
    schemeRow: schemeRow,
    mapExposureCell: mapExposureCell,
    ibcDesignLevel: ibcDesignLevel,
    BENCHMARK_LEVEL: BENCHMARK_LEVEL,
    designLevelFor: designLevelFor,
    portfolioLoss: portfolioLoss
  };
}));
