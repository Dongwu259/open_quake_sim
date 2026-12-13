#!/usr/bin/env node
'use strict';
// tools/build-exposure-california-v2.js — v7.2.1 C3 follow-up (5): BUILDING
// EXPOSURE of all 58 California counties from the USACE National Structure
// Inventory 2022, as a COMPLETE four-way cross-tabulation — occupancy class x
// wall material x geometry x year-built bin, every cell with its count, floor
// area and value — plus ungrouped county totals and the centroid of the
// county's structures (the mean of the layer's x / y columns; the service's
// CentroidAggregate was dropped: too slow for the large counties, and on
// kilometre cells it answered the centre of the query envelope).
//
// Channel. The v1 builder (tools/build-exposure-california.js) built its
// cross-tabulation from conditional sums, having found the hosted layer's
// group-by "silently ignored". Re-probed 2026-12-13: the layer honours
// groupByFieldsForStatistics — the v1 probes were at fault — and narrowed by
// the county envelope (the spatial index) ONE grouped query returns the whole
// cross-tabulation of a county shard in 4-40 s (v1 needed 31 requests per
// shard for pass 1 alone, then pass 2). maxRecordCountFactor = 4 lifts the
// 2,000-row cap of the answer to 8,000 groups. A part the service kills
// (about 55 s) or that overflows is quartered and re-run, at most four times.
// So v2 has no split threshold, and the two defects of the v1 file cannot
// occur: the packed-vs-unpacked county total behind H9 of the v1 report, and
// the year cells missing ABOVE the threshold in San Diego and Los Angeles.
//
// Assembly guards (2026-12-13, before the first scoring run; the data-file
// anchor of tests/loss-exposure-v2.test.js found both on Los Angeles):
//   — a shard can be journaled BOTH quartered and unquartered. Concurrent
//     fetch processes quartered s3-2 after two kills and a later one landed
//     the unquartered query; the first v2 file summed the shard twice
//     (2,863,810 cells against 2,551,173 totals). The leaves of a request
//     must now cover the county once. The two partitions of that shard agree
//     exactly — 312,637 structures both ways, area and value to floating-point
//     noise — an internal cross-check of the shard lines; the unquartered leaf
//     was kept and the four quarter leaves deleted.
//   — the packed statistic is checked part by part. Summed over Los Angeles
//     the packed values pass 2^53 (a floor area of 7.4e9 sqft overflows the
//     2^32 slot), and the first file read a packed count of 2,551,174.
//     packedTotal is now the floor area as the packed statistics read it and
//     the per-structure truncation, both summed per part.
//
//   node tools/build-exposure-california-v2.js --fetch [--county <fips>]
//          [--part i:n] [--shard-part i:n]
//       three requests per shard — the ungrouped totals, the grouped
//       cross-tabulation and the structure centroid (the mean of the layer's
//       coordinate columns) — and, for a grid county, a count over the whole
//       envelope; every raw response is journaled under
//       .cache/nsi-fetch/v2/<county>/ and reused on restart.
//         --part i:n        the counties of one residue class (parallel processes)
//         --shard-part i:n  the base shards of one residue class of the county
//   node tools/build-exposure-california-v2.js --status
//   node tools/build-exposure-california-v2.js --write
//       assemble tools/data/exposure-california-nsi-v2.json from the journal.
//
// Nothing is typed by hand. The server does the class matching (the v1
// rules: a census-block FIPS prefix for the county, occtype prefixes for RES1
// and RES3A-F, exact otherwise); geometry is the v1 seven-bin partition of
// num_story and sqft for EVERY wall material; year is the v1 bins of
// med_yr_blt (the census-tract median year built). A record the bins do not
// reach — unknown height, unknown year, a wall material outside W / M / C /
// S / H, an occupancy class outside the 28 — is kept in the totals of its
// level and listed under `other`, never dropped.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const V1 = require('./build-exposure-california.js');

