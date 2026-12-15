// ================================================================
//  tests/sdof-response.test.js — the exact SDOF oscillator module
//  (public/sdof.js, Nigam-Jennings 1969 piecewise-linear integration)
//  and the internal anchor tying the time-history response spectrum to
//  the repo's own PSHA hazardCurve/UHS spectrum route.
//
//  Pre-registered gates (written before the first measurement run):
//    A. closed-form step/ramp solutions — exact to 1e-12 m across the
//       underdamped / critical / overdamped branches;
//    B. linear-subdivision invariance of Sd/PSA — relative 1e-12 (exact
//       for the piecewise-linear convention); absolute Sa peak within
//       2e-3 (sampled-peak convention: finer sampling resolves a
//       slightly higher between-sample peak);
//    C. zero-period limit PSA(T->0)/PGA within 0.2% at T=0.002 s
//       (measured 0.02-0.09% across seeds);
//    D. agreement with the repo's existing Newmark implementation
//       (Physics.sdofResponseSpectrum): <=10% at T=0.1 s where its
//       O((dt/T)^2) error is largest, <=5% at 0.2 s, <=1% for T>=0.5 s;
//    E. UHS/hazardCurve consistency anchor: for the single-scenario
//       source model at the corpus cell (M6.0, Rrup 50 km, depth 10 km,
//       Vs30 400, rate 0.01/yr, forced single zhao2006 branch):
//         - Physics.uhs at RP=2/rate recovers the GMPE PGA and SA(T)
//           medians within 1.5% (the default 50-point IM grid's
//           log-linear inversion tolerance; measured <=0.5%);
//         - on a fine IM grid around the median, the hazard curve at
//           the GMPE median equals rate/2 within 1e-5 relative and the
//           inverted median is exact to 1e-4 relative;
//         - the time-history response spectrum of the median-scaled
//           waveform at T->0 (0.002 s) equals the UHS PGA anchor within
//           1% (measured 0.43%);
//         - the finite-period time-history PSA is NOT the GMPE SA: the
//           Brune carrier's spectral shape differs from the GMPE SA
//           shape. Frozen measured median ratios of a fixed 8-seed
//           ensemble at 0.2 / 0.5 / 1.0 s (0.761 / 0.997 / 1.938) name
//           the known gap instead of pretending to an equality.
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SDOF = require(path.join(ROOT, 'public', 'sdof.js'));
const Physics = require(path.join(ROOT, 'public', 'physics.js'));

function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

// closed-form step response (a_g = a for t >= 0, rest initial state)
function stepAnalytic(t, aGal, T, zeta) {
  const A = aGal * 0.01, w = 2 * Math.PI / T, w2 = w * w;
  if (zeta < 1 - 1e-12) {
    const s = Math.sqrt(1 - zeta * zeta), p = w * s, e = Math.exp(-zeta * w * t);
    const c = Math.cos(p * t), sn = Math.sin(p * t);
    return {
      u: -A / w2 * (1 - e * (c + zeta / s * sn)),
      v: -A / (w * s) * e * sn
    };
  }
  if (zeta <= 1 + 1e-12) {
    const e = Math.exp(-w * t);
    return { u: -A / w2 * (1 - e * (1 + w * t)), v: -A * t * e };
  }
  const q = w * Math.sqrt(zeta * zeta - 1), e = Math.exp(-zeta * w * t);
  const ch = Math.cosh(q * t), sh = Math.sinh(q * t);
  return {
    u: -A / w2 * (1 - e * (ch + zeta * w / q * sh)),
    v: -A / q * e * sh
  };
}

