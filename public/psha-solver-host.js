// ================================================================
//  Earthquake Simulator Pro v7.2.1 — PSHA solver host
//
//  PshaSolverHost.run(model, site, rp, td, periods) -> Promise
//
//  Moves the PSHA card recipe (app.js `_pshaCompute`: hazardCurve /
//  hazardCurveTimeDependent + uhs + deaggregate, ~1 s per site on the
//  regional packs, 350 ms-debounced) off the main thread. Worker failure
//  permanently falls back to the synchronous in-process engine — identical
//  results, same physics.js code runs in both (ensemble-solver-host
//  precedent). The cache-hit / waiting-draw semantics live in app.js; this
//  host only owns the worker transport and the fallback compute.
//
//  PSHA_WORKER_V manually tracks psha-worker.js content (like
//  TSUNAMI_WORKER_V / ENSEMBLE_WORKER_V); the physics.js URL is taken from
//  the page's current ?v= marker so the worker and the main thread always
//  share one build. The source model travels in the run message as plain
//  JSON (all three payload shapes are structured-cloneable — locked in
//  tests/psha-solver-host.test.js).
// ================================================================
(function(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(function() { return require('./physics.js'); }, function() { return require('./psha-worker.js'); });
  } else {
    root.PshaSolverHost = factory(function() { return root.Physics; }, null);
  }
}(typeof self !== 'undefined' ? self : this, function(getPhysics, getWorkerCore) {
'use strict';

var PSHA_WORKER_V = '026eb8'; // sha1[:6] of psha-worker.js — locked by tests/worker-versions.test.js
var _worker = null;        // shared Worker instance
var _workerDead = false;   // permanent fallback after a failure
var _pending = {};         // id -> {resolve, reject}
var _nextId = 1;

// In-process fallback: the SAME recipe as PshaWorkerCore.compute (the test
// suite locks worker-core ≡ host-fallback ≡ direct Physics calls).
function compute(model, site, rp, td, periods) {
  var Physics = getPhysics();
  var hazard = td
    ? Physics.hazardCurveTimeDependent(model, site, 'pga', { horizonYears: 50 })
    : Physics.hazardCurve(model, site, 'pga', { years: 50 });
  var uhs = Physics.uhs(model, site, [rp], { periods: periods, timeDependent: td, years: 50 });
  var deagg = null;
  try {
    deagg = td
      ? Physics.deaggregate(model, site, 'pga', { returnPeriod: rp })
      : Physics.deaggregate(model, site, 'pga', {
          imTarget: Physics._pshaInvertCurve(hazard.imLevels, hazard.meanRate, 1 / rp),
          returnPeriod: rp
        });
  } catch (e) { deagg = null; }
  return { key: null, hazard: hazard, uhs: uhs, deagg: deagg, rp: rp, site: site, td: td };
}

function _physicsUrl() {
  // current content-hashed physics.js URL from the live DOM
  try {
    var els = document.querySelectorAll('script[src*="physics.js"]');
    for (var i = 0; i < els.length; i++) {
      var src = els[i].getAttribute('src') || '';
      if (src.indexOf('physics.js') >= 0) return src;
    }
  } catch (e) { /* no DOM (tests) */ }
  return 'physics.js';
}

function _killWorker(message) {
  _workerDead = true;
  _worker = null;
  var slots = _pending; _pending = {};
  for (var id in slots) slots[id].reject(new Error(message || 'psha worker unavailable'));
}

function _ensureWorker() {
  if (_workerDead || typeof Worker === 'undefined') return null;
  if (_worker) return _worker;
  try {
    var url = 'psha-worker.js?v=' + PSHA_WORKER_V +
      '&physics=' + encodeURIComponent(_physicsUrl()) +
      // v7.2.1 B3: the regional GMPE tables ride along from the page manifest
      '&gmpe=' + encodeURIComponent((typeof window !== 'undefined' && window.LAZY_SCRIPTS && window.LAZY_SCRIPTS.gmpeRegional) || '');
    _worker = new Worker(url);
    _worker.onmessage = function(ev) {
      var msg = ev.data || {};
      if (msg.type === 'error' && !msg.id) { _killWorker(msg.message); return; }
      var slot = _pending[msg.id];
      if (!slot) return;
      delete _pending[msg.id];
      if (msg.type === 'result') slot.resolve(msg.result);
      else slot.reject(new Error(msg.message || 'psha worker error'));
    };
    _worker.onerror = function(e) { _killWorker((e && e.message) || 'psha worker crash'); };
  } catch (e) {
    _workerDead = true; _worker = null;
    return null;
  }
  return _worker;
}

// Promise-based entry; resolves with the payload (key stamped from msg) or
// rejects — the caller (app.js) owns debounce/cache/waiting-draw semantics
// and falls back to the synchronous path on rejection.
function run(model, site, rp, td, periods, key) {
  var w = _ensureWorker();
  if (!w) return Promise.reject(new Error('worker unavailable'));
  var id = _nextId++;
  return new Promise(function(resolve, reject) {
    _pending[id] = { resolve: resolve, reject: reject };
    try {
      w.postMessage({ id: id, type: 'run', key: key, model: model, site: site, rp: rp, td: td, periods: periods });
    } catch (e) {
      delete _pending[id];
      reject(e);
    }
  });
}

function dispose() { _killWorker('disposed'); }

return {
  run: run,
  dispose: dispose,
  compute: compute,
  PSHA_WORKER_V: PSHA_WORKER_V,
  isWorkerDead: function() { return _workerDead; },
  // node/test seam: drive the worker core's message handler in-process
  _testRunViaCore: function(msg) {
    var core = getWorkerCore ? getWorkerCore() : require('./psha-worker.js');
    return new Promise(function(resolve, reject) {
      core.handle(msg, function(out) {
        if (out.type === 'result') resolve(out.result);
        else if (out.type === 'error') reject(new Error(out.message));
      });
    });
  }
};
}));
