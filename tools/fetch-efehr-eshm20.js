#!/usr/bin/env node
'use strict';
// tools/fetch-efehr-eshm20.js — fetch official ESHM20 (2020 European Seismic
// Hazard Model) mean hazard curves from the public EFEHR services API for the
// preregistered Italy comparison (tools/scorecard-efehr-italy.js).
//
// Data channel (2026-12-03): https://efehr-services.ethz.ch/hazard/api
//   GET /v1/models?lon&lat                       -> [{id:81, name:ESHM20}]
//   GET /v1/curves/imts?modelid&lat&lon          -> PGA, SA[0.05s]..SA[5.00s]
//   GET /v1/curves/soiltypes?modelid&lat&lon&imt -> rock_vs30_800ms-1 (sole)
//   GET /v1/curves?lon&lat&modelid&imt&soiltype&aggregationtype
//       -> {curves:[{points:[{iml,poe}...]}]}     (aggregationlevel omitted =
//          service default mean — verified in the smoke call, 25 points)
// Discovery path (honest): the historical viewer host efehrappsrvr.ethz.ch
// times out from this network (3 retried batches, NOT-OPENED since 2026-11-16);
// the app moved to efehr-portal.ethz.ch/hazard/ (Vite SPA, Shoelace) whose
// bundle pins the services API base. Host reachable over plain node https;
// no API key (public service). Data CC BY 4.0 — cite Danciu et al. (2021)
// EFEHR Technical Report 001, DOI 10.12686/a15.
//
// Official hazard is defined at REFERENCE ROCK Vs30 = 800 m/s (soiltype
// rock_vs30_800ms-1) — NOT the 600 m/s used by Kororaa or the 760 m/s BC
// class of USGS NSHM. The comparison scorecard therefore evaluates OUR side
// at vs30 800 for a like-for-like gate.
//
// Preregistered site set (frozen BEFORE the first scoring run, 2026-12-03) —
// six cities spanning the Italian hazard space, including the region-pack
// anchor city:
//   ROME     41.9028, 12.4964  capital, pack anchor, Apennine backdrop
//   MILAN    45.4642,   9.1900 Po-plain north, low-hazard arm
//   NAPLES   40.8518,  14.2681 Campania high-hazard arm
//   PALERMO  38.1157,  13.3615 western Sicily
//   CATANIA  37.5079,  15.0830 eastern Sicily (Etna frame)
//   CAGLIARI 39.2238,   9.1217 Sardinia, intermediate-low
// IMTs: PGA + SA[1.00s] (same pair as the NZ NSHM comparison).
//
// UNIT VERIFICATION (2026-12-03, disclosed before the first completed
// scoring run): the curves-API IML unit is m/s^2, NOT g — verified against
// the service's own WMS legend for hazard_pga_475yr (bands 5e-5..0.5 g: the
// g-interpretation would put NAPLES RP475 at 1.97 g = beyond the legend's
// top band over a metropolitan area, absurd; the m/s^2 interpretation puts
// NAPLES at 0.201 g and MILAN at 0.044 g, matching the map bands, and the
// NAPLES curve floor at 0.306 g / RP1097 matches the map's 0.30-0.325 band
// for RP2500). gal conversion: iml * 101.9716 (= 980.665 / 9.80665).
//
// Output: tools/data/efehr/eshm20-curves.json (raw points + provenance).
// Re-running overwrites the frozen file only via --write. Courtesy 2 s
// spacing between service calls.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'efehr', 'eshm20-curves.json');
const API = 'https://efehr-services.ethz.ch/hazard/api';
const MODEL_EXPECT_NAME = 'ESHM20';
const SOILTYPE = 'rock_vs30_800ms-1';
const AGGREGATION = 'arithmetic';

