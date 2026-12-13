#!/usr/bin/env node
'use strict';
// tools/build-exposure-california.js — v7.2.1 C3 follow-up (3): BUILDING
// EXPOSURE of the five pilot counties of the loss pilots, from the USACE
// National Structure Inventory 2022 (NSI), plus the Hazus general-building-
// stock scheme tables that turn "occupancy + height + era" into specific
// building types.
//
// Nothing here is typed by hand. Every count, floor area and value is a
// server-side aggregate returned by the NSI feature service; no structure
// record is transferred. The hosted service ignores group-by statistics and
// kills a query after about 55 seconds, so the cross-tabulation is built
// from conditional sums in small requests, each narrowed first by the
// county's bounding envelope (the spatial index) and then exactly by the
// census-block FIPS prefix. A count and its floor area travel in ONE
// statistic: SUM(2^32 + FLOOR(sqft)) is an exact integer sum below 2^53 for
// up to two million structures, so the count is the quotient and the floor
// area the remainder (whole square feet per structure).
//
// CORRECTION (2026-12-13): the layer does NOT ignore group-by statistics —
// the probes behind that sentence were at fault. With the county envelope one
// grouped query returns a whole cross-tabulation; the v2 builder
// (tools/build-exposure-california-v2.js) uses it. This file is kept as the
// provenance of the frozen v1 exposure (and its "ignored" verdict as a
// recorded dead end); its own output also misses the year cells of 32 San
// Diego and 33 Los Angeles combinations ABOVE the split threshold (pass 2 of
// those two counties was planned from an incomplete pass 1), see the
// post-run correction in the v1 scorecard header.
//
//   node tools/build-exposure-california.js --fetch [--county 06037]
//       two passes; every raw response is journaled under
//       .cache/nsi-fetch/<county>/<request>.json and reused on restart.
//         pass 1  county totals, and per occupancy class: wall material
//                 (count, floor area, value) and material x geometry
//                 (count, floor area)
//         pass 2  year-built split of every material x geometry combination
//                 that carries at least YEAR_SPLIT_MIN_SHARE of the county's
//                 floor area (count and floor area per year bin; smaller
//                 combinations are not split)
//   node tools/build-exposure-california.js --scheme <dir>
//       pin the West-Coast scheme tables (IN-CORE pyincore-data CSV
//       transcription of the Hazus GBS occupancy-to-building-type
//       distributions) into .cache/nsi-fetch/scheme.json.
//   node tools/build-exposure-california.js --write
//       assemble public/geojson/exposure-california-nsi.json from the journal.
//
// What is aggregated (the facts; every mapping to Hazus classes is done by
// the engine at compute time, never stored):
//   county (cbfips prefix) x occupancy class (28 Hazus classes; NSI refines
//   RES1 and RES3 into subtypes, matched by prefix) x wall material (NSI
//   bldgtype W / M / C / S / H) x geometry (see GEOMETRY) x year-built bin
//   (NSI med_yr_blt, the CENSUS-TRACT median year built — not the year of
//   the structure).
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const JOURNAL = path.join(ROOT, '.cache', 'nsi-fetch');
const OUT = path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json');
const AREAS_PATH = path.join(ROOT, 'public', 'geojson', 'region-areas-california.json');
const CSM_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-csm.json');

const SERVICE_URL = 'https://services.arcgis.com/BLN4oKB0N1YSgvY8/arcgis/rest/services/National_Structure_Inventory_2022_USACE/FeatureServer';
const LAYER_URL = SERVICE_URL + '/0';
const ITEM_URL = 'https://www.arcgis.com/sharing/rest/content/items/ae3dcb0fe38e4d3287ab9233a9d35c3e';
const PACK = 4294967296;           // 2^32: count x 2^32 + floor area, exact in a double below 2^53
const MAX_STATISTICS = 40;         // per request: 0.15-0.9 s per statistic plus a 5-27 s scan; queries are killed after about 55 s
const YEAR_SPLIT_MIN_SHARE = 0.002; // of the county floor area

// The five pilot sites of the loss scorecards, one county each; smallest
// first. Labels and envelopes come from the app's own county file.
const COUNTIES = ['06019', '06067', '06075', '06073', '06037'];