// closed-form linear-ramp response (a_g = a0 + slope*t, rest initial state)
function rampAnalyticU(t, a0Gal, slopeGalPerSec, T, zeta) {
  const a0 = a0Gal * 0.01, slope = slopeGalPerSec * 0.01;
  const w = 2 * Math.PI / T, w2 = w * w;
  const up = (tt) => -(a0 + slope * tt - 2 * zeta * slope / w) / w2;
  const vp = -slope / w2;
  const u0 = -up(0), v0 = -vp;
  let uh;
  if (zeta < 1 - 1e-12) {
    const s = Math.sqrt(1 - zeta * zeta), p = w * s, e = Math.exp(-zeta * w * t);
    const c = Math.cos(p * t), sn = Math.sin(p * t), sp = sn / p;
    uh = e * ((c + zeta * w * sp) * u0 + sp * v0);
  } else if (zeta <= 1 + 1e-12) {
    const e = Math.exp(-w * t);
    uh = e * ((1 + w * t) * u0 + t * v0);
  } else {
    const q = w * Math.sqrt(zeta * zeta - 1), e = Math.exp(-zeta * w * t);
    const ch = Math.cosh(q * t), sh = Math.sinh(q * t);
    uh = e * ((ch + zeta * w * sh / q) * u0 + (sh / q) * v0);
  }
  return up(t) + uh;
}

test('closed-form anchor: the step response is exact across all damping branches', () => {
  const T = 1.0, sr = 100, aGal = 100, n = 200;
  const acc = new Array(n).fill(aGal);
  const w = 2 * Math.PI / T;
  for (const zeta of [0, 0.05, 0.3, 1.0, 1.2]) {
    const h = SDOF.history(acc, sr, T, zeta);
    assert.equal(h.dispCm.length, n);
    assert.equal(h.dispCm[0], 0);
    assert.equal(h.accAbsGal[0], 0);
    for (let i = 0; i <= 150; i += 10) {
      const t = i / sr;
      const cf = stepAnalytic(t, aGal, T, zeta);
      assert.ok(Math.abs(h.dispCm[i] / 100 - cf.u) < 1e-12,
        `zeta=${zeta} i=${i} u err ${Math.abs(h.dispCm[i] / 100 - cf.u)}`);
      const aAbsGal = -(2 * zeta * w * cf.v + w * w * cf.u) * 100;
      assert.ok(Math.abs(h.accAbsGal[i] - aAbsGal) < 1e-8,
        `zeta=${zeta} i=${i} aAbs err ${Math.abs(h.accAbsGal[i] - aAbsGal)}`);
    }
  }
});

test('closed-form anchor: the linear-ramp response is exact', () => {
  const T = 0.8, sr = 100, a0 = 20, slope = 300, n = 150;
  const acc = [];
  for (let i = 0; i < n; i++) acc.push(a0 + slope * i / sr);
  const h = SDOF.history(acc, sr, T, 0.05);
  for (let i = 0; i <= 100; i += 10) {
    const t = i / sr;
    const cf = rampAnalyticU(t, a0, slope, T, 0.05);
    assert.ok(Math.abs(h.dispCm[i] / 100 - cf) < 1e-12,
      `i=${i} u err ${Math.abs(h.dispCm[i] / 100 - cf)}`);
  }
});

test('exactness for the piecewise-linear convention: linear subdivision is invariant', () => {
  const w = Physics.synthesizeWaveform(6.0, 50, 10, 1, 20, 50, 424242);
  let peak = 0;
  for (const s of w) peak = Math.max(peak, Math.abs(s.a));
  const acc = w.map((s) => s.a / peak * 50);
  const r1 = SDOF.responseSpectrumAt(acc, 50, 1.0, 0.05);
  // subdivide every interval into 4 linear sub-samples (same interpolant)
  const acc4 = [];
  for (let i = 0; i < acc.length - 1; i++) {
    for (let k = 0; k < 4; k++) acc4.push(acc[i] + (acc[i + 1] - acc[i]) * k / 4);
  }
  acc4.push(acc[acc.length - 1]);
  const r4 = SDOF.responseSpectrumAt(acc4, 200, 1.0, 0.05);
  assert.ok(Math.abs(r1.sdM - r4.sdM) / r1.sdM < 1e-12);
  assert.ok(Math.abs(r1.psaGal - r4.psaGal) / r1.psaGal < 1e-12);
  assert.ok(Math.abs(r1.absoluteSaGal - r4.absoluteSaGal) / r1.absoluteSaGal < 2e-3);
});

