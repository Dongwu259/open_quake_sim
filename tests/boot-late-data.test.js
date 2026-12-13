// ================================================================
//  tests/boot-late-data.test.js — v7.2.1 B1 boot batch (1)+(3): the JMA
//  subdivisions and the two JIVSM tables leave the boot's critical path.
//  Locks the wiring (the two awaited boot lists, the prefetch at map-ready,
//  the status string in three languages) and, by running the real code of
//  public/app.js in a sandbox against a controllable fetch, the contract:
//  a run never starts before the map is ready and the datasets are in, a
//  failed download never strands a waiting run, the tables register the way
//  the boot path registered them, and the subdivision boundaries are
//  re-stacked above the land fill and under the prefecture borders.
//  (The drawn order itself was checked live in headless Edge in four states:
//  dark first paint, after each theme toggle, after a region round trip.)
//  Run with:  node --test tests/boot-late-data.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const GeoGeom = require('../public/geo-geom.js');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const LATE_FILES = ['/geojson/jma_subareas.json', '/geojson/jivsm-bedrock.json', '/geojson/jivsm-columns.json'];

function between(start, end) {
  const i = APP.indexOf(start);
  assert.ok(i >= 0, 'start marker: ' + start.slice(0, 60));
  const j = APP.indexOf(end, i);
  assert.ok(j > i, 'end marker: ' + end.slice(0, 60));
  return APP.slice(i, j);
}

