// ================================================================
//  PSHA far-gate extension (2026-11-29) — closes the registered known
//  boundary of the 2026-11-18 point-rupture convention batch
//  (tests/psha-point-rupture.test.js header, 范围外 list): the engine far
//  gate skipped cells on CENTRE distance (hd > maxDistKm), so a giant
//  rupture extending past maxDistKm from beyond the gate stayed excluded.
//  The gate now admits a cell when its rupture can reach inside maxDistKm:
//  skip iff hd − reach(mag) > maxDistKm, where reach = the farthest lattice
//  sub-centre offset + the sub-disc radius — the exact mirror of the
//  _pshaPointRuptures lattice arithmetic (Physics._pshaCellReachKm). The
//  gate metric moves from "centre horizontal distance" to "nearest rupture
//  horizontal distance" — same metric space, same threshold, purely
//  additive: in-gate cells (hd ≤ maxDistKm) short-circuit before any reach
//  computation and are provably untouched (hd − reach ≤ maxDistKm always
//  holds there). Applies to all four gate sites: hazardCurve cells,
//  hazardCurveTimeDependent background cells, deaggregate cells,
//  _pshaV3SourcesEach gridMfdSources (per-entry). characteristicSources
//  already gate on the actual patch distance; patch scenarios are
//  gate-free — both untouched (byte-frozen).
//
//  预登记 (frozen BEFORE the first post-change measurement run — i.e.
//  before this file's first execution): pre-change baseline captured
//  2026-11-29 into .cache/pr-baseline-fargate.json (4 production sites:
//  runtime + exact meanRate curves + RP anchors; 3 synthetic anchors) and
//  embedded below as FROZEN. Hypotheses:
//    H1 (band semantics exactness): engine hazardCurve == independent
//        re-derivation of the extended gate (in-gate full; band cells
//        (maxDistKm, maxDistKm+reach(mMax)] with a per-bin reach filter;
//        beyond excluded) to 1e-12, on a synthetic model mixing in-gate /
//        band / beyond / compact-edge regimes.
//    H2 (extension-only additivity): post-change production curves ≥ the
//        frozen pre-change curves at EVERY IM level (exact additivity in
//        real arithmetic — float-ULP tolerant); the two no-op synthetics
//        (compactMixed, giantFar) stay byte-identical; the giantBand
//        synthetic (pre-change all-zero) becomes strictly positive.
//    H3 (reach helper): K=1 reach == sqrt(A/π); lattice reach ==
//        sqrt(dyMax²+dxMax²)+rSub for hand-derived nL/nW; monotone
//        non-decreasing in magnitude per class; node-site lattice max
//        offset == reach − rSub (planar-vs-haversine ≤ 1 km).
//    H4 (runtime gate): absolute hazardCurve wall time ≤ 4 s per
//        production site on the dev machine — the operative gate per the
//        2026-11-18 amendment precedent; the relative multiplier is
//        disclosed as measured (运行门实测 disclosure section below, added
//        after the first run), NOT asserted in the chain (CI-portability:
//        wall-time asserts are runner-flaky).
//
//  生产影响方向预测 (preregistered, disclosed as measured — not a chain
//  gate): giant interplate band cells lift Santiago/Wellington most,
//  Tokyo possibly small, LA ≈ unchanged (v3 characteristic-source
//  dominated, crustal mMax moderate). Compact band cells (reach ≤ ~25 km
//  at M≤7.5) contribute only in the thin (500, 500+reach] ring.
//
//  重测臂 (post-change, official sides byte-unchanged): the convention-
//  batch machinery re-run with dated amendments inserted BEFORE each
//  re-run — jshis-decompose/-comparison, psha-attribution,
//  psha-capital-multigeo, nz-deagg-mode, usgs-nshm(-uhs/-attribute),
//  nw2-alias, nz-nshm, nz-epistemic-width, nz-chc-attribution,
//  nz-megathrust, jtrench-m9, region RP/UHS anchors, ucerf3-td LA,
//  ensemble fixture re-capture.
//
//  运行门实测披露 (first post-change run, 2026-11-29, dev machine):
//  band cells admitted per site (diagnostics nCellsUsed): tokyo 2704→3135
//  (+431), santiago 1835→2771 (+936), la 374→582 (+208), wellington
//  1327→1666 (+339). Wall time (pre-change baseline captured cold in
//  .cache/pr-baseline-fargate.json: 511/738/1046/435 ms; post-change warm
//  second call: 563/881/1104/501 ms — mixed cold/warm, not directly
//  comparable; both ≪ the 4 s absolute operative gate, relative 1.10×/
//  1.19×/1.06×/1.15× inside the 4× relative bound — no breach, no
//  amendment needed this time).
//
//  生产影响方向实测 (first post-change run — vs the preregistered
//  prediction): RP475 shifts santiago +0.104% / wellington +0.0005% /
//  tokyo & la invisible at 6 significant figures (40/40 and 37/40 IM
//  levels strictly up, magnitudes at ULP scale). Prediction outcome:
//  santiago-largest ✓, tokyo-small ✓, la≈unchanged ✓; wellington-largest
//  ✗ FALSIFIED — the Hikurangi giants already sit inside the 500 km gate
//  from Wellington's perspective, so the admitted band there is weak
//  Puysegur/far-north cells (+339 cells → +0.0005%). Frozen as measured.
//
//  重测结果: every report-frozen anchor held at its frozen precision
//  EXCEPT chile (RP475 493.6→494.1, RP2500 952.2→953.4, UHS
//  1137.8/617.8/279.5→1138.8/619.1/280.8 — the M9.5 giant band, re-frozen
//  with dated notes in tests/psha-region.test.js) and the Tokyo ensemble
//  fixture (ULP drift, re-captured with a dated note). Verdicts across all
//  14 re-run reports: unchanged (jshis H1✓/H2✗/H3✓, multigeo
//  MEASURED-NOT-ADOPTED, nz H2 4/12 / H3 3/12, USGS H1/H2/H3 PASS,
//  k≈0.44 story intact, megathrust closure 1.23497 identical).
// ================================================================
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Physics = require('../public/physics.js');

