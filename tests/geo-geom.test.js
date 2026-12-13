// ================================================================
//  tests/geo-geom.test.js — v7.2.1 B1 boot batch (2): public/geo-geom.js
//  replaces the bundled Turf (151 KB on the wire / 590 KB decoded, and the
//  only page script that built code with new Function()). The four
//  functions the app uses — bbox, centroid, point and
//  booleanPointInPolygon — must answer exactly as Turf 6.5.0 on the inputs
//  the app passes: every feature of the shipped boundary sets, the boundary
//  branches, and the edge cases (holes, a stale bbox member, unclosed
//  rings). Also locks the wiring: the page loads geo-geom.js before the
//  scripts that call it, no page script mentions Turf or builds code at run
//  time (the CSP dropped 'unsafe-eval' on that ground), the service worker
//  precaches it.
//  Run with:  node --test tests/geo-geom.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const turf = require('@turf/turf');
const G = require('../public/geo-geom.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const polygon = (coordinates) => ({ type: 'Polygon', coordinates });
const feature = (geometry, properties) => ({ type: 'Feature', properties: properties || {}, geometry });

// ------------------------------------------------------------------
//  Against Turf 6.5.0 on the shipped boundary sets
// ------------------------------------------------------------------
const DATASETS = ['japan_prefectures.geojson', 'jma_subareas.json', 'japan.json', 'region-areas-california.json', 'jma_eew_areas.json'];
const SAMPLES = 90;

/** A seeded sample of points of a polygonal feature: vertices and edge midpoints (on the boundary), a bbox grid, random points in the bbox. */
function samplePoints(f, n) {
  const [xmin, ymin, xmax, ymax] = G.bbox(f);
  const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
  const pts = [];
  const stride = Math.max(1, Math.ceil(ring.length / 12));
  for (let i = 0; i < ring.length && pts.length < 24; i += stride) {
    pts.push([ring[i][0], ring[i][1]]);
    if (i > 0) pts.push([(ring[i][0] + ring[i - 1][0]) / 2, (ring[i][1] + ring[i - 1][1]) / 2]);
  }
  for (let g = 0; g < 16; g++) pts.push([xmin + (xmax - xmin) * ((g % 4) + 0.5) / 4, ymin + (ymax - ymin) * (Math.floor(g / 4) + 0.5) / 4]);
  let state = 987654321 + Math.round(xmin * 1e4) * 7 + Math.round(ymin * 1e4);
  const rnd = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; };
  while (pts.length < n) pts.push([xmin + rnd() * (xmax - xmin), ymin + rnd() * (ymax - ymin)]);
  return pts;
}

test('bbox and centroid equal Turf on every feature and on the whole collection of the shipped boundary sets', () => {
  let features = 0, inside = 0, boundary = 0, checked = 0;
  for (const file of DATASETS) {
    const raw = JSON.parse(read('public/geojson/' + file));
    // a plain FeatureCollection, or a region pack whose boundaries sit under areas.features (the shape app.js reads)
    const doc = raw.type === 'FeatureCollection' ? raw : { type: 'FeatureCollection', features: raw.areas.features };
    assert.equal(doc.type, 'FeatureCollection', file);
    assert.ok(Array.isArray(doc.features) && doc.features.length > 0, file);
    assert.deepEqual(G.bbox(doc), turf.bbox(doc), file + ' collection bbox');
    assert.deepEqual(G.centroid(doc), turf.centroid(doc), file + ' collection centroid');
    for (const f of doc.features) {
      const label = file + ' ' + (f.properties && (f.properties.name || f.properties.nam || f.properties.code) || '');
      features++;
      assert.deepEqual(G.bbox(f), turf.bbox(f), label + ' bbox');
      assert.deepEqual(G.centroid(f), turf.centroid(f), label + ' centroid');
      assert.equal(G.centroid(f).properties === undefined || typeof G.centroid(f).properties === 'object', true);
      for (const pt of samplePoints(f, SAMPLES)) {
        const a = turf.booleanPointInPolygon(turf.point(pt), f), b = G.booleanPointInPolygon(G.point(pt), f);
        const a2 = turf.booleanPointInPolygon(turf.point(pt), f, { ignoreBoundary: true }), b2 = G.booleanPointInPolygon(G.point(pt), f, { ignoreBoundary: true });
        assert.equal(b, a, label + ' ' + pt);
        assert.equal(b2, a2, label + ' ' + pt + ' ignoreBoundary');
        checked++; if (a) inside++; if (a !== a2) boundary++;
      }
    }
  }
  assert.equal(features, 488);   // 47 prefectures, 194 JMA subdivisions, the land polygon, 58 California counties, 188 JMA EEW areas
  assert.ok(checked > 40000 && inside > 12000 && boundary > 2000, { checked, inside, boundary });   // both branches were really exercised
});