const MATERIALS = ['W', 'M', 'C', 'S', 'H'];
const GEOMETRY = {
  // wood, up to 2 stories: Hazus Table 5-1 splits W1 (<= 5,000 sq ft) from W2,
  // and Table 5-5 splits W1 itself at 1,500 sq ft (conventional / engineered)
  w1conv: 'num_story<=2 AND sqft<=1500',
  w1eng: 'num_story<=2 AND sqft>1500 AND sqft<=5000',
  le2gt5000: 'num_story<=2 AND sqft>5000',
  le2null: 'num_story<=2 AND sqft IS NULL',
  le2: 'num_story<=2',
  s3: 'num_story>2 AND num_story<=3',
  s4_7: 'num_story>3 AND num_story<=7',
  s8p: 'num_story>7'
};
const GEOMETRY_OF = {
  W: ['w1conv', 'w1eng', 'le2gt5000', 'le2null', 's3', 's4_7', 's8p'],
  M: ['le2', 's3', 's4_7', 's8p'], C: ['le2', 's3', 's4_7', 's8p'], S: ['le2', 's3', 's4_7', 's8p'], H: ['le2', 's3', 's4_7', 's8p']
};
// Union of the scheme eras (pre-1950 / 1950-1970 / post-1970) with the
// California benchmark years of the Hazus Inventory Technical Manual Table
// 5-23 (pre-1940 Pre-Code, 1941-1975 Low-Code, 1976-1994 Moderate-Code,
// 1995-2000 High-Code); 2003 and later is the IBC-era bin of the pilot.
const YEAR_BINS = {
  lt1940: 'med_yr_blt<1940',
  y1940_1950: 'med_yr_blt>=1940 AND med_yr_blt<=1950',
  y1951_1970: 'med_yr_blt>=1951 AND med_yr_blt<=1970',
  y1971_1975: 'med_yr_blt>=1971 AND med_yr_blt<=1975',
  y1976_1994: 'med_yr_blt>=1976 AND med_yr_blt<=1994',
  y1995_2002: 'med_yr_blt>=1995 AND med_yr_blt<=2002',
  y2003p: 'med_yr_blt>=2003'
};
const YEAR_KEYS = Object.keys(YEAR_BINS);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countyWhere = (fips) => `cbfips LIKE '${fips}%'`;
/** '|' (and '~' and '.') are refused inside statistic field names with a misleading "'where' parameter is invalid"; '__' separates the parts on the wire and in the journal. */
const K = (name) => name.split('|').join('__');
/** Count and floor area of one packed statistic. */
function unpack(packed) {
  if (packed == null) return { count: 0, sqft: 0 };
  const count = Math.floor(packed / PACK);
  return { count, sqft: packed - count * PACK };
}

/** Occupancy classes = the keys of the pinned repair-cost tables. */
function occupancyClasses() {
  const csm = JSON.parse(fs.readFileSync(CSM_PATH, 'utf8'));
  return Object.keys(csm.repairCostRatioPct.structural).map((id) => ({
    id,
    sql: id === 'RES1' ? "occtype LIKE 'RES1%'" : id === 'RES3A-F' ? "occtype LIKE 'RES3%'" : `occtype='${id}'`
  }));
}

/**
 * A county envelope split into an n x n grid of rectangles (the service kills
 * a query after about 55 s; the two largest counties do not fit, so their
 * requests run per shard and the journal merges the parts by summing). The
 * split lines can in principle double-count a structure lying exactly on
 * one — the preregistered partition check of the scorecard guards that.
 */
function countyShards(envelope, n) {
  const [xmin, ymin, xmax, ymax] = envelope.split(',').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    out.push([xmin + (xmax - xmin) * i / n, ymin + (ymax - ymin) * j / n, xmin + (xmax - xmin) * (i + 1) / n, ymin + (ymax - ymin) * (j + 1) / n]
      .map((v) => +v.toPrecision(8)).join(','));
  }
  return out;
}