const ROOT = path.join(__dirname, '..');
const JOURNAL = path.join(ROOT, '.cache', 'nsi-fetch', 'v2');
const OUT = path.join(ROOT, 'tools', 'data', 'exposure-california-nsi-v2.json');
const V1_OUT = path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json');
const LAYER_URL = V1.LAYER_URL, ITEM_URL = V1.ITEM_URL;
const PACK = V1.PACK;
const MATERIALS = V1.MATERIALS;
const GEOMS = ['w1conv', 'w1eng', 'le2gt5000', 'le2null', 's3', 's4_7', 's8p'];   // v1's bins; the four low-rise ones now for every material
const YEAR_KEYS = Object.keys(V1.YEAR_BINS);
const CLASS_IDS = V1.occupancyClasses().map((c) => c.id);
const GROUP_CAP = 8000;            // 2,000 rows x maxRecordCountFactor 4
const MAX_DEPTH = 4;               // a base shard may be quartered at most four times
const LINE_OFFSET_DEG = 1e-7;      // about a centimetre
// Base grid of a county by its structure count; the largest grid when the service would not count.
const SHARD_RULE = [[350000, 1], [1300000, 3], [Infinity, 5]];
const REQUESTS = ['totals', 'cross', 'centroid'];   // one of each per shard

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countyWhere = (fips) => `cbfips LIKE '${fips}%'`;

function shardsFor(count) {
  return count == null ? 5 : SHARD_RULE.find(([limit]) => count <= limit)[1];
}

// ------------------------------------------------------------------
//  Server-side SQL (the v1 predicates, verbatim)
// ------------------------------------------------------------------
/** The occupancy class: the v1 matching rules as one CASE; anything else comes back under its raw occtype. */
function classSql() {
  const whens = V1.occupancyClasses().filter((c) => c.sql.indexOf(' LIKE ') > 0).map((c) => `WHEN ${c.sql} THEN '${c.id}'`);
  return `CASE ${whens.join(' ')} ELSE occtype END`;
}
const geometrySql = () => 'CASE ' + GEOMS.map((g) => `WHEN ${V1.GEOMETRY[g]} THEN '${g}'`).join(' ') + ' END';
const yearSql = () => 'CASE ' + YEAR_KEYS.map((y) => `WHEN ${V1.YEAR_BINS[y]} THEN '${y}'`).join(' ') + ' END';

function requests() {
  return {
    // the structure count of the whole county: the shard rule (no subdivision)
    count: { outStatistics: [{ statisticType: 'count', onStatisticField: '*', outStatisticFieldName: 'county__count' }] },
    totals: { outStatistics: [
      { statisticType: 'count', onStatisticField: '*', outStatisticFieldName: 'county__count' },
      { statisticType: 'sum', onStatisticField: 'sqft', outStatisticFieldName: 'county__sqft' },
      { statisticType: 'sum', onStatisticField: `${PACK} + FLOOR(COALESCE(sqft, 0))`, outStatisticFieldName: 'county__pack' },
      { statisticType: 'sum', onStatisticField: 'val_struct', outStatisticFieldName: 'county__value' }] },
    cross: { maxRecordCountFactor: 4, outStatistics: [
      { statisticType: 'count', onStatisticField: '*', outStatisticFieldName: 'cell__count' },
      { statisticType: 'sum', onStatisticField: 'sqft', outStatisticFieldName: 'cell__sqft' },
      { statisticType: 'sum', onStatisticField: 'val_struct', outStatisticFieldName: 'cell__value' }] },
    // the structure centroid: the mean of the layer's coordinate columns (the service's
    // CentroidAggregate of the point geometry proved too slow for the large counties and,
    // on kilometre cells, answered the centre of the query envelope — dropped)
    centroid: { outStatistics: [
      { statisticType: 'avg', onStatisticField: 'x', outStatisticFieldName: 'county__x' },
      { statisticType: 'avg', onStatisticField: 'y', outStatisticFieldName: 'county__y' },
      { statisticType: 'count', onStatisticField: '*', outStatisticFieldName: 'county__count' }] }
  };
}
const GROUP_BY = () => `${classSql()}, bldgtype, ${geometrySql()}, ${yearSql()}`;

/** An envelope split into an n x n grid. Interior lines sit LINE_OFFSET_DEG off the exact fraction, so that no structure coordinate lies on one and is counted twice. */
function gridOf(envelope, n) {
  const [xmin, ymin, xmax, ymax] = envelope.split(',').map(Number);
  const edge = (lo, hi, k) => (k === 0 ? lo : k === n ? hi : lo + (hi - lo) * k / n + LINE_OFFSET_DEG);
  const out = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    out.push({ part: `s${i}-${j}`, envelope: [edge(xmin, xmax, i), edge(ymin, ymax, j), edge(xmin, xmax, i + 1), edge(ymin, ymax, j + 1)].join(',') });
  }
  return out;
}