const FROZEN = {"sites":[{"id":"japan-tokyo","imLevels":[3,3.58,4.28,5.1,6.09,7.27,8.68,10.4,12.4,14.8,17.6,21.1,25.1,30,35.8,42.8,51,60.9,72.7,86.8,104,124,148,176,211,251,300,358,428,510,609,727,868,1040,1240,1480,1760,2110,2510,3000],"meanRate":[10.945152961870564,9.940751626214233,8.960640728573063,8.039654962140593,7.1543102219679495,6.321169067707208,5.540351460792326,4.799933516661299,4.134138567190113,3.5187077505674917,2.968691424288821,2.4488261349825495,2.0049525641254693,1.6038126068948901,1.260826233021219,0.9683591689911415,0.7318313968281974,0.5396072075045661,0.38990023332736357,0.27618742416261427,0.19074845397735538,0.13094454245306994,0.08841347931159256,0.05941601512323644,0.038680097923487936,0.025315238493850183,0.01614022135947427,0.010162503918261673,0.006248120437393395,0.0037957688524030415,0.0022387602874817964,0.0012878110934143494,0.0007199478159427681,0.00038573705970029867,0.0002036037823937664,0.00010354576423206114,0.00005161554216452274,0.000023985792144248696,0.000011095242570798305,0.000004830676437530318],"rp475":621.111,"rp2500":1029.12},{"id":"chile-santiago","imLevels":[3,3.58,4.28,5.1,6.09,7.27,8.68,10.4,12.4,14.8,17.6,21.1,25.1,30,35.8,42.8,51,60.9,72.7,86.8,104,124,148,176,211,251,300,358,428,510,609,727,868,1040,1240,1480,1760,2110,2510,3000],"meanRate":[4.6623480198047895,4.05975893910737,3.497355965395963,2.9938202212883014,2.5345890764664434,2.126713570517909,1.7677929092164322,1.4501425686272964,1.1848861145577414,0.958041360752926,0.7710252646969175,0.6084015725824501,0.4806036485477265,0.3738069610515477,0.2888117065104625,0.22059942526454085,0.16792190226647002,0.12633973270177468,0.0943039519123466,0.06977451065200244,0.05085375632233622,0.03704057984896324,0.026671157087301237,0.019145864842120313,0.013384201258185282,0.009396420416152301,0.006456507695719686,0.004396264144007204,0.002942346667189937,0.0019569373918871093,0.0012760627240667403,0.0008193177481186452,0.0005165913467124535,0.00031629914878726016,0.00019206848938152664,0.00011358776929571689,0.00006624675157512332,0.0000366249572943828,0.000020179361699174885,0.000010604787283725986],"rp475":494.234,"rp2500":953.801},{"id":"california-la","imLevels":[3,3.58,4.28,5.1,6.09,7.27,8.68,10.4,12.4,14.8,17.6,21.1,25.1,30,35.8,42.8,51,60.9,72.7,86.8,104,124,148,176,211,251,300,358,428,510,609,727,868,1040,1240,1480,1760,2110,2510,3000],"meanRate":[1.5909994607415372,1.4363873935305425,1.2898223757110565,1.1557974056203952,1.030280872428885,0.9151653849687753,0.8099804815510794,0.7126977956048018,0.6272446554820665,0.5498353463490402,0.4816841416898591,0.4177249224691168,0.362880099470779,0.312356740340537,0.2675105884064542,0.22698330096940567,0.1914894296189812,0.159569025781825,0.13145565714084212,0.10684062025750453,0.08514516152693648,0.06713293202515318,0.05188696973198943,0.0395364841245909,0.029089900147059256,0.021197494732693854,0.014933111620640935,0.010263235359080324,0.006805809916970668,0.004387623201850433,0.002699462508406936,0.0015858419683983918,0.0008839255216826281,0.0004595174412220996,0.00022906879309129405,0.00010689865956298293,0.00004763667518195075,0.000019115569743452333,0.0000074729998873243615,0.0000026620115332040163],"rp475":661.555,"rp2500":1077.1},{"id":"nz-wellington","imLevels":[3,3.58,4.28,5.1,6.09,7.27,8.68,10.4,12.4,14.8,17.6,21.1,25.1,30,35.8,42.8,51,60.9,72.7,86.8,104,124,148,176,211,251,300,358,428,510,609,727,868,1040,1240,1480,1760,2110,2510,3000],"meanRate":[0.8791325558294969,0.753298622332698,0.6394631983968302,0.5402286438948052,0.45174339461644347,0.3746469947804235,0.3079097350424861,0.2497045260104888,0.20174858005651847,0.161257887748099,0.1282962478125117,0.10000452693065524,0.0780673126623081,0.05998173505545395,0.045786536061128896,0.03455205356572866,0.02599544355322439,0.01933254528961362,0.014268070041035724,0.010441082013978047,0.007527147466661482,0.005426233026138605,0.003867598689493297,0.00274896219897914,0.0019014573839327437,0.0013206884310050435,0.0008965375265440759,0.0006021175458214068,0.00039645787524892007,0.0002587035391808996,0.00016487555323047462,0.00010305773699409277,0.00006299442699017217,0.00003721023233616261,0.000021733888963232294,0.000012315217607327382,0.000006865478478382849,0.0000036090081480033343,0.0000018895107958956992,9.397680951182221e-7],"rp475":200.689,"rp2500":426.376}],"synthetic":[{"name":"compactMixed","imLevels":[5,10,20,50,100,200,400,800],"meanRate":[0.018637376707052115,0.016100939887460898,0.010401764711544867,0.0030519907794888477,0.0007158881105972,0.00009992286318531939,0.000007244231503329968,2.442059097287094e-7]},{"name":"giantFar","imLevels":[5,10,20,50,100,200,400,800],"meanRate":[0,0,0,0,0,0,0,0]},{"name":"giantBand","imLevels":[5,10,20,50,100,200,400,800],"meanRate":[0,0,0,0,0,0,0,0]}]};