/** County label and bounding envelope (WGS84 "xmin,ymin,xmax,ymax") from the app's county file. */
function countyGeometry() {
  const areas = JSON.parse(fs.readFileSync(AREAS_PATH, 'utf8'));
  const out = {};
  for (const f of areas.areas.features) {
    let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9;
    (function walk(c) {
      if (typeof c[0] === 'number') { xmin = Math.min(xmin, c[0]); xmax = Math.max(xmax, c[0]); ymin = Math.min(ymin, c[1]); ymax = Math.max(ymax, c[1]); }
      else c.forEach(walk);
    })(f.geometry.coordinates);
    out[f.properties.fips] = { label: f.properties.name, envelope: [xmin, ymin, xmax, ymax].map((v) => +v.toPrecision(7)).join(',') };
  }
  return out;
}

// ------------------------------------------------------------------
//  Requests
// ------------------------------------------------------------------
/**
 * A statistic spec is [kind, name, condition]:
 *   pack   count and floor area of the condition (one packed SUM)
 *   value  depreciated structure value of the condition
 *   count  number of records (of the condition, or of the whole selection)
 *   sqft   floor area of the whole selection
 */
function statisticsFor(specs) {
  return specs.map(([kind, outName, cond]) => {
    if (kind === 'pack') return { statisticType: 'sum', onStatisticField: `CASE WHEN ${cond} THEN ${PACK} + FLOOR(COALESCE(sqft, 0)) END`, outStatisticFieldName: K(outName) };
    if (kind === 'value') return { statisticType: 'sum', onStatisticField: `CASE WHEN ${cond} THEN val_struct END`, outStatisticFieldName: K(outName) };
    if (kind === 'count') return { statisticType: 'count', onStatisticField: cond ? `CASE WHEN ${cond} THEN 1 END` : '*', outStatisticFieldName: K(outName) };
    if (kind === 'sqft') return { statisticType: 'sum', onStatisticField: 'sqft', outStatisticFieldName: K(outName) };
    if (kind === 'usd') return { statisticType: 'sum', onStatisticField: 'val_struct', outStatisticFieldName: K(outName) };
    throw new Error('unknown statistic kind ' + kind);
  });
}
function chunks(items, max) { const out = []; for (let i = 0; i < items.length; i += max) out.push(items.slice(i, i + max)); return out; }
const flat = (a) => a.reduce((x, y) => x.concat(y), []);

/** Pass 1: county totals plus material and material x geometry for every occupancy class. */
function passOne(fips) {
  const classes = occupancyClasses();
  const where = countyWhere(fips);
  const countyTotals = [['count', 'county_count', null], ['sqft', 'county_sqft', null], ['usd', 'county_value', null],
    ...MATERIALS.map((m) => ['count', 'mat_' + m + '_count', `bldgtype='${m}'`]), ['count', 'mat_null_count', 'bldgtype IS NULL']];
  const classTotals = flat(classes.map((c) => [['pack', c.id + '__pack', c.sql], ['value', c.id + '__value', c.sql]]));
  const out = [];
  // the whole-county request is the slowest on the service: it carries the nine county figures alone
  out.push({ name: 'totals|0', where, stats: statisticsFor(countyTotals) });
  for (const part of chunks(classes, 14)) out.push({ name: 'totals|' + out.length, where, stats: statisticsFor(flat(part.map((c) => [['pack', c.id + '__pack', c.sql], ['value', c.id + '__value', c.sql]]))) });
  classes.forEach((k, index) => {
    const specs = flat(MATERIALS.map((m) => [
      ['pack', `${k.id}|${m}|pack`, `${k.sql} AND bldgtype='${m}'`],
      ['value', `${k.id}|${m}|value`, `${k.sql} AND bldgtype='${m}'`],
      ...GEOMETRY_OF[m].map((g) => ['pack', `${k.id}|${m}|${g}|pack`, `${k.sql} AND bldgtype='${m}' AND (${GEOMETRY[g]})`])
    ]));
    out.push({ name: 'pass1|' + index, where, stats: statisticsFor(specs) });
  });
  for (const r of out) if (r.stats.length > MAX_STATISTICS) throw new Error(r.name + ': ' + r.stats.length + ' statistics');
  return out;
}