test('zero-period limit: PSA(T->0) tends to the record PGA', () => {
  const duration = 40;
  for (const seed of [1, 2, 3, 12345]) {
    const w = Physics.synthesizeWaveform(6.0, 50, 10, 1, duration, 100, seed);
    let peak = 0;
    for (const s of w) peak = Math.max(peak, Math.abs(s.a));
    const pga = 40;
    const acc = w.map((s) => s.a / peak * pga);
    const r = SDOF.responseSpectrumAt(acc, 100, 0.002, 0.05);
    const rel = Math.abs(r.psaGal / pga - 1);
    assert.ok(rel < 0.002, `seed=${seed} PSA(T=0.002)/PGA=${r.psaGal / pga}`);
  }
});

test('cross-check against the repo Newmark implementation (Physics.sdofResponseSpectrum)', () => {
  const w = Physics.synthesizeWaveform(6.0, 50, 10, 1, 20, 100, 12345);
  let peak = 0;
  for (const s of w) peak = Math.max(peak, Math.abs(s.a));
  const acc = w.map((s) => s.a / peak * 40);
  const periods = [0.1, 0.2, 0.5, 1.0, 2.0, 5.0];
  const gates = { 0.1: 0.10, 0.2: 0.05, 0.5: 0.01, 1.0: 0.01, 2.0: 0.01, 5.0: 0.01 };
  const nj = SDOF.responseSpectrum(acc, 100, periods, 0.05);
  const nm = Physics.sdofResponseSpectrum(acc, 100, periods, 0.05);
  for (let i = 0; i < periods.length; i++) {
    assert.equal(nj[i].period, periods[i]);
    assert.ok(Math.abs(nj[i].psaGal - nm[i].psaGal) / nj[i].psaGal <= gates[periods[i]],
      `T=${periods[i]} psa NJ=${nj[i].psaGal} NM=${nm[i].psaGal}`);
    assert.ok(Math.abs(nj[i].absoluteSaGal - nm[i].absoluteSaGal) / nj[i].absoluteSaGal <= gates[periods[i]],
      `T=${periods[i]} absSa NJ=${nj[i].absoluteSaGal} NM=${nm[i].absoluteSaGal}`);
  }
});