// 2026-11-29 CI amendment (disclosed before the re-push): the no-op anchors
// were first written as JSON.stringify byte equality — the same
// cross-libm 17th-digit trap fixed for the ensemble fixture on 2026-11-20
// (Linux runner vs Windows capture differ at ULP). The no-op contract is
// NUMERIC IDENTITY at 1e-12 relative — portable, and it still guards the
// real property (the extension contributes exactly nothing there).
function near(a, b) { return Math.abs(a - b) <= 1e-12 * Math.max(1e-300, Math.abs(b)); }
function arrEq(arr, frozen, label) {
  assert.ok(arr.length === frozen.length && arr.every((v, i) => near(v, frozen[i])), label);
}
const MAXD = 500; // engine default far gate (options.maxDistKm default)
const CLASSES = { crustal: 0.85, interplate: 1.1, intraslab: 1.1 };
const SITE_J = { lat: 35.68, lng: 139.76, vs30: 600 };
const IMS = [5, 10, 20, 50, 100, 200, 400, 800];

function baseModel(mMaxCrustal, mMaxInterplate) {
  return {
    schema: 'quake-sim-psha-source-v1', mc: 5.0, mMin: 5.0, grid: { deg: 0.25 },
    bValues: CLASSES, mMaxByClass: { crustal: mMaxCrustal, interplate: mMaxInterplate, intraslab: 7.8 },
    cells: [], scenarios: [],
  };
}