const SITES = [
  { code: 'ROME', name: 'Rome', lat: 41.9028, lng: 12.4964 },
  { code: 'MILAN', name: 'Milan', lat: 45.4642, lng: 9.19 },
  { code: 'NAPLES', name: 'Naples', lat: 40.8518, lng: 14.2681 },
  { code: 'PALERMO', name: 'Palermo', lat: 38.1157, lng: 13.3615 },
  { code: 'CATANIA', name: 'Catania', lat: 37.5079, lng: 15.083 },
  { code: 'CAGLIARI', name: 'Cagliari', lat: 39.2238, lng: 9.1217 },
];
const IMTS = ['PGA', 'SA[1.00s]'];

function httpGetJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = require('https').request(url, { timeout: timeoutMs, headers: { 'User-Agent': 'quake-sim-research-fetch (public data)' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' ' + url)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(new Error('bad JSON from ' + url + ': ' + e.message)); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout ' + url)); });
    req.on('error', reject);
    req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // verify the model list at the first site (id + expected name)
  const models = await httpGetJson(`${API}/v1/models?lon=${SITES[0].lng}&lat=${SITES[0].lat}`, 30000);
  const model = (models.models || []).find((m) => String(m.name).includes(MODEL_EXPECT_NAME));
  if (!model) throw new Error('ESHM20 model not found: ' + JSON.stringify(models).slice(0, 300));
  const modelid = model.id;
  console.log('model', modelid, model.name);

  const curves = [];
  for (const site of SITES) {
    for (const imt of IMTS) {
      const url = `${API}/v1/curves?lon=${site.lng}&lat=${site.lat}&modelid=${modelid}` +
        `&imt=${encodeURIComponent(imt)}&soiltype=${encodeURIComponent(SOILTYPE)}` +
        `&aggregationtype=${AGGREGATION}`;
      const data = await httpGetJson(url, 60000);
      const c = (data.curves || [])[0];
      if (!c || !Array.isArray(c.points) || !c.points.length) {
        throw new Error('empty curve ' + site.code + ' ' + imt + ' — ' + JSON.stringify(data).slice(0, 200));
      }
      // sanity: points sorted by iml ascending, poe non-increasing
      for (let i = 0; i < c.points.length; i++) {
        const p = c.points[i];
        if (!(p.iml > 0) || !isFinite(p.poe) || p.poe < 0) throw new Error('bad point ' + site.code + ' ' + imt + ' #' + i);
        if (i && p.iml <= c.points[i - 1].iml) throw new Error('iml not ascending ' + site.code + ' ' + imt + ' #' + i);
        if (i && p.poe > c.points[i - 1].poe + 1e-12) throw new Error('poe not non-increasing ' + site.code + ' ' + imt + ' #' + i);
      }
      curves.push({ site: site.code, imt, points: c.points });
      console.log(site.code, imt, c.points.length, 'points');
      await sleep(2000);
    }
  }

  const out = {
    schema: 'quake-sim-efehr-eshm20-curves-v1',
    endpoint: API,
    hazardModel: { id: modelid, name: model.name, citation: 'Danciu et al. (2021) EFEHR Technical Report 001, DOI 10.12686/a15' },
    soiltype: SOILTYPE,
    vs30: 800,
    imlUnit: 'm/s^2 (verified 2026-12-03 against the service WMS legend — see tool header)',
    aggregate: AGGREGATION,
    aggregationLevel: 'service default (mean) — aggregationlevel param omitted',
    license: 'CC BY 4.0 (EFEHR data access policy)',
    fetchedAt: new Date().toISOString().slice(0, 10),
    requestedSites: SITES,
    imts: IMTS,
    curves,
  };
  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
    console.log('wrote ' + OUT);
  } else {
    console.log('dry run — pass --write to freeze');
  }
  console.log('fingerprint sha256[0:12] =', crypto.createHash('sha256').update(JSON.stringify(curves)).digest('hex').slice(0, 12));
}

main().catch((e) => { console.error('FETCH FAILED:', e.message); process.exit(1); });