// ------------------------------------------------------------------
//  HTTP
// ------------------------------------------------------------------
function postForm(url, body) {
  const data = new URLSearchParams(body).toString();
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = https.request({ host: u.host, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data), 'User-Agent': 'quake_sim exposure builder (research; aggregate statistics only)' }, timeout: 280000 },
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
const parse = (r) => { try { return r.body ? JSON.parse(r.body.toString('utf8')) : null; } catch (e) { return null; } };
/** The service gave up on the query (about 55 s): a kill, not a bad request. */
const isKill = (json, r) => r.error === 'timeout' || !!(json && json.error && /Unable to perform query/.test(JSON.stringify(json.error)));
const isOverflow = (json, name) => name === 'cross' && !!(json && !json.error && (json.exceededTransferLimit === true || (json.features || []).length >= GROUP_CAP));

/** Is a response the complete answer to a request? */
function isComplete(json, name) {
  if (!json || json.error || !Array.isArray(json.features)) return false;
  const names = requests()[name].outStatistics.map((s) => s.outStatisticFieldName);
  if (name === 'cross') return json.features.every((f) => names.every((k) => k in f.attributes) && Object.keys(f.attributes).length === names.length + 4);
  if (json.features.length > 1) return false;
  if (json.features.length === 0) return true;   // an empty selection answers with no row
  return names.every((k) => k in json.features[0].attributes);
}

async function ensureMeta() {
  fs.mkdirSync(JOURNAL, { recursive: true });
  for (const name of ['layer', 'item']) {
    const file = path.join(JOURNAL, name + '.json');
    if (fs.existsSync(file)) continue;
    const r = await getJson(name === 'layer' ? LAYER_URL + '?f=json' : ITEM_URL + '?f=json');
    if (r.status !== 200) throw new Error(name + ' metadata: HTTP ' + r.status + ' ' + (r.error || ''));
    fs.writeFileSync(file, r.body);
  }
}

/**
 * Run one request on one part of a county. A part the service kills twice,
 * or whose cross-tabulation overflows the row cap, is quartered and the
 * request is re-run on each quarter (recursively, to MAX_DEPTH).
 */