/** Independent re-derivation under the EXTENDED band semantics (own loop,
 *  engine helper only for distances/lattice). */
function bandRederive(model, site, imLevels) {
  const expect = new Array(imLevels.length).fill(0);
  for (const c of model.cells) {
    const hd = Physics.haversineDist(site.lat, site.lng, c.lat, c.lng);
    const b = model.bValues[c.srcType];
    const mMaxC = model.mMaxByClass[c.srcType];
    if (hd > MAXD && hd - Physics._pshaCellReachKm(model, c.lat, mMaxC, c.srcType) > MAXD) continue;
    for (let m = model.mMin; m <= mMaxC + 1e-9; m += 0.1) {
      const lam = c.rateMc * (Math.pow(10, -b * (m - model.mc)) - Math.pow(10, -b * (m + 0.1 - model.mc)));
      if (!(lam > 1e-9)) continue;
      const mm = Math.min(m + 0.05, mMaxC);
      if (hd > MAXD && hd - Physics._pshaCellReachKm(model, c.lat, mm, c.srcType) > MAXD) continue;
      Physics._pshaPointRuptures(model, site.lat, site.lng, c.lat, c.lng, c.depthKm, mm, c.srcType, (rup, share) => {
        for (const br of Physics.logicTreeBranches(c.srcType)) {
          const mo = Physics._pshaBranchMotion(br.model, 'pga', c.srcType, mm, rup, c.depthKm, site.vs30, Physics.PSHA_CLASS_RAKE[c.srcType]);
          if (!mo || !(mo.median > 0)) continue;
          for (let i = 0; i < imLevels.length; i++) {
            expect[i] += br.weight * lam * share * Physics.exceedanceProbability(mo.median, mo.sigmaLog10, imLevels[i]);
          }
        }
      });
    }
  }
  return expect;
}

/** OLD (pre-extension) semantics: plain centre gate — the "before" side. */
function oldRederive(model, site, imLevels) {
  const expect = new Array(imLevels.length).fill(0);
  for (const c of model.cells) {
    const hd = Physics.haversineDist(site.lat, site.lng, c.lat, c.lng);
    if (hd > MAXD) continue;
    const b = model.bValues[c.srcType];
    const mMaxC = model.mMaxByClass[c.srcType];
    for (let m = model.mMin; m <= mMaxC + 1e-9; m += 0.1) {
      const lam = c.rateMc * (Math.pow(10, -b * (m - model.mc)) - Math.pow(10, -b * (m + 0.1 - model.mc)));
      if (!(lam > 1e-9)) continue;
      const mm = Math.min(m + 0.05, mMaxC);
      Physics._pshaPointRuptures(model, site.lat, site.lng, c.lat, c.lng, c.depthKm, mm, c.srcType, (rup, share) => {
        for (const br of Physics.logicTreeBranches(c.srcType)) {
          const mo = Physics._pshaBranchMotion(br.model, 'pga', c.srcType, mm, rup, c.depthKm, site.vs30, Physics.PSHA_CLASS_RAKE[c.srcType]);
          if (!mo || !(mo.median > 0)) continue;
          for (let i = 0; i < imLevels.length; i++) {
            expect[i] += br.weight * lam * share * Physics.exceedanceProbability(mo.median, mo.sigmaLog10, imLevels[i]);
          }
        }
      });
    }
  }
  return expect;
}

