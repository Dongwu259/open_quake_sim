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
    // TD/BPT curves carry honest NaN heads (pre-first-event conditional
    // probability) — NaN pairs are identical values, not divergence.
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
  if(!arrEq(viaCore.hazard.meanRate, direct.meanRate)){ var a=viaCore.hazard.meanRate,b=direct.meanRate; for(var i=0;i<Math.min(a.length,b.length);i++){ if(a[i]!==b[i]) break; } console.log('TD DIAG first div @'+i, a[i], b[i], '| lens', a.length, b.length, '| imLevels eq:', JSON.stringify(viaCore.hazard.imLevels)===JSON.stringify(direct.imLevels)); }
  console.log('TD CMP arrEq=', arrEq(viaCore.hazard.meanRate, direct.meanRate), 'objEq=', objEq(viaCore.hazard.meanRate, direct.meanRate), 'sameRef=', viaCore.hazard.meanRate===direct.meanRate, 'ctorA=', viaCore.hazard.meanRate.constructor && viaCore.hazard.meanRate.constructor.name);
  assert.ok(objEq(viaCore.hazard.meanRate, direct.meanRate), 'TD hazard meanRate');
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
