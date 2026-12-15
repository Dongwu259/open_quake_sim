// =====================================================================
// SDOF — exact single-degree-of-freedom oscillator response for a
// sampled ground-motion record treated as piecewise linear between
// samples (Nigam & Jennings 1969, BSSA 59(2):909-922).
//
// Pure functions, UMD (browser global `SDOF`, module.exports for node).
//
// Model (u = displacement of the mass relative to the base, z = damping
// ratio, w = angular natural frequency = 2*pi/T):
//     u'' + 2*z*w*u' + w^2*u = -a_g(t)
// Between two record samples the ground acceleration is linear; on
// every interval the response is EXACT: the particular solution of the
// linear-forcing system is a linear polynomial and the homogeneous
// transition is the closed-form matrix exponential (underdamped /
// critical / overdamped branches). There is no numerical time-stepping
// error: subdividing a linear segment into sub-steps reproduces the
// state to floating-point rounding (tested).
//
// Units follow the repo convention (same as Physics.sdofResponseSpectrum):
// input acceleration in gal (1 gal = 1 cm/s^2 = 0.01 m/s^2); output
// Sd in metres (sdM), pseudo-velocity in cm/s, pseudo-spectral
// acceleration in gal, absolute acceleration peak in gal. 5%-damped
// PSA = w^2 * Sd.
//
// API:
//   SDOF.responseSpectrum(accGal, sampleRate, periodsSec, damping=0.05)
//     -> [{period, sdM, psvCms, psaGal, absoluteSaGal}, ...]
//     (row shape identical to Physics.sdofResponseSpectrum)
//   SDOF.responseSpectrumAt(accGal, sampleRate, periodSec, damping=0.05)
//     -> the single row
//   SDOF.history(accGal, sampleRate, periodSec, damping=0.05)
//     -> {period, damping, dt, dispCm:[...], accAbsGal:[...],
//         sdM, psvCms, psaGal, absoluteSaGal}
// =====================================================================
var SDOF = (function () {
  'use strict';

  var GAL_TO_MS2 = 0.01;   // 1 gal = 0.01 m/s^2

  /** Closed-form exp(A*h) for A = [[0,1],[-w^2,-2*z*w]] (all damping
   *  regimes; z=1 is the critical limit, z<1 the underdamped branch). */
  function fundamentalMatrix(omega, zeta, h) {
    var zw = zeta * omega;
    var w2 = omega * omega;
    if (zeta < 1 - 1e-12) {
      var p = omega * Math.sqrt(1 - zeta * zeta);
      var e = Math.exp(-zw * h);
      var s = Math.sin(p * h), c = Math.cos(p * h);
      var sp = s / p;
      return [e * (c + zw * sp), e * sp, -e * w2 * sp, e * (c - zw * sp)];
    }
    if (zeta <= 1 + 1e-12) {
      var e1 = Math.exp(-omega * h);
      return [e1 * (1 + omega * h), e1 * h, -e1 * w2 * h, e1 * (1 - omega * h)];
    }
    var q = omega * Math.sqrt(zeta * zeta - 1);
    var e2 = Math.exp(-zw * h);
    var ch = Math.cosh(q * h), sh = Math.sinh(q * h);
    var shq = sh / q;
    return [e2 * (ch + zw * shq), e2 * shq, -e2 * w2 * shq, e2 * (ch - zw * shq)];
  }

  /** Core exact integrator. Returns the sampled relative displacement (m),
   *  relative velocity (m/s), absolute acceleration (gal) and the peaks. */
  function integrate(accGal, sampleRate, periodSec, damping) {
    var n = accGal ? accGal.length : 0;
    if (!n || !(sampleRate > 0)) return null;
    var dt = 1 / sampleRate;
    var T = Math.max(1e-6, Number(periodSec) || 1);
    var zeta = damping == null ? 0.05 : Math.max(0, Number(damping));
    var omega = 2 * Math.PI / T;
    var w2 = omega * omega;
    var M = fundamentalMatrix(omega, zeta, dt);
    var m00 = M[0], m01 = M[1], m10 = M[2], m11 = M[3];

    var u = 0, v = 0;
    var dispM = new Array(n), velMs = new Array(n), accAbsGal = new Array(n);
    dispM[0] = 0; velMs[0] = 0; accAbsGal[0] = 0;
    var sd = 0, absSa = 0;
    var zd = Math.abs(u);
    if (zd > sd) sd = zd;

    for (var i = 0; i + 1 < n; i++) {
      var a0 = (Number(accGal[i]) || 0) * GAL_TO_MS2;
      var a1 = (Number(accGal[i + 1]) || 0) * GAL_TO_MS2;
      var slope = (a1 - a0) / dt;
      // particular solution of u'' + 2 z w u' + w^2 u = -(a0 + slope*t)
      var up0 = -(a0 - 2 * zeta * slope / omega) / w2;
      var vp0 = -slope / w2;
      var up1 = -(a1 - 2 * zeta * slope / omega) / w2;
      // homogeneous part: z(h) = exp(A h) z(0)
      var zu = u - up0, zv = v - vp0;
      var uNew = up1 + m00 * zu + m01 * zv;
      var vNew = vp0 + m10 * zu + m11 * zv;
      u = uNew; v = vNew;
      var aAbs = -(2 * zeta * omega * v + w2 * u);   // m/s^2, absolute
      dispM[i + 1] = u; velMs[i + 1] = v; accAbsGal[i + 1] = aAbs * 100;
      var au = Math.abs(u);
      if (au > sd) sd = au;
      var aa = Math.abs(aAbs * 100);
      if (aa > absSa) absSa = aa;
    }
    return {
      dt: dt, omega: omega, damping: zeta,
      dispM: dispM, velMs: velMs, accAbsGal: accAbsGal,
      sdM: sd, psvCms: omega * sd * 100, psaGal: w2 * sd * 100, absoluteSaGal: absSa
    };
  }

  function rowOf(period, r) {
    return {
      period: period, sdM: r.sdM, psvCms: r.psvCms,
      psaGal: r.psaGal, absoluteSaGal: r.absoluteSaGal
    };
  }

  /** 5%-damped (or `damping`) response spectrum by exact piecewise-linear
   *  integration — same row shape as Physics.sdofResponseSpectrum. */
  function responseSpectrum(accGal, sampleRate, periodsSec, damping) {
    var out = [];
    if (!accGal || !accGal.length || !(sampleRate > 0)) return out;
    periodsSec = periodsSec || [];
    var z = damping == null ? 0.05 : damping;
    for (var i = 0; i < periodsSec.length; i++) {
      var T = Math.max(1e-6, Number(periodsSec[i]) || 1);
      var r = integrate(accGal, sampleRate, T, z);
      out.push(rowOf(T, r));
    }
    return out;
  }

  function responseSpectrumAt(accGal, sampleRate, periodSec, damping) {
    if (!accGal || !accGal.length || !(sampleRate > 0)) return null;
    var T = Math.max(1e-6, Number(periodSec) || 1);
    return rowOf(T, integrate(accGal, sampleRate, T, damping == null ? 0.05 : damping));
  }

  /** Full response time history (the structural-response truth layer of
   *  the synthetic corpus): relative displacement in cm and absolute
   *  acceleration in gal, plus the peak summary. */
  function history(accGal, sampleRate, periodSec, damping) {
    if (!accGal || !accGal.length || !(sampleRate > 0)) return null;
    var T = Math.max(1e-6, Number(periodSec) || 1);
    var z = damping == null ? 0.05 : damping;
    var r = integrate(accGal, sampleRate, T, z);
    var n = accGal.length;
    var dispCm = new Array(n), accAbs = r.accAbsGal;
    for (var i = 0; i < n; i++) dispCm[i] = r.dispM[i] * 100;
    return {
      period: T, damping: z, dt: r.dt,
      dispCm: dispCm, accAbsGal: accAbs.slice(),
      sdM: r.sdM, psvCms: r.psvCms, psaGal: r.psaGal, absoluteSaGal: r.absoluteSaGal
    };
  }

  return {
    responseSpectrum: responseSpectrum,
    responseSpectrumAt: responseSpectrumAt,
    history: history
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SDOF;