test('H3 — reach helper: K=1 analytic, lattice mirror, monotone, node-site offset', () => {
  assert.ok(Physics._pshaCellReachKm, 'helper exported');
  // K=1: single full-area disc at the node — reach == sqrt(A/π)
  const d65 = Physics.faultDimensions(6.5, 'crustal');
  const got65 = Physics._pshaCellReachKm({ grid: { deg: 0.25 } }, 35.0, 6.5, 'crustal');
  assert.ok(Math.abs(got65 - Math.sqrt(d65.area / Math.PI)) < 1e-9, 'K=1 reach');
  // lattice mirror for M9.0 interplate at 35.68°: hand-derived K/nL/nW
  const d9 = Physics.faultDimensions(9.0, 'interplate');
  const ref = 0.25 * 0.25 * Physics.EARTH_R * Physics.EARTH_R * Math.pow(Math.PI / 180, 2) * Math.cos(35.68 * Math.PI / 180);
  const K = Math.max(1, Math.min(16, Math.ceil(d9.area / ref)));
  assert.equal(K, 16, 'M9.0 interplate at 0.25° caps at PSHA_SUBFAULT_MAX');
  const nL = Math.max(1, Math.ceil(Math.sqrt(K * d9.L / d9.W)));
  const nW = Math.max(1, Math.ceil(K / nL));
  assert.equal(nL, 8); assert.equal(nW, 2);
  const rSub = Math.sqrt(d9.area / (nL * nW * Math.PI));
  const dyMax = d9.L * (nL - 1) / (2 * nL), dxMax = d9.W * (nW - 1) / (2 * nW);
  const want = Math.sqrt(dyMax * dyMax + dxMax * dxMax) + rSub;
  const got = Physics._pshaCellReachKm({ grid: { deg: 0.25 } }, 35.68, 9.0, 'interplate');
  assert.ok(Math.abs(got - want) < 1e-9, got + ' vs ' + want);
  // node-site lattice consistency: max sub-centre offset == reach − rSub
  // (haversine hypotenuse vs planar — ≤ 1 km agreement at these offsets)
  const offs = [];
  Physics._pshaPointRuptures({ grid: { deg: 0.25 } }, 35.68, 139.76, 35.68, 139.76, 20, 9.0, 'interplate',
    (rup, share, sLat, sLng) => offs.push(Physics.haversineDist(35.68, 139.76, sLat, sLng)));
  assert.equal(offs.length, 16);
  offs.sort((a, b) => a - b);
  assert.ok(Math.abs(offs[offs.length - 1] - (got - rSub)) < 1.0,
    'max lattice offset ' + offs[offs.length - 1].toFixed(2) + ' vs reach−rSub ' + (got - rSub).toFixed(2));
  // monotone non-decreasing per class (crustal to 8.0, interface/intraslab to 9.5)
  for (const [cls, mTop] of [['crustal', 8.0], ['interplate', 9.5], ['intraslab', 9.5]]) {
    let prev = -1;
    for (let m = 5.0; m <= mTop + 1e-9; m += 0.1) {
      const r = Physics._pshaCellReachKm({ grid: { deg: 0.25 } }, 35.0, +m.toFixed(1), cls);
      assert.ok(r >= prev - 1e-9, 'reach monotone at M' + m.toFixed(1) + ' ' + cls + ': ' + r + ' < ' + prev);
      prev = r;
    }
  }
});

test('H1 — engine equals the band-semantics re-derivation on a mixed synthetic (1e-12)', () => {
  const model = baseModel(6.5, 9.0);
  // in-gate giant (~200 km), band giant (~618 km), beyond giant (~1015 km),
  // in-gate compact (~60 km), compact band-edge cells at ~505/~512 km
  model.cells = [
    { lat: 35.68, lng: 141.96, srcType: 'interplate', rateMc: 0.02, depthKm: 20 },
    { lat: 35.68, lng: 146.6, srcType: 'interplate', rateMc: 0.05, depthKm: 20 },
    { lat: 35.68, lng: 151.0, srcType: 'interplate', rateMc: 0.03, depthKm: 20 },
    { lat: 35.2, lng: 139.4, srcType: 'crustal', rateMc: 0.02, depthKm: 12 },
    { lat: 35.68, lng: 145.35, srcType: 'crustal', rateMc: 0.01, depthKm: 10 },
    { lat: 35.68, lng: 145.43, srcType: 'crustal', rateMc: 0.01, depthKm: 10 },
  ];
  const hz = Physics.hazardCurve(model, SITE_J, 'pga', { imLevels: IMS });
  const expectNew = bandRederive(model, SITE_J, IMS);
  const expectOld = oldRederive(model, SITE_J, IMS);
  for (let i = 0; i < IMS.length; i++) {
    const tol = 1e-12 * Math.max(1e-30, Math.abs(expectNew[i])) + 1e-18;
    assert.ok(Math.abs(hz.meanRate[i] - expectNew[i]) <= tol,
      'band semantics im=' + IMS[i] + ' engine=' + hz.meanRate[i].toExponential(6) + ' expect=' + expectNew[i].toExponential(6));
    assert.ok(hz.meanRate[i] >= expectOld[i] - tol, 'extension-only at im=' + IMS[i]);
  }
  assert.ok(expectNew.some((v, i) => v > expectOld[i] + 1e-18), 'strict increase somewhere (band cells admitted)');
});