/**
 * Merged attributes of the journaled totals and pass-1 responses of a
 * county. Sharded requests carry an @s<row>-<col> suffix per part; the parts
 * of one request are summed attribute-wise.
 */
function passOneAttributes(fips) {
  const dir = path.join(JOURNAL, fips);
  const parts = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const m = /^(totals|totals~\d+|pass1~\d+)(?:@s\d+-\d+)?\.json$/.exec(name);
    if (!m) continue;
    Object.assign(parts[m[1]] = parts[m[1]] || {}, JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).features[0].attributes);
  }
  const attrs = {};
  for (const base in parts) for (const k in parts[base]) attrs[k] = (attrs[k] || 0) + parts[base][k];
  return attrs;
}

/** Pass 2: year-built split of the material x geometry combinations above the share threshold. */
function passTwo(fips) {
  const a = passOneAttributes(fips);
  if (!(a.county_sqft > 0)) throw new Error(fips + ': pass 1 is not journaled');
  const plan = [];
  let split = 0;
  const skipped = [];
  for (const k of occupancyClasses()) {
    const combos = [];
    for (const m of MATERIALS) for (const g of GEOMETRY_OF[m]) {
      const area = unpack(a[K(`${k.id}|${m}|${g}|pack`)]).sqft;
      if (!(area > 0)) continue;
      if (area >= YEAR_SPLIT_MIN_SHARE * a.county_sqft) combos.push([m, g]); else skipped.push(`${k.id}|${m}|${g}`);
    }
    split += combos.length;
    for (const part of chunks(combos, Math.floor(MAX_STATISTICS / YEAR_KEYS.length))) {
      plan.push({ name: `pass2|${k.id}|${plan.length}`, where: countyWhere(fips), stats: statisticsFor(flat(part.map(([m, g]) => YEAR_KEYS.map((y) =>
        ['pack', `${k.id}|${m}|${g}|${y}|pack`, `${k.sql} AND bldgtype='${m}' AND (${GEOMETRY[g]}) AND (${YEAR_BINS[y]})`])))) });
    }
  }
  return { plan, split, skipped };
}

// ------------------------------------------------------------------
//  HTTP (POST form; one request at a time per process)
// ------------------------------------------------------------------
function postForm(url, body, timeoutMs) {
  const data = new URLSearchParams(body).toString();
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = https.request({ host: u.host, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data), 'User-Agent': 'quake_sim exposure builder (research; aggregate statistics only)' }, timeout: timeoutMs || 280000 },
      (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) })); });
    req.on('error', (e) => resolve({ error: e.code }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.end(data);
  });
}
function getJson(url) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = https.request({ host: u.host, path: u.pathname + u.search, method: 'GET', headers: { 'User-Agent': 'quake_sim exposure builder (research)' }, timeout: 60000 },
      (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) })); });
    req.on('error', (e) => resolve({ error: e.code }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.end();
  });
}

/** '|' is not a file-name character on Windows. */
function journalFile(name) { return name.replace(/\|/g, '~') + '.json'; }

