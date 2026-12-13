// ================================================================
//  Earthquake Simulator Pro v7.2.1 — PSHA solver worker driver
//
//  Moves the PSHA card's hazard/UHS/deaggregation recipe (the trio behind
//  app.js `_pshaCompute`, ~1 s per site on the regional packs) off the main
//  thread. The ENGINE is physics.js itself — this file is only a messaging
//  driver, exactly like tsunami-worker.js / ensemble-worker.js.
//
//  UMD shape:
//    - inside a classic Worker -> reads the physics.js URL from the query
//      string (?physics=physics.js%3Fv%3D...), importScripts it, installs
//      the message loop
//    - under node (require)    -> module.exports; tests drive
//      PshaWorkerCore.handle(msg, post) directly and compare against
//      PshaSolverHost's in-process fallback (same recipe, same engine)
//    - as a plain <script>     -> window.PshaWorkerCore (diagnostics)
//
//  ----------------------- MESSAGE PROTOCOL -----------------------
//  Main -> Worker:
//    {type:'boot', physicsUrl}                                        — first
//    {id, type:'run', key, model, site, rp, td, periods}              — one job
//      model is the plain-JSON PSHA source model (v1|v2|v3) the page loaded
//  Worker -> Main:
//    {type:'booted'}
//    {id, type:'result', result}   — result: {key, hazard, uhs, deagg, rp, site, td}
//    {id, type:'error', message}
//
//  The compute recipe here MUST stay identical to PshaSolverHost.compute
//  (the in-process fallback): hazardCurve vs hazardCurveTimeDependent by
//  `td`, uhs with the same periods/years, deaggregate with the Poisson path
//  reusing the hazard-curve IM target and the TD path deriving its own
//  stationary anchor. tests/psha-solver-host.test.js locks the identity.
// ================================================================
(function(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(function() { return require('./physics.js'); });
  } else {
    root.PshaWorkerCore = factory(function() { return root.Physics; });
  }
}(typeof self !== 'undefined' ? self : this, function(getPhysics) {
'use strict';

var Core = {
  booted: false,
  compute: function(model, site, rp, td, periods) {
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
  },
  handle: function(msg, post) {
    msg = msg || {};
    if (msg.type === 'boot') {
      this.booted = true;
      post({ type: 'booted' });
      return;
    }
    if (msg.type !== 'run') return;
    try {
      var result = this.compute(msg.model, msg.site, msg.rp, msg.td, msg.periods);
      result.key = msg.key;
      post({ id: msg.id, type: 'result', result: result });
    } catch (e) {
      post({ id: msg.id, type: 'error', message: String((e && e.message) || e) });
    }
  }
};

if (typeof importScripts === 'function' && typeof window === 'undefined' && typeof module === 'undefined') {
  // classic worker mode: locate physics.js from the query string, loop
  var qs = (self.location && self.location.search) || '';
  var m = qs.match(/[?&]physics=([^&]+)/);
  importScripts(m ? decodeURIComponent(m[1]) : 'physics.js');
  // v7.2.1 B3: the regional GMPE tables, when the page manifest has them
  var g = qs.match(/[?&]gmpe=([^&]+)/);
  if (g && decodeURIComponent(g[1])) importScripts(decodeURIComponent(g[1]));
  self.onmessage = function(ev) { Core.handle(ev.data, self.postMessage.bind(self)); };
}

return Core;
}));