test('wiring: the late datasets are out of the awaited boot lists and requested from one place each', () => {
  const urls = (list) => (between(list, '];').match(/fetch\('([^']+)'/g) || []).map((s) => s.slice(7, -1));
  assert.deepEqual(urls('var terrainPromises = ['), [
    '/geojson/bathymetry.json', '/geojson/vs30.json', '/geojson/jma_tsunami_forecast_areas.json', '/geojson/research_data_manifest.json',
    '/geojson/historical_tsunami_observations.json', '/geojson/sb-spectral-ratio.json', '/geojson/jayaram2011-rho.json']);
  assert.deepEqual(urls('var prefPromises = ['), ['/geojson/pref_population.json', '/geojson/japan_prefectures.geojson']);
  // the consumers of the terrain list follow its indices: the S/B prior is 5 and the Jayaram tables 6; nothing reads 7 or 8
  assert.match(APP, /var sbResp = terrainResponses && terrainResponses\[5\];/);
  assert.match(APP, /var rhoResp = terrainResponses && terrainResponses\[6\];/);
  assert.doesNotMatch(APP, /terrainResponses\[[78]\]/);
  // each late file is named exactly once in app.js — by its loader
  for (const url of LATE_FILES) { assert.equal(APP.split("'" + url + "'").length - 1, 1, url); assert.ok(fs.existsSync(path.join(ROOT, 'public', url.slice(1))), url); }
  assert.match(APP, /function _loadSubareas\(\) \{\n  if \(_subareasPromise\) return _subareasPromise;/);
  assert.match(APP, /function _loadJivsm\(\) \{\n  if \(_jivsmPromise\) return _jivsmPromise;/);
  // the prefetch starts when the map is ready, from that one place
  const ready = APP.indexOf('  _mapReady = true;');
  const prefetch = APP.indexOf('  _prefetchLateData();', ready);
  assert.ok(ready > 0 && prefetch > ready && prefetch - ready < 500, 'the prefetch call follows the map-ready block');
  assert.equal(APP.split('  _prefetchLateData();').length - 1, 1);
});

test('wiring: the status line of a waiting run exists in the three languages', () => {
  const keys = read('public/i18n.js').match(/"status\.late_data":"[^"]*"/g) || [];
  assert.equal(keys.length, 3);
  assert.deepEqual(keys.map((k) => (/[\u3040-\u30ff]/.test(k) ? 'ja' : /[\u4e00-\u9fff]/.test(k) ? 'zh' : 'en')), ['ja', 'en', 'zh']);
  assert.match(APP, /statusText\.textContent = t\('status\.late_data'\) \|\| 'Loading region data…';/);
});

/** The real code of the two late-data blocks of app.js, in a sandbox with a controllable fetch. */
const groupStub = (name) => ({ name, listeners: [], on(event, fn) { this.listeners.push([event, fn]); } });
function sandbox() {
  const handles = between('// v7.2.1 B1 boot batch: the JMA subdivisions are no longer awaited at boot.', 'function clearPrefectureHover() {');
  const late = between('// v7.2.1 B1 boot batch: datasets the first screen does not need', '  // A calibration table that arrived mid-run is applied now');
  const calls = { fetch: [], brought: [], jivsm: null, bedrock: null, table: 0 };
  const pending = [];
  const ctx = {
    Promise, console: { log() {} },
    calls, pending,
    GeoGeom, _offlineDarkBuilt: false, epicenter: null,
    updatePrefForecastTable() { calls.table++; },
    Physics: {
      validateResearchGrid(doc, kind) { calls.bedrock = { doc, kind }; return { valid: !!doc.valid }; },
      setJivsmColumns(doc) { calls.jivsm = doc; return !!doc; }
    },
    t: (k) => (k === 'status.late_data' ? 'loading…' : k),
    statusText: { textContent: '' },
    isRunning: false, isCountingDown: false, _mapReady: false,
    fetch(url) { calls.fetch.push(url); return new Promise((resolve, reject) => pending.push({ url, resolve, reject })); },
    // Leaflet: a group of the given features, recording where it was added and how it was re-stacked
    L: { geoJSON(data, options) { const g = { data, options, group: null, eachLayer(fn) { for (const f of data.features) fn({ feature: f, bringToBack: () => calls.brought.push('line:' + f.properties.name) }); }, addTo(group) { g.group = group; return g; } }; return g; } },
    offlineBasemap: groupStub('light'), offlineBasemapDark: groupStub('dark'),
    oceanBg: {}, darkOceanBg: {},
    __started: 0
  };
  vm.createContext(ctx);
  vm.runInContext(handles + '\n' + late + '  __started++;\n}', ctx, { filename: 'app-late-slice.js' });
  // the static layers of the light variant as recorders (the dark one is not built in the sandbox unless a test sets it)
  vm.runInContext([
    'oceanBg.bringToBack = function () { calls.brought.push(\'ocean\'); };',
    '_baseCoastThick = { eachLayer: function (fn) { fn({ bringToBack: function () { calls.brought.push(\'coastThick\'); } }); } };',
    '_baseCoastThin = { bringToBack: function () { calls.brought.push(\'coastThin\'); } };',
    '_prefFillLayer = { eachLayer: function (fn) { fn({ bringToBack: function () { calls.brought.push(\'fill\'); } }); } };',
    'darkOceanBg.bringToBack = function () { calls.brought.push(\'darkOcean\'); };',
    '_subareaGeoData = null; _subareaCentroids = null; _subareaBBoxes = null; _jivsmBedrockGrid = null;'
  ].join('\n'), ctx, { filename: 'app-late-recorders.js' });
  return { ctx, calls, pending };
}

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const ok = (doc) => ({ ok: true, json: async () => doc });
const subareaDoc = () => ({ type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { name: 'A' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] } },
  { type: 'Feature', properties: { name: 'B' }, geometry: { type: 'Polygon', coordinates: [[[10, 10], [12, 10], [12, 12], [10, 12], [10, 10]]] } }
] });
const columnDoc = () => ({ data: { a: 1, b: 2 }, res: 0.125, meta: { statistics: { meanDistinctLayers: 5 } } });
const answer = (pending, pick) => { for (const p of pending) p.resolve(pick(p.url)); };

test('the run gate: a run waits for the map and the datasets, then starts once; afterwards nothing is waited for', async () => {
  const { ctx, calls, pending } = sandbox();
  ctx.startCountdown();                                   // before the map is ready: nothing is fetched, the run is queued
  assert.equal(ctx.__started, 0);
  assert.deepEqual(calls.fetch, []);
  assert.equal(ctx._lateWaiters.length, 1);
  assert.equal(ctx.statusText.textContent, 'loading…');
  ctx.startCountdown();                                   // a second click does not queue twice
  assert.equal(ctx._lateWaiters.length, 1);
  ctx._mapReady = true;
  ctx.startCountdown();                                   // the map is ready: the prefetch starts, the run still waits
  assert.equal(ctx.__started, 0);
  assert.deepEqual(calls.fetch.slice().sort(), LATE_FILES.slice().sort());
  answer(pending, (url) => ok(url.endsWith('jma_subareas.json') ? subareaDoc() : Object.assign({ valid: true }, columnDoc())));
  await flush();
  assert.equal(ctx.__started, 1, 'the queued run started once the datasets were in');
  assert.equal(ctx._lateDataSettled, true);
  assert.equal(ctx._lateWaiters, null);
  assert.equal(calls.table, 0, 'no epicenter: no forecast table to refresh');
  ctx.startCountdown(); ctx.startCountdown();             // settled: every later request starts at once
  assert.equal(ctx.__started, 3);
  assert.equal(calls.fetch.length, 3, 'each dataset is requested once');
});