async function runRequest(fips, envelope, req, shard) {
  const dir = path.join(JOURNAL, fips);
  fs.mkdirSync(dir, { recursive: true });
  const label = shard ? req.name + '@' + shard[0] : req.name;
  const file = path.join(dir, journalFile(label));
  if (fs.existsSync(file)) return;
  const body = { where: req.where, outStatistics: JSON.stringify(req.stats), f: 'json', geometry: shard ? shard[1] : envelope, geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' };
  const t0 = Date.now();
  for (let attempt = 1; attempt <= 10; attempt++) {
    const r = await postForm(LAYER_URL + '/query', body);
    const text = r.body ? r.body.toString('utf8') : '';
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    const attrs = json && !json.error && json.features && json.features.length === 1 ? json.features[0].attributes : null;
    if (r.status === 200 && attrs && Object.keys(attrs).length === req.stats.length) {
      fs.writeFileSync(file, r.body);
      console.error(`${fips} ${label}: ${req.stats.length} statistics in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await sleep(1500);
      return;
    }
    console.error(`${fips} ${label}: attempt ${attempt} failed (HTTP ${r.status} ${r.error || ''} ${json && json.error ? JSON.stringify(json.error).slice(0, 120) : text.slice(0, 100)})`);
    await sleep(Math.min(120000, 20000 * attempt));
  }
  throw new Error(fips + ' ' + label + ': giving up after 10 attempts');
}

async function fetchAll(onlyCounty, shardCount, partSpec, argvPhase) {
  fs.mkdirSync(JOURNAL, { recursive: true });
  for (const name of ['layer', 'item']) {
    const file = path.join(JOURNAL, name + '.json');
    if (fs.existsSync(file)) continue;
    const r = await getJson(name === 'layer' ? LAYER_URL + '?f=json' : ITEM_URL + '?f=json');
    if (r.status !== 200) throw new Error(name + ' metadata: HTTP ' + r.status + ' ' + (r.error || ''));
    fs.writeFileSync(file, r.body);
  }
  const geometry = countyGeometry();
  for (const fips of onlyCounty ? [onlyCounty] : COUNTIES) {
    // an older unsharded journal stays valid: any partless pass-1 file marks the county done unsharded
    const countyDir = path.join(JOURNAL, fips);
    const unsharded = shardCount <= 1 || (fs.existsSync(countyDir) && fs.readdirSync(countyDir).some((n) => /^pass1~\d+\.json$/.test(n)));
    const shards = unsharded ? [null] : countyShards(geometry[fips].envelope, shardCount).map((e, i) => ['s' + Math.floor(i / shardCount) + '-' + (i % shardCount), e]);
    // --part i:n runs only the pairs of one residue class: parallel processes share the journal.
    // passTwo needs the COMPLETE pass 1, so the two phases are separate invocations:
    //   --pass1  stage 1 (--part parallel over the requests x shards)
    //   --pass2  stage 2, after every stage-1 process has exited
    const phase = argvPhase;   // undefined = both phases sequentially (single process)
    const runPairs = async (pairs) => {
      const part = partSpec ? partSpec.split(':').map(Number) : null;
      for (let i = part ? part[0] : 0; i < pairs.length; i += part ? part[1] : 1) await runRequest(fips, geometry[fips].envelope, pairs[i][0], pairs[i][1]);
    };
    if (phase !== 'pass2') {
      const pass1Pairs = [];
      for (const req of passOne(fips)) {
        if (unsharded && req.name.startsWith('totals|') && fs.existsSync(path.join(JOURNAL, fips, 'totals.json'))) continue;
        for (const shard of shards) pass1Pairs.push([req, shard]);
      }
      await runPairs(pass1Pairs);
    }
    if (phase !== 'pass1') {
      const second = passTwo(fips);
      console.error(`${fips} pass 2: ${second.split} material x geometry combinations to split, ${second.skipped.length} below the threshold, ${second.plan.length} requests x ${shards.length} shards`);
      const pass2Pairs = [];
      for (const req of second.plan) for (const shard of shards) pass2Pairs.push([req, shard]);
      await runPairs(pass2Pairs);
    }
  }
}

function pinScheme(dir) {
  const sheets = {};
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/^(LowRise|MidRise|HighRise)-(Pre1950|1950-1970|Post1970)\.csv$/.test(name)) continue;
    const buf = fs.readFileSync(path.join(dir, name));
    const rows = buf.toString('utf8').replace(/\u00a0/g, '').replace(/\r/g, '').split('\n').filter(Boolean).map((r) => r.split(',').map((x) => x.trim()));
    const types = rows[0].slice(1);
    const table = {};
    for (const row of rows.slice(1)) {
      if (row.length !== types.length + 1) throw new Error(name + ': ragged row ' + row[0]);
      const pct = {};
      types.forEach((t, i) => { if (row[i + 1] !== '') pct[t] = +row[i + 1]; });
      table[row[0]] = pct;
    }
    sheets[name.replace('.csv', '')] = { sha256: sha256(buf), bytes: buf.length, types, rows: table };
  }
  if (Object.keys(sheets).length !== 9) throw new Error('expected 9 West-Coast scheme sheets, found ' + Object.keys(sheets).length);
  fs.mkdirSync(JOURNAL, { recursive: true });
  fs.writeFileSync(path.join(JOURNAL, 'scheme.json'), JSON.stringify({ pinnedAt: new Date().toISOString(), sheets }, null, 1) + '\n');
  console.log('pinned', Object.keys(sheets).length, 'sheets');
}

// ------------------------------------------------------------------
//  Assembly
// ------------------------------------------------------------------
const num = (v, digits) => (v == null ? null : +v.toPrecision(digits));

function assemble() {
  const layerMeta = JSON.parse(fs.readFileSync(path.join(JOURNAL, 'layer.json'), 'utf8'));
  const itemMeta = JSON.parse(fs.readFileSync(path.join(JOURNAL, 'item.json'), 'utf8'));
  const scheme = JSON.parse(fs.readFileSync(path.join(JOURNAL, 'scheme.json'), 'utf8'));
  const geometry = countyGeometry();
  const classes = occupancyClasses();
  const counties = {};
  const requests = {};
  for (const fips of COUNTIES) {
    const dir = path.join(JOURNAL, fips);
    const a = {};
    const sha = {};
    for (const name of fs.readdirSync(dir).sort()) {
      const buf = fs.readFileSync(path.join(dir, name));
      sha[name] = sha256(buf);
      const attrs = JSON.parse(buf.toString('utf8')).features[0].attributes;
      if (name.includes('@')) for (const k in attrs) a[k] = (a[k] || 0) + attrs[k];   // a sharded part: sum
      else Object.assign(a, attrs);
    }
    if (!(a.county_count > 0)) throw new Error(fips + ': journal incomplete (run --fetch)');
    const county = { label: geometry[fips].label, envelope: geometry[fips].envelope.split(',').map(Number),
      total: { count: a.county_count, sqft: num(a.county_sqft, 12), valueUsd: num(a.county_value, 12) },
      materials: { W: a.mat_W_count, M: a.mat_M_count, C: a.mat_C_count, S: a.mat_S_count, H: a.mat_H_count },
      classes: {} };
    county.materials.unknown = a.county_count - a.mat_W_count - a.mat_M_count - a.mat_C_count - a.mat_S_count - a.mat_H_count;
    const legacy = a.RES1__count != null;   // the first county's class totals came as separate count and sqft
    for (const c of classes) {
      const clsTotal = legacy ? { count: a[c.id + '__count'], sqft: a[c.id + '__sqft'] } : unpack(a[K(c.id + '__pack')]);
      const byMaterial = {};
      for (const m of MATERIALS) {
        const mat = unpack(a[K(`${c.id}|${m}|pack`)]);
        if (!(mat.count > 0) && !(mat.sqft > 0)) continue;
        const geometries = {};
        for (const g of GEOMETRY_OF[m]) {
          const geo = unpack(a[K(`${c.id}|${m}|${g}|pack`)]);
          if (!(geo.count > 0)) continue;
          const years = {};
          for (const y of YEAR_KEYS) {
            const cell = unpack(a[K(`${c.id}|${m}|${g}|${y}|pack`)]);
            if (a[K(`${c.id}|${m}|${g}|${y}|pack`)] != null && (cell.count > 0 || cell.sqft > 0)) years[y] = cell;
          }
          geometries[g] = { count: geo.count, sqft: geo.sqft, years: Object.keys(years).length ? years : null };
        }
        byMaterial[m] = { count: mat.count, sqft: mat.sqft, valueUsd: num(a[K(`${c.id}|${m}|value`)], 12), geometries };
      }
      county.classes[c.id] = { count: clsTotal.count, sqft: clsTotal.sqft, valueUsd: num(a[c.id + '__value'], 12), materials: byMaterial };
    }
    counties[fips] = county;
    requests[fips] = { responses: Object.keys(sha).length, responsesSha256: sha };
  }
  const doc = {
    schema: 'quake-sim-exposure-nsi-v1',
    provenance: {
      nsi: {
        title: itemMeta.title, itemId: 'ae3dcb0fe38e4d3287ab9233a9d35c3e', itemOwner: itemMeta.owner, itemType: itemMeta.type,
        serviceUrl: SERVICE_URL,
        layer: { id: layerMeta.id, name: layerMeta.name, description: layerMeta.description, geometryType: layerMeta.geometryType,
          dataLastEditDate: new Date(layerMeta.editingInfo.dataLastEditDate).toISOString(), maxRecordCount: layerMeta.maxRecordCount },
        producer: "U.S. Army Corps of Engineers (USACE), National Structure Inventory 2022; hosted copy by the California Governor's Office of Emergency Services on ArcGIS Online",
        method: 'server-side conditional-sum statistics: counts, floor area (sqft, truncated to whole square feet per structure) and depreciated structure value (val_struct, US dollars) of county x occupancy class x wall material x geometry, with the year-built split of every material x geometry combination carrying at least ' + YEAR_SPLIT_MIN_SHARE + ' of the county floor area; no structure record transferred',
        retrievedAt: new Date(fs.statSync(path.join(JOURNAL, 'layer.json')).mtimeMs).toISOString(),
        fields: ['cbfips', 'occtype', 'bldgtype', 'num_story', 'sqft', 'med_yr_blt', 'val_struct'],
        notes: [
          'NSI is a modelled inventory: attributes are estimated from parcel data, building footprints and Census data, not verified structure by structure.',
          'med_yr_blt is the median year built of the CENSUS TRACT, not the year of the structure.',
          'values are NSI depreciated replacement values in the price level of the 2022 base data.',
          'cbfips are 2020 census blocks; the five counties are the counties of the five pilot sites of the loss scorecards.',
          'each query is narrowed by the county bounding envelope and selects the county exactly by the census-block FIPS prefix.'
        ]
      },
      dimensions: { materials: MATERIALS, geometrySql: GEOMETRY, geometryOf: GEOMETRY_OF, yearBinsSql: YEAR_BINS, occupancyClasses: classes, yearSplitMinShare: YEAR_SPLIT_MIN_SHARE },
      requests
    },
    scheme: {
      provenance: {
        title: 'Hazus general building stock occupancy-to-building-type distributions, West Coast region (IN-CORE pyincore-data transcription)',
        source: 'https://github.com/IN-CORE/pyincore-data — pyincore_data/utils/data/nsi/occ_bldg_mapping/westcoast/*.csv (via cdn.jsdelivr.net)',
        pinnedAt: scheme.pinnedAt,
        keys: 'sheet = height class (LowRise / MidRise / HighRise) x era (Pre1950 / 1950-1970 / Post1970); rows are Hazus occupancy classes, values are percentages of that class in each specific building type; blank = the class has no building of that sheet'
      },
      sheets: scheme.sheets
    },
    counties
  };
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
  console.log('wrote', OUT, fs.statSync(OUT).size, 'bytes');
}

function main() {
  const argv = process.argv.slice(2);
  const has = (f) => argv.includes(f);
  if (has('--scheme')) return pinScheme(argv[argv.indexOf('--scheme') + 1]);
  if (has('--fetch')) {
    const i = argv.indexOf('--county');
    const j = argv.indexOf('--shards');
    const k = argv.indexOf('--part');
    const ph1 = argv.indexOf('--pass1'), ph2 = argv.indexOf('--pass2');
    const phase = ph1 >= 0 ? 'pass1' : ph2 >= 0 ? 'pass2' : undefined;
    return fetchAll(i >= 0 ? argv[i + 1] : null, j >= 0 ? +argv[j + 1] : 1, k >= 0 ? argv[k + 1] : null, phase).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
  }
  if (has('--write')) return assemble();
  console.log('usage: --fetch [--county <fips>] | --scheme <dir> | --write');
}

module.exports = { countyShards, PACK, unpack, K, journalFile, COUNTIES, MATERIALS, GEOMETRY, GEOMETRY_OF, YEAR_BINS, MAX_STATISTICS, YEAR_SPLIT_MIN_SHARE, occupancyClasses, countyGeometry, passOne, passTwo, statisticsFor, assemble, LAYER_URL, ITEM_URL };
if (require.main === module) main();