test('H2-noop — compact/beyond-reach synthetics stay NUMERICALLY IDENTICAL (1e-12, portable) to the frozen pre-change curves', () => {
  assert.ok(FROZEN, 'frozen baseline embedded');
  for (const name of ['compactMixed', 'giantFar']) {
    const f = FROZEN.synthetic.find((s) => s.name === name);
    const model = name === 'compactMixed'
      ? Object.assign(baseModel(6.5, 6.5), {
          cells: [
            { lat: 35.2, lng: 139.4, srcType: 'crustal', rateMc: 0.02, depthKm: 12 },
            { lat: 39.0, lng: 139.76, srcType: 'crustal', rateMc: 0.01, depthKm: 10 },
            { lat: 35.68, lng: 145.76, srcType: 'crustal', rateMc: 0.008, depthKm: 10 },
          ] })
      : Object.assign(baseModel(7.2, 9.0), {
          cells: [{ lat: 35.68, lng: 151.0, srcType: 'interplate', rateMc: 0.05, depthKm: 20 }] });
    const hz = Physics.hazardCurve(model, SITE_J, 'pga', { imLevels: f.imLevels });
    arrEq(hz.meanRate, f.meanRate, name + ' numerically identical at 1e-12 (extension no-op)');
  }
});

test('H2-band — the giant band synthetic flips from all-zero to strictly positive (curve + TD + deagg)', () => {
  const f = FROZEN.synthetic.find((s) => s.name === 'giantBand');
  assert.ok(f.meanRate.every((v) => v === 0), 'frozen pre-change curve is all-zero (centre gate excluded)');
  const model = baseModel(7.2, 9.0);
  model.cells = [{ lat: 35.68, lng: 146.6, srcType: 'interplate', rateMc: 0.05, depthKm: 20 }];
  const hz = Physics.hazardCurve(model, SITE_J, 'pga', { imLevels: f.imLevels });
  assert.ok(hz.meanRate.some((v) => v > 0), 'band cell admitted by the extended gate');
  // TD background path (second gate site)
  const td = Physics.hazardCurveTimeDependent(model, SITE_J, 'pga', { imLevels: f.imLevels, horizonYears: 50 });
  assert.ok(td.meanRate.some((v) => v > 0), 'TD background admits the band cell');
  // deaggregate path (third gate site) — direct imTarget avoids RP inversion nulls
  const dg = Physics.deaggregate(model, SITE_J, 'pga', { imTarget: 20 });
  assert.ok(dg && dg.totalRate > 0, 'deagg admits the band cell');
  assert.ok(dg.bins.some((b) => b.srcType === 'interplate'), 'interplate bins present');
});

