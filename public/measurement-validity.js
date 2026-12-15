// =====================================================================
// MeasurementValidity — the measurability / uncertainty-budget model of
// the camera-measurement plan (section 9). Pure functions, UMD (browser
// global `MeasurementValidity`, module.exports for node tests).
//
// Given camera geometry (pixel pitch p, focal length f, distance R) and
// degradation parameters, compute the fixed error budget sigma_fix, the
// amplitude-proportional coefficient k_var, the validity function E(d),
// the minimum measurable peak displacement delta_min and the abstention
// decision (measurable iff E(d) >= 0, equivalently sigma_total(d) <= tau*d).
//
// Units: pixel pitch in micrometres, focal length in millimetres,
// distance in metres; theta_px = p/f (rad), GSD = theta_px * R * 1000
// (mm/px). All displacement / uncertainty results are millimetres.
// The three fixed error terms are pixel-referred (sigma_meas = sigma_sub_px
// * GSD; sigma_cam and sigma_oop are pixel residuals too): the plan's
// example table prints them in mm AT the example geometry (p=3.8 um,
// f=50 mm, R=40 m -> GSD 3.04 mm/px: 0.15 / 0.30 / 0.15 mm), and only
// this reading reproduces its sensitivity table when f and R vary.
//
// Frozen formulas (plan 9.1):
//   sigma_fix = sqrt(sigma_sub_px^2 + sigma_cam_px^2 + sigma_oop_px^2) * GSD
//   k_var     = sqrt(u_rel^2 + (2*pi*f_s*sigma_t)^2)
//   sigma_total(d) = sqrt(sigma_fix^2 + (k_var*d)^2)
//   E(d)      = 1 - sigma_total(d) / (tau*d)
//   measurable iff E(d) >= 0  (and tau > k_var; else never measurable)
//   delta_min = sigma_fix / sqrt(tau^2 - k_var^2), only when tau > k_var
// =====================================================================
var MeasurementValidity = (function () {
  'use strict';

  // Default parameter set = the plan's illustrative example (section 9.2).
  // sigmaCamPx / sigmaOopPx are the pixel-space values that print as
  // 0.30 mm / 0.15 mm at the example GSD of 3.04 mm/px.
  var DEFAULT_PARAMS = {
    pixelPitchUm: 3.8,
    focalLengthMm: 50,
    distanceM: 40,
    sigmaSubPx: 0.05,
    sigmaCamPx: 0.30 / 3.04,
    sigmaOopPx: 0.15 / 3.04,
    uRel: 0.03,
    fsHz: 2.0,
    sigmaTms: 2.0,
    tau: 0.25
  };

  function resolve(params) {
    var out = {};
    for (var k in DEFAULT_PARAMS) out[k] = DEFAULT_PARAMS[k];
    if (params) for (var k2 in params) if (params[k2] !== undefined) out[k2] = params[k2];
    return out;
  }

  /** Full error budget for one geometry / degradation parameter set. */
  function budget(params) {
    var p = resolve(params);
    var theta = (p.pixelPitchUm * 1e-6) / (p.focalLengthMm * 1e-3);
    var gsd = theta * p.distanceM * 1000;
    var sigmaFixPx = Math.sqrt(p.sigmaSubPx * p.sigmaSubPx + p.sigmaCamPx * p.sigmaCamPx + p.sigmaOopPx * p.sigmaOopPx);
    var sigmaFixMm = sigmaFixPx * gsd;
    var timingTerm = 2 * Math.PI * p.fsHz * (p.sigmaTms / 1000);
    var kVar = Math.sqrt(p.uRel * p.uRel + timingTerm * timingTerm);
    var feasible = p.tau > kVar;
    return {
      params: p,
      thetaPxRad: theta,
      gsdMmPerPx: gsd,
      sigmaSubPx: p.sigmaSubPx,
      sigmaCamPx: p.sigmaCamPx,
      sigmaOopPx: p.sigmaOopPx,
      sigmaMeasMm: p.sigmaSubPx * gsd,
      sigmaCamMm: p.sigmaCamPx * gsd,
      sigmaOopMm: p.sigmaOopPx * gsd,
      sigmaFixPx: sigmaFixPx,
      sigmaFixMm: sigmaFixMm,
      uRel: p.uRel,
      fsHz: p.fsHz,
      sigmaTms: p.sigmaTms,
      timingTerm: timingTerm,
      kVar: kVar,
      tau: p.tau,
      feasible: feasible,
      deltaMinMm: feasible ? sigmaFixMm / Math.sqrt(p.tau * p.tau - kVar * kVar) : null
    };
  }

  function asBudget(x) {
    return (x && x.gsdMmPerPx != null && x.sigmaFixMm != null) ? x : budget(x);
  }

  function sigmaTotalMm(dMm, params) {
    var b = asBudget(params);
    var d = Number(dMm);
    return Math.sqrt(b.sigmaFixMm * b.sigmaFixMm + b.kVar * b.kVar * d * d);
  }

  /** E(d) row: the validity value and the measurable verdict at amplitude d. */
  function validity(dMm, params) {
    var b = asBudget(params);
    var d = Number(dMm);
    var row = { dMm: d, sigmaTotalMm: b.sigmaFixMm, ratio: null, E: null, measurable: false };
    if (!(d > 0)) return row;
    var s = sigmaTotalMm(d, b);
    row.sigmaTotalMm = s;
    row.ratio = s / d;
    row.E = 1 - s / (b.tau * d);
    row.measurable = b.feasible && row.E >= 0;
    return row;
  }

  function table(dListMm, params) {
    var out = [];
    for (var i = 0; i < dListMm.length; i++) out.push(validity(dListMm[i], params));
    return out;
  }

  function deltaMinMm(params) {
    return budget(params).deltaMinMm;
  }

  /** Measurable / abstention decision with margin (mm) above delta_min. */
  function decision(dMm, params) {
    var b = asBudget(params);
    var v = validity(dMm, b);
    return {
      dMm: Number(dMm),
      measurable: v.measurable,
      E: v.E,
      sigmaTotalMm: v.sigmaTotalMm,
      ratio: v.ratio,
      deltaMinMm: b.deltaMinMm,
      marginMm: b.feasible ? Number(dMm) - b.deltaMinMm : null,
      feasible: b.feasible,
      reason: !b.feasible ? 'tau-not-above-kvar' : (v.measurable ? 'measurable' : 'below-delta-min')
    };
  }

  function sensitivityFocalDistance(params, focalLengthsMm, distancesM) {
    var rows = [];
    for (var i = 0; i < focalLengthsMm.length; i++) {
      var row = { focalLengthMm: focalLengthsMm[i], deltaMinMm: [] };
      for (var j = 0; j < distancesM.length; j++) {
        var p = resolve(params);
        p.focalLengthMm = focalLengthsMm[i];
        p.distanceM = distancesM[j];
        row.deltaMinMm.push(deltaMinMm(p));
      }
      rows.push(row);
    }
    return rows;
  }

  function sensitivityTau(params, taus) {
    var out = [];
    for (var i = 0; i < taus.length; i++) {
      var p = resolve(params);
      p.tau = taus[i];
      var b = budget(p);
      out.push({ tau: taus[i], feasible: b.feasible, deltaMinMm: b.deltaMinMm });
    }
    return out;
  }

  return {
    DEFAULT_PARAMS: DEFAULT_PARAMS,
    resolve: resolve,
    budget: budget,
    sigmaTotalMm: sigmaTotalMm,
    validity: validity,
    table: table,
    deltaMinMm: deltaMinMm,
    decision: decision,
    sensitivityFocalDistance: sensitivityFocalDistance,
    sensitivityTau: sensitivityTau
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = MeasurementValidity;