// ------------------------------------------------------------------
//  Edge cases, against Turf and against closed-form answers
// ------------------------------------------------------------------
const squareWithHole = feature(polygon([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[3, 3], [7, 3], [7, 7], [3, 7], [3, 3]]]));
const twoParts = feature({ type: 'MultiPolygon', coordinates: [[[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]], [[[[20, 20], [24, 20], [24, 24], [20, 24], [20, 20]]]]] });

test('point in polygon: interior, hole, hole boundary, outer boundary, corners; ignoreBoundary; the same answers as Turf', () => {
  const cases = [
    [[1, 1], true, true], [[5, 5], false, false],          // interior; in the hole
    [[0, 0], true, false], [[10, 5], true, false], [[0, 5], true, false],      // corners and edges of the outer ring
    [[3, 3], true, false], [[5, 3], true, false],                            // on the hole's ring: inside the polygon
    [[-0.001, 5], false, false], [[11, 11], false, false],                   // outside
    [[5, 0.5], true, true], [[5, 2.999], true, true]                          // between the hole and the outer ring
  ];
  for (const [pt, plain, strict] of cases) {
    const p = G.point(pt), t = turf.point(pt);
    assert.equal(G.booleanPointInPolygon(p, squareWithHole), plain, String(pt));
    assert.equal(G.booleanPointInPolygon(p, squareWithHole, { ignoreBoundary: true }), strict, String(pt) + ' ignoreBoundary');
    assert.equal(turf.booleanPointInPolygon(t, squareWithHole), plain, 'turf ' + pt);
    assert.equal(turf.booleanPointInPolygon(t, squareWithHole, { ignoreBoundary: true }), strict, 'turf ' + pt + ' ignoreBoundary');
  }
  // a point on the hole's ring with ignoreBoundary: Turf's hole test inverts the flag, so the point counts as in the hole → outside
  assert.equal(G.booleanPointInPolygon(G.point([5, 3]), squareWithHole, { ignoreBoundary: true }), false);
  // both parts of a multi-polygon
  for (const pt of [[1, 1], [21, 21]]) assert.equal(G.booleanPointInPolygon(G.point(pt), twoParts), turf.booleanPointInPolygon(turf.point(pt), twoParts), String(pt));
  for (const pt of [[10, 10], [12, 22], [5, 20]]) assert.equal(G.booleanPointInPolygon(G.point(pt), twoParts), false, String(pt));
  // a bare geometry and a bare coordinate pair are accepted the way Turf accepts them
  assert.equal(G.booleanPointInPolygon([5, 1], squareWithHole.geometry), true);
  assert.equal(G.booleanPointInPolygon([5, 1], squareWithHole.geometry), turf.booleanPointInPolygon([5, 1], squareWithHole.geometry));
  assert.equal(G.booleanPointInPolygon(G.point([5, 1]), squareWithHole.geometry), true);
  // the required arguments
  assert.throws(() => G.booleanPointInPolygon(null, squareWithHole), /point is required/);
  assert.throws(() => G.booleanPointInPolygon(G.point([0, 0]), null), /polygon is required/);
  // a degenerate polygon throws (the app's call sites catch it and skip the feature), as Turf does
  assert.throws(() => G.booleanPointInPolygon(G.point([0, 0]), feature(polygon([]))));
  assert.throws(() => turf.booleanPointInPolygon(turf.point([0, 0]), feature(polygon([]))));
});

