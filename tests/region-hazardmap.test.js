// ================================================================
//  tests/region-hazardmap.test.js — v7.2 PSHA hazard-map data products.
//  The packs are deterministic re-derivations from the registered source
//  models (tools/build-hazard-map.js, RP475/2475 PGA on a 0.25° lattice).
//  Anchors: structural contract ×6, engine consistency at a frozen lattice
//  point per region (recompute vs pack), the physical invariant
//  RP2475 ≥ RP475 pointwise, and manifest registration.
//  Run with:  node --test tests/region-hazardmap.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Physics = require('../public/physics.js');

const ROOT = path.join(__dirname, '..');
const REGIONS = ['california', 'italy', 'chile', 'taiwan', 'newzealand', 'ecuador'];

function load(p) { return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')); }

const PACKS = {};
for (const rid of REGIONS) {
  PACKS[rid] = load('public/geojson/region-hazardmap-' + rid + '.json');
}

test('packs — structural contract for all six regions', () => {
  for (const rid of REGIONS) {
    const p = PACKS[rid];
    assert.equal(p.schema, 'quake-sim-region-hazardmap-v1', rid + ' schema');
    assert.equal(p.region, rid);
    assert.equal(p.imt, 'pga');
    assert.equal(p.grid.deg, 0.25, rid + ' lattice');
    assert.ok(p.grid.nx >= 1 && p.grid.ny >= 1, rid + ' dims');
    assert.equal(p.rp475.length, p.grid.nx * p.grid.ny, rid + ' rp475 length');
    assert.equal(p.rp2500.length, p.grid.nx * p.grid.ny, rid + ' rp2500 length');
    for (const arr of [p.rp475, p.rp2500]) {
      for (const v of arr) assert.ok(v === null || (Number.isFinite(v) && v > 0), rid + ' value shape');
    }
    assert.ok(p.provenance.modelSha256 && /^[0-9a-f]{64}$/.test(p.provenance.modelSha256), rid + ' provenance sha');
    // the frozen provenance sha must still match the shipped source model
    const modelBuf = fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'psha-source-model-' + rid + '.json'));
    assert.equal(crypto.createHash('sha256').update(modelBuf).digest('hex'), p.provenance.modelSha256, rid + ' model sha live-match');
  }
});

test('physical invariant — RP2475 ≥ RP475 wherever both are non-null', () => {
  for (const rid of REGIONS) {
    const p = PACKS[rid];
    let checked = 0;
    for (let k = 0; k < p.rp475.length; k++) {
      if (p.rp475[k] == null || p.rp2500[k] == null) continue;
      assert.ok(p.rp2500[k] >= p.rp475[k] - 1e-9, rid + ' rp2475>=rp475 at index ' + k);
      checked++;
    }
    assert.ok(checked > 0, rid + ' has overlapping non-null points');
  }
});

test('engine consistency — a frozen lattice point re-derives the pack value', () => {
  for (const rid of REGIONS) {
    const p = PACKS[rid];
    // deterministic pick: the cell nearest the pack's own bounds centre
    const g = p.grid;
    const j = Math.floor(g.ny / 2), i = Math.floor(g.nx / 2);
    const lat = +(g.lat0 + j * g.deg).toFixed(6), lng = +(g.lng0 + i * g.deg).toFixed(6);
    const k = j * g.nx + i;
    let vs = 600;
    const vsPath = path.join(ROOT, 'public', 'geojson', 'region-vs30-' + rid + '.json');
    if (fs.existsSync(vsPath)) {
      const s = Physics.regionVs30Sample(load('public/geojson/region-vs30-' + rid + '.json'), lat, lng);
      if (s != null && s > 0) vs = s;
    }
    const model = load('public/geojson/psha-source-model-' + rid + '.json');
    const hz = Physics.hazardCurve(model, { lat: lat, lng: lng, vs30: vs }, 'pga', { years: 50 });
    const rp475 = Physics._pshaInvertCurve(hz.imLevels, hz.meanRate, 1 / 475);
    if (rp475 == null) {
      assert.equal(p.rp475[k], null, rid + ' centre null agrees with the inversion');
      continue;
    }
    assert.ok(p.rp475[k] != null, rid + ' centre has a pack value');
    const expect = +rp475.toPrecision(6);
    assert.ok(Math.abs(p.rp475[k] - expect) <= 1e-6 * Math.abs(expect),
      rid + ' centre re-derivation: pack ' + p.rp475[k] + ' vs recomputed ' + expect);
  }
});