test('internal anchor: time-history response spectrum vs the engine hazardCurve/UHS route', () => {
  const SITE = { lat: 35.0, lng: 135.0, vs30: 400 };
  const M = 6.0, R = 50, DEPTH = 10, VS30 = 400, RATE = 0.01;
  // one scenario patch placed so Rrup = 50 km exactly (sqrt(h^2 + depth^2))
  const hKm = Math.sqrt(R * R - DEPTH * DEPTH);
  const kmPerDeg = Physics.EARTH_R * Math.PI / 180;
  const cosLat = Math.cos(35.0 * Math.PI / 180);
  const srcLat = SITE.lat, srcLng = SITE.lng + hKm / (kmPerDeg * cosLat);
  const model = {
    schema: 'quake-sim-psha-source-v1', mc: 5, mMin: 5,
    bValues: { crustal: 0.85, interplate: 1.1, intraslab: 1.1 },
    mMaxByClass: { crustal: 7.2, interplate: 7.8, intraslab: 7.8 },
    // force the single zhao2006 branch for pga too (the default Japan logic
    // tree mixes three PGA models while SA is already zhao-only)
    gmpeTree: {
      crustal: [{ model: 'zhao2006', weight: 1 }],
      interplate: [{ model: 'zhao2006', weight: 1 }],
      intraslab: [{ model: 'zhao2006', weight: 1 }]
    },
    cells: [],
    scenarios: [{
      sourceType: 'crustal', mw: M, lat: srcLat, lng: srcLng, depthKm: DEPTH,
      ratePerYear: RATE, patches: [[srcLat, srcLng, DEPTH]]
    }]
  };
  const medPGA = Physics.calcPGA(M, R, 'zhao2006', DEPTH, M, M, 'crustal', null, null, null, null, VS30, 0, 90);
  const u = Physics.uhs(model, SITE, [2 / RATE], { periods: ['0.20', '0.50', '1.00'] });
  assert.ok(Math.abs(u.pga['200'] / medPGA - 1) < 0.015,
    `uhs pga ${u.pga['200']} vs calcPGA ${medPGA}`);
  const branchMedians = [];
  for (let i = 0; i < u.periodsSec.length; i++) {
    const b = Physics._pshaBranchMotion('zhao2006', 'sa:' + u.periodsSec[i].toFixed(2),
      'crustal', M, R, DEPTH, VS30, 0);
    branchMedians.push(b.median);
    assert.ok(Math.abs(u.uhs['200'][i] / b.median - 1) < 0.015,
      `T=${u.periodsSec[i]} uhs ${u.uhs['200'][i]} vs branch ${b.median}`);
  }
  // fine IM grid around the 1.00 s median: hazard curve at the median == rate/2
  // and the inversion recovers the median exactly
  const b1 = Physics._pshaBranchMotion('zhao2006', 'sa:1.00', 'crustal', M, R, DEPTH, VS30, 0);
  const levels = [];
  for (let i = 0; i <= 60; i++) levels.push(+(b1.median * Math.pow(10, -0.3 + 0.6 * i / 60)).toPrecision(10));
  const hz = Physics.hazardCurve(model, SITE, 'sa:1.00', { imLevels: levels });
  assert.ok(Math.abs(hz.meanRate[30] / (RATE / 2) - 1) < 1e-5, 'hazard rate at median == rate/2');
  const inv = Physics._pshaInvertCurve(levels, hz.meanRate, RATE / 2);
  assert.ok(Math.abs(inv / b1.median - 1) < 1e-4, `fine inversion ${inv} vs ${b1.median}`);
  // time-history side: median-scaled waveform, zero-period PSA == UHS PGA anchor
  const duration = Math.min(Physics.physicalDuration(M, R, 10), 40);
  const wv = Physics.synthesizeWaveform(M, R, 10, 1.0, duration, 100, 20261215);
  let peak = 0;
  for (const s of wv) peak = Math.max(peak, Math.abs(s.a));
  const acc = wv.map((s) => s.a / peak * medPGA);
  const r0 = SDOF.responseSpectrumAt(acc, 100, 0.002, 0.05);
  assert.ok(Math.abs(r0.psaGal / u.pga['200'] - 1) < 0.01,
    `time-history PSA(T->0) ${r0.psaGal} vs UHS pga ${u.pga['200']}`);
  assert.ok(Math.abs(r0.psaGal / medPGA - 1) < 0.005,
    `time-history PSA(T->0) ${r0.psaGal} vs median PGA ${medPGA}`);
  // finite periods: measured spectral-shape gap (pre-registered NON-equality)
  const gapPeriods = [0.2, 0.5, 1.0];
  const frozen = [0.761, 0.997, 1.938];
  // draw convention = the engine's own: log10-sigma from getGmpSigma, applied
  // as median * 10^(sigmaLog10 * eps) = median * exp(sigmaLn * eps)
  const sigmaLn = Physics.getGmpSigma('zhao2006', 'crustal', 'pga', M) * Math.LN10;
  for (let pi = 0; pi < gapPeriods.length; pi++) {
    const p = gapPeriods[pi];
    const sa = branchMedians[pi];
    const vals = [];
    for (let k = 0; k < 8; k++) {
      const seed = 3000 + k;
      const eps = Physics.gaussRng(Physics.seededRng(seed));
      const target = medPGA * Math.exp(sigmaLn * eps);
      const wvK = Physics.synthesizeWaveform(M, R, 10, 1.0, duration, 100, seed);
      let pk = 0;
      for (const s of wvK) pk = Math.max(pk, Math.abs(s.a));
      const accK = wvK.map((s) => s.a / pk * target);
      vals.push(SDOF.responseSpectrumAt(accK, 100, p, 0.05).psaGal);
    }
    const ratio = median(vals) / sa;
    assert.ok(Math.abs(ratio - frozen[pi]) < 0.005,
      `T=${p} measured shape-gap ratio ${ratio} vs frozen ${frozen[pi]}`);
  }
  assert.ok(frozen[2] > 1.5, 'the 1.0 s carrier-vs-GMPE gap is a real non-equality');
});
