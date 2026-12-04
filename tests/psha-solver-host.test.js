// ================================================================
//  PSHA solver worker/host — identity + protocol locks (v7.2.1 batch B2).
//  The PSHA card compute moved off the main thread: PshaWorkerCore (worker
//  driver) and PshaSolverHost.compute (in-process fallback) MUST stay the
//  same recipe as the direct Physics calls app.js used to make inline.
//  These locks keep the three surfaces identical and the payloads
//  structured-cloneable (worker postMessage safety).
//  Run with:  node --test tests/psha-solver-host.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Physics = require('../public/physics.js');
const PshaWorkerCore = require('../public/psha-worker.js');
const PshaSolverHost = require('../public/psha-solver-host.js');

const MODEL = require('../public/geojson/psha-source-model.json');
const SITE = { lat: 35.68, lng: 139.76, vs30: 600 };
const PERIODS = ['0.10', '1.00'];
const RP = 475;

function near(a, b) { return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)); }
function arrEq(x, y) {
  if (!Array.isArray(x) || !Array.isArray(y)) return false;
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    // The TD curve's low-IM head is Infinity: the 50-year exceedance
    // probability rounds to 1, so the equivalent annual rate -ln(1-P)/T
    // leaves float range (physics.js maps p>=1 to Infinity by design).
    // A JSON compare cannot see this at all (Infinity and NaN both
    // stringify to 'null'); a tolerance compare must treat equal
    // non-finite pairs as identical.
    if (x[i] === y[i]) continue;                       // covers ±Infinity
    if (Number.isNaN(x[i]) && Number.isNaN(y[i])) continue;
    if (!near(x[i], y[i])) return false;
  }
  return true;
}
// uhs.uhs is keyed by RP string ("475": [...]) — deep-compare by JSON
function objEq(x, y) { return JSON.stringify(x) === JSON.stringify(y); }

test('protocol: boot answers booted, unknown ops are ignored', () => {
  let out = null;
  PshaWorkerCore.handle({ type: 'boot' }, (m) => { out = m; });
  assert.deepEqual(out, { type: 'booted' });
  out = null;
  PshaWorkerCore.handle({ type: 'nonsense' }, (m) => { out = m; });
  assert.equal(out, null);
});

test('identity: worker-core result ≡ direct Physics recipe (Poisson path)', async () => {
  const viaCore = await PshaSolverHost._testRunViaCore({
    type: 'run', id: 1, key: 'k1', model: MODEL, site: SITE, rp: RP, td: false, periods: PERIODS,
  });
  const hazard = Physics.hazardCurve(MODEL, SITE, 'pga', { years: 50 });
  const uhs = Physics.uhs(MODEL, SITE, [RP], { periods: PERIODS, timeDependent: false, years: 50 });
  const deagg = Physics.deaggregate(MODEL, SITE, 'pga', {
    imTarget: Physics._pshaInvertCurve(hazard.imLevels, hazard.meanRate, 1 / RP),
    returnPeriod: RP,
  });
  assert.equal(viaCore.key, 'k1');
  assert.ok(arrEq(viaCore.hazard.imLevels, hazard.imLevels), 'hazard imLevels');
  assert.ok(arrEq(viaCore.hazard.meanRate, hazard.meanRate), 'hazard meanRate');
  assert.ok(objEq(viaCore.uhs.uhs, uhs.uhs), 'uhs values');
  assert.ok(near(viaCore.deagg.totalRate, deagg.totalRate), 'deagg totalRate');
  assert.ok(objEq(viaCore.deagg.mean, deagg.mean), 'deagg mean');
});

test('identity: host in-process fallback ≡ worker core (same recipe contract)', async () => {
  const viaCore = await PshaSolverHost._testRunViaCore({
    type: 'run', id: 2, key: 'k2', model: MODEL, site: SITE, rp: RP, td: false, periods: PERIODS,
  });
  const viaHost = PshaSolverHost.compute(MODEL, SITE, RP, false, PERIODS);
  assert.ok(arrEq(viaCore.hazard.imLevels, viaHost.hazard.imLevels), 'hazard');
  assert.ok(objEq(viaCore.uhs.uhs, viaHost.uhs.uhs), 'uhs');
  assert.ok(near(viaCore.deagg.totalRate, viaHost.deagg.totalRate), 'deagg');
});