test('a bbox member on the polygon short-circuits exactly as in Turf (a point outside it is outside, whatever the ring says)', () => {
  const stale = Object.assign(feature(polygon([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]])), { bbox: [0, 0, 5, 10] });
  assert.equal(G.booleanPointInPolygon(G.point([7, 5]), stale), false);
  assert.equal(G.booleanPointInPolygon(G.point([7, 5]), stale), turf.booleanPointInPolygon(turf.point([7, 5]), stale));
  assert.equal(G.booleanPointInPolygon(G.point([2, 5]), stale), true);
  assert.equal(G.bbox(stale)[2], 10);                                   // bbox is computed from the coordinates, never read from the member
});

test('centroid, bbox and point: closed-form answers and Turf on every geometry type', () => {
  const triangle = feature(polygon([[[0, 0], [6, 0], [0, 3], [0, 0]]]));   // closing coordinate excluded
  assert.deepEqual(G.centroid(triangle).geometry.coordinates, [2, 1]);
  assert.deepEqual(turf.centroid(triangle).geometry.coordinates, [2, 1]);
  assert.deepEqual(G.bbox(triangle), [0, 0, 6, 3]);
  assert.deepEqual(G.centroid(squareWithHole).geometry.coordinates, [5, 5]);
  // a collection is the mean over every feature's coordinates — what the region pack code passes
  const coll = { type: 'FeatureCollection', features: [feature(polygon([[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]])), feature({ type: 'Point', coordinates: [10, 10] })] };
  assert.deepEqual(G.centroid(coll), turf.centroid(coll));
  assert.deepEqual(G.bbox(coll), [0, 0, 10, 10]);
  assert.deepEqual(G.centroid(coll).geometry.coordinates, [14 / 5, 14 / 5]);
  for (const geometry of [
    { type: 'LineString', coordinates: [[1, 2], [3, 4], [-5, 6]] },
    { type: 'MultiLineString', coordinates: [[[1, 2], [3, 4]], [[0, 0], [7, -1]]] },
    { type: 'MultiPoint', coordinates: [[1, 2], [3, -4]] },
    { type: 'Point', coordinates: [1, 2] },
    { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[0, 0], [5, 5]] }] },
    { type: 'MultiPolygon', coordinates: twoParts.geometry.coordinates }
  ]) {
    assert.deepEqual(G.bbox(geometry), turf.bbox(geometry), geometry.type + ' bbox');
    assert.deepEqual(G.centroid(geometry), turf.centroid(geometry), geometry.type + ' centroid');
  }
  // an unclosed ring is closed implicitly for the point test and costs no coordinate to the centroid
  const open = feature(polygon([[[0, 0], [4, 0], [4, 4], [0, 4]]]));
  assert.equal(G.booleanPointInPolygon(G.point([1, 1]), open), true);
  assert.equal(G.booleanPointInPolygon(G.point([1, 1]), open), turf.booleanPointInPolygon(turf.point([1, 1]), open));
  assert.deepEqual(G.centroid(open), turf.centroid(open));
  // (Turf always drops a ring's last coordinate for the centroid, closing or not; mirrored — the shipped rings are closed)
  assert.deepEqual(G.centroid(open).geometry.coordinates, [8 / 3, 4 / 3]);
  // point(): a bare point feature with an empty properties object, as Turf builds it
  assert.deepEqual(G.point([1.5, -2.5], { a: 1 }), turf.point([1.5, -2.5], { a: 1 }));
  assert.deepEqual(Object.keys(G.point([1, 2])), ['type', 'properties', 'geometry']);
  assert.deepEqual(G.centroid(triangle, { properties: { id: 7 } }).properties, { id: 7 });
});

test('the module is a UMD: a browser global from the page script, a CommonJS export under node', () => {
  const sandbox = { self: {} };
  vm.runInNewContext(read('public/geo-geom.js'), sandbox, { filename: 'geo-geom.js' });
  // in a page self === window: the classic script puts the module there
  assert.deepEqual(Object.keys(sandbox.self.GeoGeom).sort(), ['bbox', 'booleanPointInPolygon', 'centroid', 'coordEach', 'point']);
  assert.equal(typeof sandbox.self.GeoGeom.booleanPointInPolygon, 'function');
  assert.deepEqual(Object.keys(G).sort(), ['bbox', 'booleanPointInPolygon', 'centroid', 'coordEach', 'point']);
  assert.ok(fs.statSync(path.join(ROOT, 'public', 'geo-geom.js')).size < 8 * 1024, 'about a hundred lines, not a bundle');
});