test('H2-additivity — production curves ≥ frozen pre-change curves at every IM level', () => {
  assert.ok(FROZEN, 'frozen baseline embedded');
  const loaders = {
    'japan-tokyo': () => require('../public/geojson/psha-source-model.json'),
    'chile-santiago': () => require('../public/geojson/psha-source-model-chile.json'),
    'california-la': () => require('../public/geojson/psha-source-model-california.json'),
    'nz-wellington': () => require('../public/geojson/psha-source-model-newzealand.json'),
  };
  const summary = [];
  for (const s of FROZEN.sites) {
    const model = loaders[s.id]();
    const site = { lat: { 'japan-tokyo': 35.68, 'chile-santiago': -33.45, 'california-la': 34.05, 'nz-wellington': -41.29 }[s.id],
      lng: { 'japan-tokyo': 139.76, 'chile-santiago': -70.67, 'california-la': -118.24, 'nz-wellington': 174.78 }[s.id],
      vs30: s.id === 'california-la' ? 400 : (s.id === 'nz-wellington' ? 750 : 600) };
    const hz = Physics.hazardCurve(model, site, 'pga', { imLevels: s.imLevels });
    for (let i = 0; i < s.imLevels.length; i++) {
      const tol = 1e-12 * Math.max(1e-30, Math.abs(s.meanRate[i])) + 1e-18;
      assert.ok(hz.meanRate[i] >= s.meanRate[i] - tol,
        s.id + ' im=' + s.imLevels[i] + ' post=' + hz.meanRate[i].toExponential(6) + ' pre=' + s.meanRate[i].toExponential(6));
    }
    const nUp = s.imLevels.filter((_, i) => hz.meanRate[i] > s.meanRate[i] + 0).length;
    const rp475 = Physics._pshaInvertCurve(hz.imLevels, hz.meanRate, 1 / 475);
    const rp2500 = Physics._pshaInvertCurve(hz.imLevels, hz.meanRate, 1 / 2500);
    summary.push({ id: s.id, levelsUp: nUp, rp475: rp475 != null ? +rp475.toPrecision(6) : null, rp2500: rp2500 != null ? +rp2500.toPrecision(6) : null });
  }
  // disclosed as measured (prediction: santiago/wellington > tokyo > la≈0)
  console.log('[far-gate measured shifts]', JSON.stringify(summary));
});

test('H1-v3 — gridMfdSources per-entry band gate (admitted + excluded entries, 1e-12)', () => {
  const model = baseModel(7.2, 9.0);
  model.gridMfdSources = [
    // band node: the 8.9 entry reaches inside (admitted); the 6.0 entry
    // (reach ≈ 10 km) stays excluded (618 − 10 > 500)
    { lat: 35.68, lng: 146.6, srcType: 'interplate', depthKm: 20,
      mfd: [[8.9, 1e-4], [6.0, 1e-3]] },
    // in-gate node: both entries admitted (unchanged)
    { lat: 35.68, lng: 141.96, srcType: 'interplate', depthKm: 20,
      mfd: [[8.9, 2e-4], [6.0, 2e-3]] },
  ];
  const hz = Physics.hazardCurve(model, SITE_J, 'pga', { imLevels: IMS });
  // independent re-derivation with the per-entry gate
  const expect = new Array(IMS.length).fill(0);
  for (const n of model.gridMfdSources) {
    const hd = Physics.haversineDist(SITE_J.lat, SITE_J.lng, n.lat, n.lng);
    const mMaxNode = Math.max.apply(null, n.mfd.map((e) => e[0]));
    if (hd > MAXD && hd - Physics._pshaCellReachKm(model, n.lat, mMaxNode, n.srcType) > MAXD) continue;
    for (const [mag, rate] of n.mfd) {
      if (hd > MAXD && hd - Physics._pshaCellReachKm(model, n.lat, mag, n.srcType) > MAXD) continue;
      Physics._pshaPointRuptures(model, SITE_J.lat, SITE_J.lng, n.lat, n.lng, n.depthKm, mag, n.srcType, (rup, share) => {
        for (const br of Physics.logicTreeBranches(n.srcType)) {
          const mo = Physics._pshaBranchMotion(br.model, 'pga', n.srcType, mag, rup, n.depthKm, SITE_J.vs30, Physics.PSHA_CLASS_RAKE[n.srcType]);
          if (!mo || !(mo.median > 0)) continue;
          for (let i = 0; i < IMS.length; i++) {
            expect[i] += br.weight * rate * share * Physics.exceedanceProbability(mo.median, mo.sigmaLog10, IMS[i]);
          }
        }
      });
    }
  }
  for (let i = 0; i < IMS.length; i++) {
    const tol = 1e-12 * Math.max(1e-30, Math.abs(expect[i])) + 1e-18;
    assert.ok(Math.abs(hz.meanRate[i] - expect[i]) <= tol,
      'v3 band semantics im=' + IMS[i] + ' engine=' + hz.meanRate[i].toExponential(6) + ' expect=' + expect[i].toExponential(6));
  }
  assert.ok(hz.meanRate.some((v) => v > 0), 'band node M8.9 entry contributes');
});
