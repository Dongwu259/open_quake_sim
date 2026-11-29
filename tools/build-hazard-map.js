#!/usr/bin/env node
'use strict';
// =====================================================================
//  tools/build-hazard-map.js — regional PSHA hazard-map precompute (v7.2).
//
//  Computes PGA response at RP475 and RP2475 on a 0.25° lattice over each
//  region's bounds via the production engine (Physics.hazardCurve — the
//  SAME finite-rupture convention, branch trees and far gate as the PSHA
//  card), producing region-hazardmap-<rid>.json packs the map layer
//  lazily loads when the region activates. This is a DATA PRODUCT, not a
//  measurement: the engine computes it, the pack freezes it, the manifest
//  registers its sha256 — no tuning, no adoption decision.
//
//  Honest absence: lattice points whose RP inversion falls outside the
//  computed IM grid (far-ocean, effectively zero rate) freeze as null and
//  the map layer renders them blank. Vs30 comes from the region-vs30 grid
//  (Heath et al. 2020); nodata points fall back to the 600 m/s reference
//  (documented here, no per-point flag — the hazard map is a regional
//  overview, not a site-specific product).
//
//  Usage:
//    node tools/build-hazard-map.js --region=<rid> --write   (one region)
//    node tools/build-hazard-map.js --all --write            (six regions)
// =====================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Physics = require('../public/physics.js');

const ROOT = path.join(__dirname, '..');
const DEG = 0.25;
const REGIONS = ['california', 'italy', 'chile', 'taiwan', 'newzealand', 'ecuador'];

function load(p) { return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function buildRegion(rid) {
  const pack = load('public/geojson/region-' + rid + '.json');
  const model = load('public/geojson/psha-source-model-' + rid + '.json');
  const vs30Path = 'public/geojson/region-vs30-' + rid + '.json';
  const vs30 = fs.existsSync(path.join(ROOT, vs30Path)) ? load(vs30Path) : null;
  const [[latMin, lngMin], [latMax, lngMax]] = pack.bounds;
  const lat0 = Math.ceil(latMin / DEG) * DEG, lng0 = Math.ceil(lngMin / DEG) * DEG;
  const nx = Math.floor((lngMax - lng0) / DEG + 1e-9) + 1;
  const ny = Math.floor((latMax - lat0) / DEG + 1e-9) + 1;
  const rp475 = new Array(nx * ny).fill(null);
  const rp2500 = new Array(nx * ny).fill(null);
  let nNull = 0, nVs30Grid = 0;
  const t0 = Date.now();
  for (let j = 0; j < ny; j++) {
    const lat = +(lat0 + j * DEG).toFixed(6);
    for (let i = 0; i < nx; i++) {
      const lng = +(lng0 + i * DEG).toFixed(6);
      let vs = 600;
      if (vs30) {
        const s = Physics.regionVs30Sample(vs30, lat, lng);
        if (s != null && s > 0) { vs = s; nVs30Grid++; }
      }
      const hz = Physics.hazardCurve(model, { lat: lat, lng: lng, vs30: vs }, 'pga', { years: 50 });
      const a = Physics._pshaInvertCurve(hz.imLevels, hz.meanRate, 1 / 475);
      const b = Physics._pshaInvertCurve(hz.imLevels, hz.meanRate, 1 / 2475);
      const k = j * nx + i;
      if (a != null) rp475[k] = +a.toPrecision(6); else nNull++;
      if (b != null) rp2500[k] = +b.toPrecision(6);
    }
    process.stdout.write('\r  ' + rid + ' row ' + (j + 1) + '/' + ny + ' (' + Math.round((Date.now() - t0) / 1000) + 's)');
  }
  process.stdout.write('\n');
  const out = {
    schema: 'quake-sim-region-hazardmap-v1',
    region: rid,
    imt: 'pga',
    grid: { deg: DEG, lat0: lat0, lng0: lng0, nx: nx, ny: ny, bounds: pack.bounds },
    rp475: rp475,
    rp2500: rp2500,
    provenance: {
      engine: 'Physics.hazardCurve (finite-rupture convention, rupture-reach far gate)',
      vs30: vs30 ? vs30.provenance.label : 'reference 600 m/s (no regional grid)',
      vs30GridPoints: nVs30Grid,
      vs30Fallback: '600 m/s reference where the regional grid is nodata',
      modelSha256: sha256(fs.readFileSync(path.join(ROOT, 'public/geojson/psha-source-model-' + rid + '.json'))),
      nullPoints: nNull,
      note: 'Precomputed data product — deterministic re-derivation from the registered source model; null = RP inversion outside the IM grid (honest blank on the map).'
    }
  };
  const dst = path.join(ROOT, 'public/geojson/region-hazardmap-' + rid + '.json');
  fs.writeFileSync(dst, JSON.stringify(out));
  console.log('  wrote', path.basename(dst), (nx * ny) + ' pts, null ' + nNull + ', ' + Math.round((Date.now() - t0) / 1000) + 's, ' + Math.round(fs.statSync(dst).size / 1024) + 'KB');
}

const args = process.argv.slice(2);
const targets = args.includes('--all') ? REGIONS : [(args.find((a) => a.startsWith('--region=')) || '').split('=')[1]];
if (!targets[0] || !REGIONS.includes(targets[0])) {
  console.error('usage: node tools/build-hazard-map.js --region=<rid>|--all [--write]');
  process.exit(2);
}
for (const rid of targets) buildRegion(rid);