// ------------------------------------------------------------------
//  Wiring: the page loads geo-geom.js, nothing mentions Turf or builds code
// ------------------------------------------------------------------
const PAGE_SCRIPTS = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.js')).map((f) => 'public/' + f)
  .concat(['public/leaflet/leaflet.js', 'three.min.js', 'OrbitControls.js'].filter((f) => fs.existsSync(path.join(ROOT, f))));

test('wiring: geo-geom.js is loaded where turf.min.js was, ahead of every caller; no page script mentions Turf', () => {
  const html = read('public/index.html');
  const tag = /<script src="geo-geom\.js\?v=[0-9a-f]{6}"><\/script>/;
  assert.match(html, tag);
  assert.doesNotMatch(html, /turf/i);
  const at = html.search(tag);
  for (const caller of ['app.js', 'rt-demo.js', 'rt-eew.js']) assert.ok(at < html.indexOf('<script src="' + caller + '?v='), caller + ' loads after geo-geom.js');
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'turf')), false, 'the vendored Turf bundle is gone');
  const callers = ['public/app.js', 'public/rt-demo.js', 'public/rt-eew.js'];
  for (const f of callers) {
    const s = read(f);
    assert.doesNotMatch(s, /\bturf\b/i, f + ' mentions Turf');
    assert.match(s, /GeoGeom\./, f + ' uses GeoGeom');
    for (const m of s.matchAll(/GeoGeom\.([A-Za-z]+)\(/g)) assert.ok(['bbox', 'centroid', 'point', 'booleanPointInPolygon'].includes(m[1]), f + ' calls GeoGeom.' + m[1]);
  }
  // every call site the batch replaced is a call on the native module (25 in app.js, 3 in rt-demo.js, 1 in rt-eew.js)
  assert.equal((read('public/app.js').match(/GeoGeom\.(bbox|centroid|point|booleanPointInPolygon)\(/g) || []).length, 25);
  assert.equal((read('public/rt-demo.js').match(/GeoGeom\.(bbox|centroid|point|booleanPointInPolygon)\(/g) || []).length, 3);
  assert.equal((read('public/rt-eew.js').match(/GeoGeom\.(bbox|centroid|point|booleanPointInPolygon)\(/g) || []).length, 1);
  // the help text names the module that decides land or sea
  assert.doesNotMatch(read('public/i18n-help.js'), /turf/i);
  assert.match(read('public/i18n-help.js'), /geo-geom\.js/);
  // the service worker precaches it (turf.min.js was only ever runtime-cached)
  assert.match(read('public/sw.js'), /'geo-geom\.js',/);
  assert.doesNotMatch(read('public/sw.js'), /['"][^'"\n]*turf/i);   // no Turf entry in the precache list
});

test('no page script builds code at run time: the CSP needs no unsafe-eval', () => {
  const dynamic = /\bnew\s+Function\s*\(|[\s;(+,=!?]\s*eval\s*\(/;
  // comments are not code (the scheme's own comments mention new Function); "http://" is not a comment either
  const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(?<!:)\/\/[^\n]*/g, ' ');
  for (const f of PAGE_SCRIPTS) assert.doesNotMatch(code(read(f)), dynamic, f + ' evaluates code at run time');
  const csp = /'Content-Security-Policy': "([^"]+)"/.exec(read('server.js'));
  assert.ok(csp, 'the header is defined');
  const policy = csp[1];
  assert.match(policy, /^default-src 'self'; script-src 'self' 'unsafe-inline';/);   // inline stays: index.html embeds versioned URLs
  assert.doesNotMatch(policy, /unsafe-eval/);
  assert.match(policy, /object-src 'none'; base-uri 'self'$/);   // the other locks stay
});