async function runPart(fips, name, envelope, part, depth) {
  const dir = path.join(JOURNAL, fips);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name + '@' + part + '.json');
  if (fs.existsSync(file)) return;
  const req = requests()[name];
  const body = Object.assign({ where: countyWhere(fips), f: 'json', geometry: envelope, geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outSR: '4326', outStatistics: JSON.stringify(req.outStatistics) },
    name === 'cross' ? { groupByFieldsForStatistics: GROUP_BY(), maxRecordCountFactor: req.maxRecordCountFactor } : {});
  const t0 = Date.now();
  let kills = 0;
  for (let attempt = 1; attempt <= 10; attempt++) {
    const r = await postForm(LAYER_URL + '/query', body);
    const json = parse(r);
    if (isComplete(json, name)) {
      fs.writeFileSync(file, r.body);
      console.error(`${fips} ${name}@${part}: ${json.features.length} row(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await sleep(1500);
      return;
    }
    if (isKill(json, r) || isOverflow(json, name)) {
      kills++;
      const why = isOverflow(json, name) ? 'over ' + GROUP_CAP + ' groups' : 'killed';
      if (kills >= 2) {
        if (depth >= MAX_DEPTH) throw new Error(`${fips} ${name}@${part}: still ${why} at depth ${depth}`);
        console.error(`${fips} ${name}@${part}: ${why} twice, quartering`);
        for (const q of gridOf(envelope, 2)) await runPart(fips, name, q.envelope, part + 'q' + q.part.slice(1), depth + 1);
        return;
      }
      console.error(`${fips} ${name}@${part}: attempt ${attempt} ${why}, once more before quartering`);
      await sleep(20000 * attempt);
      continue;
    }
    console.error(`${fips} ${name}@${part}: attempt ${attempt} failed (HTTP ${r.status} ${r.error || ''} ${json && json.error ? JSON.stringify(json.error).slice(0, 120) : String(r.body).slice(0, 100)})`);
    await sleep(Math.min(120000, 20000 * attempt));
  }
  throw new Error(`${fips} ${name}@${part}: giving up after 10 attempts`);
}

/** A request over the whole county envelope that is NOT subdivided (the shard rule and its guard): journaled, or given up with a marker. */
async function runWhole(fips, name) {
  const dir = path.join(JOURNAL, fips);
  const file = path.join(dir, name + '@all.json');
  if (fs.existsSync(file) || fs.existsSync(path.join(dir, name + '@gaveup.json'))) return;
  const spec = requests()[name === 'wholec' ? 'count' : name];   // the whole-envelope guard is a count
  const body = { where: countyWhere(fips), f: 'json', geometry: V1.countyGeometry()[fips].envelope, geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outStatistics: JSON.stringify(spec.outStatistics) };
  for (let attempt = 1; attempt <= 6; attempt++) {
    const r = await postForm(LAYER_URL + '/query', body);
    const json = parse(r);
    if (isComplete(json, name === 'wholec' ? 'count' : name)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, r.body);
      console.error(`${fips} ${name}@all: ${json.features[0].attributes.county__count} structures`);
      await sleep(1500);
      return;
    }
    if (isKill(json, r)) {
      // two kills are enough: the whole-envelope answer is a convenience or a guard, never load-bearing
      if (attempt >= 2) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name + '@gaveup.json'), JSON.stringify({ gaveUp: true, attempts: attempt }) + '\n');
        console.error(`${fips} ${name}@all: killed twice, given up`);
        return;
      }
      await sleep(20000);
      continue;
    }
    await sleep(Math.min(120000, 20000 * attempt));
  }
  throw new Error(`${fips} ${name}@all: giving up after 6 attempts`);
}

function wholeCount(fips, journal) {
  const dir = path.join(journal || JOURNAL, fips);
  const file = path.join(dir, 'count@all.json');
  return fs.existsSync(file) ? parse({ body: fs.readFileSync(file) }).features[0].attributes.county__count : null;
}

/**
 * The base grid of a county, pinned in its journal the first time it is
 * decided: a restart must not quarter the same county on another grid (parts
 * of two grids overlap and would be summed twice).
 */
function pinnedGrid(fips) {
  const dir = path.join(JOURNAL, fips);
  const file = path.join(dir, 'grid@pinned.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).grid;
  const pin = { grid: shardsFor(wholeCount(fips)), count: wholeCount(fips) };
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(pin) + '\n');
  return pin.grid;
}

async function fetchAll(onlyCounty, partSpec, shardPart) {
  await ensureMeta();
  const geometry = V1.countyGeometry();
  const counties = Object.keys(geometry).sort();
  const inPart = (i, spec) => { if (!spec) return true; const [a, n] = spec.split(':').map(Number); return i % n === a; };
  for (const [index, fips] of counties.entries()) {
    if (onlyCounty && fips !== onlyCounty) continue;
    if (!inPart(index, partSpec)) continue;
    await runWhole(fips, 'count');
    const grid = pinnedGrid(fips);
    console.error(`${fips} ${geometry[fips].label}: ${wholeCount(fips)} structures, ${grid} x ${grid} shards`);
    for (const [i, cell] of gridOf(geometry[fips].envelope, grid).entries()) {
      if (!inPart(i, shardPart)) continue;
      for (const name of REQUESTS) await runPart(fips, name, cell.envelope, cell.part, 0);
    }
    if (grid > 1) await runWhole(fips, 'wholec');
  }
}

/** Journey of every county: the journaled leaves of each request against what its grid needs. */
function status() {
  const geometry = V1.countyGeometry();
  const out = [];
  for (const fips of Object.keys(geometry).sort()) {
    const dir = path.join(JOURNAL, fips);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const leaves = (name) => files.filter((f) => f.startsWith(name + '@') && f.endsWith('.json') && !/gaveup/.test(f)).length;
    const grid = fs.existsSync(path.join(dir, 'grid@pinned.json')) ? pinnedGrid(fips) : null;
    out.push(`${fips} ${geometry[fips].label.padEnd(18)} count ${wholeCount(fips) == null ? '-' : wholeCount(fips)} grid ${grid ? grid * grid : '-'} | ` +
      REQUESTS.map((n) => n + ' ' + leaves(n)).join(' | ') + ` | wholec ${files.includes('wholec@all.json') ? 'ok' : files.includes('wholec@gaveup.json') ? 'gaveup' : '-'}`);
  }
  return out.join('\n');
}

// ------------------------------------------------------------------
//  Assembly
// ------------------------------------------------------------------
const partsOf = (fips, name, journal) => {
  const dir = path.join(journal || JOURNAL, fips);
  const grid = JSON.parse(fs.readFileSync(path.join(dir, 'grid@pinned.json'), 'utf8')).grid;
  const all = fs.readdirSync(dir).filter((f) => f.startsWith(name + '@') && f.endsWith('.json') && !/gaveup/.test(f)).sort();
  const labels = all.map((file) => file.slice(name.length + 1, -5));
  for (let i = 0; i < all.length; i++) {
    // every leaf must sit in a base cell of the PINNED grid (another grid's parts overlap and would be summed twice)
    const m = /^(?:all|s(\d+)-(\d+))(q\d+-\d+)*$/.exec(labels[i]);
    if (!m || (m[1] && (+m[1] >= grid || +m[2] >= grid))) throw new Error(fips + ': ' + all[i] + ' is not a leaf of the pinned ' + grid + ' x ' + grid + ' grid');
    // and the leaves must cover the county once: a shard the service killed is quartered, and a later run can
    // still land the unquartered query — both journaled, the shard would be summed twice (seen on Los Angeles s3-2)
    for (let j = i + 1; j < all.length; j++) {
      if (labels[j].startsWith(labels[i] + 'q') || labels[i].startsWith(labels[j] + 'q')) throw new Error(fips + ': ' + name + '@' + all[i] + ' and its quarter ' + name + '@' + all[j] + ' are both journaled (the shard would be summed twice)');
    }
  }
  return all.map((file) => ({ file, json: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) }));
};
const add = (acc, n, a, v) => { acc.count += n; acc.sqft += a; acc.valueUsd += v; };
const slot = (obj, key) => obj[key] || (obj[key] = { count: 0, sqft: 0, valueUsd: 0 });

/** The cross-tabulation of a county: every journaled leaf row, summed into cells keyed "class|material|geometry|year" (null keys as ''). */
function cellsOf(fips, journal) {
  const cells = {};
  let rows = 0;
  for (const { json } of partsOf(fips, 'cross', journal)) {
    const names = requests().cross.outStatistics.map((s) => s.outStatisticFieldName);
    for (const f of json.features) {
      const a = f.attributes;
      const keys = Object.keys(a).filter((k) => names.indexOf(k) < 0).sort();
      // the grouped query is class, material, geometry, year; the service names its three
      // expressions in that order (EXPR_1 .. EXPR_3) and lists the plain field under its own name
      if (keys.join() !== 'EXPR_1,EXPR_2,EXPR_3,bldgtype') throw new Error(fips + ': unexpected group keys ' + keys.join());
      rows++;
      const key = [a.EXPR_1, a.bldgtype, a.EXPR_2, a.EXPR_3].map((v) => (v == null ? '' : v)).join('|');
      const cell = cells[key] || (cells[key] = { count: 0, sqft: 0, valueUsd: 0 });
      add(cell, f.attributes.cell__count || 0, f.attributes.cell__sqft || 0, f.attributes.cell__value || 0);
    }
  }
  return { cells, rows };
}

function assembleCounty(fips, geometry, sha, journal) {
  const dir = path.join(journal || JOURNAL, fips);
  for (const name of fs.readdirSync(dir).sort()) sha[name] = sha256(fs.readFileSync(path.join(dir, name)));
  const total = { count: 0, sqft: 0, floorSqft: 0, truncation: 0, valueUsd: 0 };
  for (const { json } of partsOf(fips, 'totals', journal)) {
    const a = json.features[0] ? json.features[0].attributes : {};
    total.count += a.county__count || 0; total.sqft += a.county__sqft || 0; total.valueUsd += a.county__value || 0;
    // the packed statistic of the part — count x 2^32 + floor area, an exact integer for any one part — against
    // its plain count and area: the remainder is the floor area truncated per structure, under one square foot each.
    // (Summed over Los Angeles County the packed values pass 2^53 and lose their integers: checked part by part.)
    const floor = (a.county__pack || 0) - (a.county__count || 0) * PACK;
    const truncation = (a.county__sqft || 0) - floor;
    if (!(floor >= 0 && truncation >= -1e-6 && truncation <= (a.county__count || 0) + 1e-6)) throw new Error(fips + ': the packed statistic of a totals part disagrees with its plain count and floor area');
    total.floorSqft += floor; total.truncation += truncation;
  }
  if (!(total.count > 0)) throw new Error(fips + ': journal incomplete (run --fetch)');
  const whole = wholeCount(fips, journal);
  if (whole != null && total.count !== whole) throw new Error(fips + ': the shard totals count ' + total.count + ' structures, the whole envelope ' + whole);
  const grid = JSON.parse(fs.readFileSync(path.join(dir, 'grid@pinned.json'), 'utf8')).grid;
  // the centroid: the mean of the coordinate columns, the part means weighted by their counts
  let n = 0, lat = 0, lng = 0;
  for (const { json } of partsOf(fips, 'centroid', journal)) {
    const a = json.features[0] ? json.features[0].attributes : {};
    const w = a.county__count || 0;
    if (w > 0 && isFinite(a.county__x) && isFinite(a.county__y)) { n += w; lat += w * a.county__y; lng += w * a.county__x; }
  }
  if (n !== total.count) throw new Error(fips + ': the centroid parts count ' + n + ' structures, the totals ' + total.count);
  const wholecFile = path.join(dir, 'wholec@all.json');
  const { cells, rows } = cellsOf(fips, journal);
  const classes = {};
  const unclassified = {};
  for (const key of Object.keys(cells).sort()) {
    const [cls, mat, geom, year] = key.split('|');
    const cell = cells[key];
    if (CLASS_IDS.indexOf(cls) < 0) { add(slot(unclassified, cls), cell.count, cell.sqft, cell.valueUsd); continue; }
    const c = classes[cls] || (classes[cls] = { count: 0, sqft: 0, valueUsd: 0, materials: {}, otherMaterials: {} });
    add(c, cell.count, cell.sqft, cell.valueUsd);
    if (MATERIALS.indexOf(mat) < 0) { add(slot(c.otherMaterials, mat), cell.count, cell.sqft, cell.valueUsd); continue; }
    const m = c.materials[mat] || (c.materials[mat] = { count: 0, sqft: 0, valueUsd: 0, geometries: {} });
    add(m, cell.count, cell.sqft, cell.valueUsd);
    // the server's CASE answers a known bin or nothing: anything else means the SQL changed under us
    if (geom !== '' && GEOMS.indexOf(geom) < 0) throw new Error(fips + ': unexpected geometry bin ' + geom);
    if (geom === '') { add(m.unknownHeight || (m.unknownHeight = { count: 0, sqft: 0, valueUsd: 0 }), cell.count, cell.sqft, cell.valueUsd); continue; }
    // a geometry bin carries count and area only: its value lives in the material and its year cells
    const g = m.geometries[geom] || (m.geometries[geom] = { count: 0, sqft: 0, years: null });
    g.count += cell.count; g.sqft += cell.sqft;
    if (year === '') continue;   // unknown year: counted in the geometry bin, imputed by the engine
    if (YEAR_KEYS.indexOf(year) < 0) throw new Error(fips + ': unexpected year bin ' + year);
    g.years = g.years || {};
    add(slot(g.years, year), cell.count, cell.sqft, Math.round(cell.valueUsd));
  }
  for (const c of Object.values(classes)) if (!Object.keys(c.otherMaterials).length) delete c.otherMaterials;
  const county = {
    label: geometry[fips].label, envelope: geometry[fips].envelope.split(',').map(Number),
    grid, parts: Object.fromEntries(REQUESTS.map((name) => [name, partsOf(fips, name, journal).length])), crossRows: rows,
    total: { count: total.count, sqft: total.sqft, valueUsd: total.valueUsd },
    // the floor area as the packed statistics read it, part by part (count x 2^32 + whole square feet, an exact integer
    // per part; summed over a county the packed values pass 2^53), and what the per-structure flooring left out
    packedTotal: { sqft: total.floorSqft, truncation: total.truncation },
    wholeEnvelopeCount: grid === 1 ? total.count : fs.existsSync(wholecFile) ? parse({ body: fs.readFileSync(wholecFile) }).features[0].attributes.county__count : null,
    centroid: n > 0 ? { lat: lat / n, lng: lng / n, structures: n } : null,
    unclassified, classes
  };
  return county;
}

function assemble() {
  const layerMeta = JSON.parse(fs.readFileSync(path.join(JOURNAL, 'layer.json'), 'utf8'));
  const itemMeta = JSON.parse(fs.readFileSync(path.join(JOURNAL, 'item.json'), 'utf8'));
  const v1 = JSON.parse(fs.readFileSync(V1_OUT, 'utf8'));
  const geometry = V1.countyGeometry();
  const counties = {}, requests = {};
  for (const fips of Object.keys(geometry).sort()) {
    const sha = {};
    counties[fips] = assembleCounty(fips, geometry, sha);
    requests[fips] = { responses: Object.keys(sha).length, responsesSha256: sha };
  }
  const nsi = {
    title: itemMeta.title, itemId: ITEM_URL.slice(ITEM_URL.lastIndexOf('/') + 1), itemOwner: itemMeta.owner, itemType: itemMeta.type, serviceUrl: LAYER_URL.replace(/\/0$/, ''),
    layer: { id: layerMeta.id, name: layerMeta.name, description: layerMeta.description, geometryType: layerMeta.geometryType,
      dataLastEditDate: new Date(layerMeta.editingInfo.dataLastEditDate).toISOString(), maxRecordCount: layerMeta.maxRecordCount },
    producer: v1.provenance.nsi.producer,
    channel: 'one grouped statistic query per shard (groupByFieldsForStatistics: occupancy class x wall material x geometry x year-built bin; count, floor area, value); maxRecordCountFactor 4 (8,000 groups); a shard the service kills or that overflows is quartered, at most four times',
    method: 'COMPLETE server-side cross-tabulation of county x occupancy class x wall material x geometry x year-built bin (counts, floor area in sqft and depreciated structure value in US dollars of every cell), the ungrouped county totals (count, floor area, the packed count-and-area statistic, value) and the centroid of the county\'s structures (mean of the x / y coordinate columns, part means weighted by their counts); no split threshold; no structure record transferred; packedTotal = the floor area as the packed statistics read it, part by part (count x 2^32 + whole square feet, an exact integer per part), and what the per-structure flooring left out (under one square foot per structure)',
    shardRule: 'base grid by the structure count of the county: at most 350,000 one shard, at most 1,300,000 a 3 x 3 grid, else 5 x 5; a county the service would not count takes the largest grid. Interior grid lines sit 1e-7 degrees off the exact fraction (no structure on a line)',
    retrievedAt: new Date(fs.statSync(path.join(JOURNAL, 'layer.json')).mtimeMs).toISOString(),
    fields: ['cbfips', 'occtype', 'bldgtype', 'num_story', 'sqft', 'med_yr_blt', 'val_struct'],
    notes: v1.provenance.nsi.notes
  };
  const dimensions = {
    classSql: classSql(), geometrySql: geometrySql(), yearBinsSql: V1.YEAR_BINS, occupancyClasses: CLASS_IDS, materials: MATERIALS, geometry: GEOMS,
    yearSplitMinShare: 0,
    keys: 'classes -> materials (W / M / C / S / H) -> geometries -> years, each level its complete total (a record of unknown year sits in its geometry bin, one of unknown height in its material, one of another wall material in otherMaterials, one outside the 28 classes in unclassified); year cells carry valueUsd in whole dollars'
  };
  const doc = {
    schema: 'quake-sim-exposure-nsi-v2',
    provenance: { nsi, dimensions, requests },
    scheme: Object.assign({ sameAs: 'public/geojson/exposure-california-nsi.json#scheme (the nine pinned West-Coast sheets, byte-identical)' }, v1.scheme)
  };
  // provenance and scheme pretty, the cross-tabulation compact (it is megabytes)
  const head = JSON.stringify(doc, null, 1);
  fs.writeFileSync(OUT, head.slice(0, head.length - 2) + ',\n "counties": ' + JSON.stringify(counties) + '\n}\n');
  console.log('wrote', OUT, fs.statSync(OUT).size, 'bytes,', Object.keys(counties).length, 'counties');
}

function main() {
  const argv = process.argv.slice(2);
  const has = (f) => argv.includes(f);
  const value = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
  if (has('--fetch')) {
    const only = value('--county');
    if (only && !V1.countyGeometry()[only]) throw new Error('unknown county ' + only);
    return fetchAll(only, value('--part'), value('--shard-part')).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
  }
  if (has('--status')) return console.log(status());
  if (has('--write')) return assemble();
  console.log('usage: --fetch [--county <fips>] [--part i:n] [--shard-part i:n] | --status | --write');
}

module.exports = { shardsFor, pinnedGrid, gridOf, classSql, geometrySql, yearSql, requests, isComplete, isKill, isOverflow, cellsOf, assembleCounty, assemble, MATERIALS, GEOMS, GROUP_CAP, MAX_DEPTH, JOURNAL };
if (require.main === module) main();