test('identity: TD path routes hazardCurveTimeDependent and deagg still lands', async () => {
  const viaCore = await PshaSolverHost._testRunViaCore({
    type: 'run', id: 3, key: 'k3', model: MODEL, site: SITE, rp: RP, td: true, periods: PERIODS,
  });
  const direct = Physics.hazardCurveTimeDependent(MODEL, SITE, 'pga', { horizonYears: 50 });
  // Non-finite-aware compare: the TD curve's Infinity head must pair up
  // index-for-index, and the finite tail must match to tolerance. The
  // shipped Japan model at Tokyo overflows the first 17 of 40 PGA levels —
  // locked here so the head stays honest overflow (never NaN, never clamped).
  const head = direct.meanRate.filter((v) => v === Infinity).length;
  assert.equal(head, 17, 'TD head overflow count (frozen)');
  assert.ok(direct.meanRate.every((v) => !Number.isNaN(v)), 'TD curve carries no NaN');
  assert.ok(arrEq(viaCore.hazard.meanRate, direct.meanRate), 'TD hazard meanRate');
  assert.ok(arrEq(viaCore.hazard.imLevels, direct.imLevels), 'TD hazard imLevels');
  assert.ok(viaCore.deagg && viaCore.deagg.totalRate > 0, 'TD deagg derives its own anchor');
  assert.equal(viaCore.td, true);
});

test('payloads are structured-cloneable (worker postMessage safety)', () => {
  const payload = PshaSolverHost.compute(MODEL, SITE, RP, false, PERIODS);
  const clone = structuredClone(payload);
  assert.ok(arrEq(clone.hazard.imLevels, payload.hazard.imLevels));
  assert.ok(objEq(clone.uhs.uhs, payload.uhs.uhs));
  assert.ok(near(clone.deagg.totalRate, payload.deagg.totalRate));
});

test('run-key round trip: core stamps msg.key onto the result', async () => {
  const viaCore = await PshaSolverHost._testRunViaCore({
    type: 'run', id: 4, key: 'jp|35.000|137.000|475|600', model: MODEL, site: SITE, rp: RP, td: false, periods: PERIODS,
  });
  assert.equal(viaCore.key, 'jp|35.000|137.000|475|600');
});

test('Infinity head: inversion stays finite (no NaN bracket) and finite curves are untouched', () => {
  // Bracket whose upper endpoint overflows (target between the head and the
  // first finite rate): log(Infinity) used to make the fraction NaN.
  const iml = [3, 10, 30, 61, 200, 1000];
  const head = [Infinity, Infinity, Infinity, 0.57, 0.05, 0.004];
  // A target above the first finite rate cannot be resolved by an overflowed
  // head: honest null (was NaN — truthy-looking poison in numeric paths).
  assert.equal(Physics._pshaInvertCurve(iml, head, 0.6), null, 'target between head and first finite rate');
  assert.equal(Physics._pshaInvertCurve(iml, head, 5), null, 'target above the whole computable head');
  // Below the head the curve resolves normally.
  const inside = Physics._pshaInvertCurve(iml, head, 0.01);
  assert.ok(Number.isFinite(inside) && inside > 200 && inside < 1000, 'finite tail still inverts');
  // Regression: an all-finite bracket is the exact log-linear interpolation.
  const fin = [2, 1, 0.5, 0.1, 0.01];
  const t = 0.25;
  const expect = Math.pow(10, Math.log10(30) + (Math.log(0.5) - Math.log(t)) / (Math.log(0.5) - Math.log(0.1)) * (Math.log10(61) - Math.log10(30)));
  assert.equal(+Physics._pshaInvertCurve(iml, fin, t).toPrecision(12), +expect.toPrecision(12));
  // Out-of-range semantics unchanged on the far tail (and the pre-fix NaN
  // difference above the head is covered above).
  assert.equal(Physics._pshaInvertCurve(iml, head, 0.001), null);
});

test('wiring: the hazard chart anchors its axis on the first FINITE rate, never meanRate[0]', () => {
  // Source contract for the draw fix (the chart is canvas code, exercised
  // in the browser): the old `var maxRate = hz.meanRate[0]` anchor made
  // rateTop infinite under the TD curve and flattened the curve.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public/app.js'), 'utf8');
  const fn = src.slice(src.indexOf('function drawPshaHazard()'), src.indexOf('function drawPshaUhs()'));
  assert.ok(fn.length > 500, 'drawPshaHazard slice found');
  assert.ok(/isFinite\(hz\.meanRate\[mi\]\) && hz\.meanRate\[mi\] > 0\) \{ maxRate = hz\.meanRate\[mi\]; break; \}/.test(fn),
    'axis anchor scans for the first finite positive rate');
  assert.ok(!/var maxRate = hz\.meanRate\[0\]/.test(fn), 'no meanRate[0] axis anchor');
  assert.ok(/function ratePlottable\(i\) \{ return isFinite\(hz\.meanRate\[i\]\) && hz\.meanRate\[i\] > 0; \}/.test(fn),
    'curve points are filtered on finiteness');
});