test('the datasets register as the boot path registered them; the subdivisions are computed and drawn on both basemap variants', async () => {
  const { ctx, calls, pending } = sandbox();
  ctx._mapReady = true; ctx._offlineDarkBuilt = true; ctx.epicenter = { lat: 35, lng: 139 };
  ctx.startCountdown();
  assert.deepEqual(calls.brought, [], 'nothing is re-stacked before the subdivisions arrive');
  answer(pending, (url) => (url.endsWith('jma_subareas.json') ? ok(subareaDoc()) : url.endsWith('jivsm-bedrock.json') ? ok({ valid: true, nx: 2 }) : ok(null)));
  await flush();
  assert.equal(ctx.__started, 1);
  assert.deepEqual(calls.bedrock, { doc: { valid: true, nx: 2 }, kind: 'jivsm-bedrock' });
  assert.equal(ctx._jivsmBedrockGrid.nx, 2);
  assert.equal(calls.jivsm, null, 'a failed download registers nothing');
  assert.deepEqual(Array.from(ctx._subareaCentroids, (c) => [c.id, c.lat, c.lng]), [['A', 1, 1], ['B', 11, 11]]);
  assert.deepEqual(Array.from(ctx._subareaBBoxes), [[0, 0, 2, 2], [10, 10, 12, 12]]);
  assert.equal(ctx._subareaLines.group, ctx.offlineBasemap);
  assert.equal(ctx._subareaLinesDark.group, ctx.offlineBasemapDark);
  assert.equal(calls.table, 1, 'a forecast table drawn before the arrival is refreshed');
  // the invalid grid: validated like every research grid, refused when it does not validate
  const { ctx: c2, calls: k2, pending: p2 } = sandbox();
  c2._mapReady = true; c2.startCountdown();
  answer(p2, (url) => (url.endsWith('jivsm-bedrock.json') ? ok({ valid: false }) : ok(null)));
  await flush();
  assert.equal(c2._jivsmBedrockGrid, null);
  assert.equal(k2.jivsm, null);
});

test('a failed download never strands a waiting run', async () => {
  const { ctx, calls, pending } = sandbox();
  ctx._mapReady = true;
  ctx.startCountdown();
  for (const p of pending) p.reject(new Error('offline'));
  await flush();
  assert.equal(ctx._lateDataSettled, true);
  assert.equal(ctx.__started, 1, 'the run starts without the optional datasets');
  assert.equal(ctx._subareaGeoData, null);
  assert.equal(ctx._subareaCentroids, null);
  assert.equal(calls.jivsm, null);
});

test('re-stacking sends every static layer to the back top last, so the bottom one ends bottom', async () => {
  const { ctx, calls, pending } = sandbox();
  ctx._mapReady = true; ctx._offlineDarkBuilt = true;
  ctx.startCountdown();
  answer(pending, (url) => (url.endsWith('jma_subareas.json') ? ok(subareaDoc()) : ok(null)));
  await flush();
  // light, top first: the lines, the land fill, the thin coast, the thick coast, the ocean — so the thick glow ends under
  // the thin border, the fill above both, the lines above the fill; then the dark variant, of which only the ocean exists
  assert.deepEqual(calls.brought, ['line:A', 'line:B', 'fill', 'coastThin', 'coastThick', 'ocean', 'line:A', 'line:B', 'darkOcean']);
  // a variant added back to the map (theme switch, return from a region) re-stacks on its 'add' event
  assert.deepEqual(ctx.offlineBasemap.listeners.map((l) => l[0]), ['add']);
  calls.brought.length = 0;
  ctx.offlineBasemap.listeners[0][1]();
  assert.deepEqual(calls.brought, ['line:A', 'line:B', 'fill', 'coastThin', 'coastThick', 'ocean']);
});
