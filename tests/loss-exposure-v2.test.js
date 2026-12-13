// ================================================================
//  tests/loss-exposure-v2.test.js — v7.2.1 C3 follow-up (5): the
//  COMPLETE building exposure of all 58 California counties (one grouped
//  statistic query per shard) and the county portfolio loss under the
//  Hazus general-building-stock rule for RES1.
//  Locks: the server-side SQL and request specs, the shard rule and the
//  off-line grid, the completeness / kill / overflow predicates, the
//  assembly on a synthetic journal (rollups, the centroid mean, the guards
//  against a foreign grid, a count mismatch and unexpected keys), the
//  scorecard's pure functions, the pinned data file, the preregistration
//  headers (v2 frozen before the first run; the v1 diagnosis correction)
//  and the frozen report (verdicts frozen as measured).
//  Run with:  node --test tests/loss-exposure-v2.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..');
const V1 = require('../tools/build-exposure-california.js');
const V2 = require('../tools/build-exposure-california-v2.js');
const S1 = require('../tools/scorecard-loss-california-exposure.js');
const S2 = require('../tools/scorecard-loss-california-exposure-v2.js');
const V1_EXPOSURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json'), 'utf8'));
const EXPOSURE_PATH = path.join(ROOT, 'tools', 'data', 'exposure-california-nsi-v2.json');
const REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-exposure-v2-report.json');
const YEARS = Object.keys(V1.YEAR_BINS);

/** A journaled response body, as it comes off the wire (undefined keys are dropped, numbers stay doubles). */
const response = (features) => JSON.parse(JSON.stringify({ objectIdFieldName: 'fid', features }));
const row = (attributes) => ({ attributes });

test('server-side SQL: the v1 predicates verbatim, the class rule as one CASE, the request specs', () => {
  assert.equal(V2.classSql(), "CASE WHEN occtype LIKE 'RES1%' THEN 'RES1' WHEN occtype LIKE 'RES3%' THEN 'RES3A-F' ELSE occtype END");
  for (const g of V2.GEOMS) assert.ok(V2.geometrySql().includes(`WHEN ${V1.GEOMETRY[g]} THEN '${g}'`), g);
  for (const y of YEARS) assert.ok(V2.yearSql().includes(`WHEN ${V1.YEAR_BINS[y]} THEN '${y}'`), y);
  assert.deepEqual(V2.GEOMS.slice(0, 4), ['w1conv', 'w1eng', 'le2gt5000', 'le2null']);   // the four low-rise bins, once wood-only
  // the four low-rise bins partition v1\'s le2 for every material: no record and no overlap
  assert.deepEqual(V2.GEOMS.slice(4), ['s3', 's4_7', 's8p']);
  const r = V2.requests();
  assert.deepEqual(r.totals.outStatistics.map((s) => s.outStatisticFieldName), ['county__count', 'county__sqft', 'county__pack', 'county__value']);
  assert.equal(r.totals.outStatistics[2].onStatisticField, '4294967296 + FLOOR(COALESCE(sqft, 0))');
  assert.deepEqual(r.cross.outStatistics.map((s) => [s.statisticType, s.onStatisticField, s.outStatisticFieldName]),
    [['count', '*', 'cell__count'], ['sum', 'sqft', 'cell__sqft'], ['sum', 'val_struct', 'cell__value']]);
  assert.equal(r.cross.maxRecordCountFactor, 4);
  assert.equal(V2.GROUP_CAP, 8000);
  assert.deepEqual(r.centroid.outStatistics.map((s) => [s.statisticType, s.onStatisticField, s.outStatisticFieldName]),
    [['avg', 'x', 'county__x'], ['avg', 'y', 'county__y'], ['count', '*', 'county__count']]);
});

test('shard rule, pinned grid and the off-line grid', () => {
  assert.deepEqual([100, 300000, 350000, 350001, 995000, 1300000, 1300001, 2551173, null].map(V2.shardsFor), [1, 1, 1, 3, 3, 3, 5, 5, 5]);
  const cells = V2.gridOf('-118.9449,32.8006,-117.6505,34.82253', 3);
  assert.equal(cells.length, 9);
  assert.deepEqual(cells.map((c) => c.part), ['s0-0', 's0-1', 's0-2', 's1-0', 's1-1', 's1-2', 's2-0', 's2-1', 's2-2']);
  // neighbouring cells share an edge bit for bit (no gap, no overlap except the line itself)
  const e = (i, k) => cells[i].envelope.split(',')[k];
  // (s<column>-<row>: the cells come column by column)
  for (const [a, b] of [[0, 3], [3, 6], [1, 4], [4, 7], [2, 5], [5, 8]]) assert.equal(e(a, 2), e(b, 0), 'vertical line ' + a + '-' + b);
  for (const [a, b] of [[0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8]]) assert.equal(e(a, 3), e(b, 1), 'horizontal line ' + a + '-' + b);
  // interior lines sit 1e-7 degrees off the exact fraction; the outer frame is the county envelope
  const corner = cells[0].envelope.split(',').map(Number);
  assert.ok(Math.abs(corner[2] - (-118.9449 + 1.2944 / 3) - 1e-7) < 1e-12 && Math.abs(corner[3] - (32.8006 + 2.02193 / 3) - 1e-7) < 1e-12);
  assert.equal(cells[0].envelope.split(',')[0], '-118.9449');
  assert.equal(cells[8].envelope.split(',')[2], '-117.6505');
  const quarters = V2.gridOf(cells[4].envelope, 2);
  assert.deepEqual(quarters.map((q) => q.part), ['s0-0', 's0-1', 's1-0', 's1-1']);
  assert.equal(quarters[0].envelope.split(',')[2], quarters[2].envelope.split(',')[0]);   // s0-0 | s1-0
  assert.equal(quarters[0].envelope.split(',')[3], quarters[1].envelope.split(',')[1]);   // s0-0 / s0-1
  assert.equal(V2.MAX_DEPTH, 4);
});

test('completeness, kill and overflow predicates', () => {
  const ok = (name, attrs) => V2.isComplete(response([row(attrs)]), name);
  assert.equal(ok('totals', { county__count: 12, county__sqft: 1.5, county__pack: 12 * V1.PACK + 1, county__value: 2 }), true);
  assert.equal(ok('totals', { county__count: 12 }), false);                                   // a statistic missing
  assert.equal(V2.isComplete(response([]), 'totals'), true);                                  // an empty selection
  assert.equal(V2.isComplete({ error: { code: 400, details: ['Unable to perform query. Please check your parameters.'] } }, 'totals'), false);
  assert.equal(ok('centroid', { county__x: 1, county__y: 2, county__count: 3 }), true);
  assert.equal(V2.isComplete(response([row({ county__x: 1, county__y: 2, county__count: 3 }), row({ county__x: 1, county__y: 2, county__count: 3 })]), 'centroid'), false);
  const crossRow = (a) => row(Object.assign({ cell__count: 1, cell__sqft: 10, cell__value: 20, bldgtype: 'W', EXPR_1: 'RES1', EXPR_2: 'w1conv', EXPR_3: 'y2003p' }, a));
  assert.equal(V2.isComplete(response([crossRow({})]), 'cross'), true);
  assert.equal(V2.isComplete(response([crossRow({})]), 'cross'), true);
  assert.equal(V2.isComplete(response([crossRow({ extra: 1 })]), 'cross'), false);              // an unexpected key
  assert.equal(V2.isComplete(response([crossRow({ EXPR_3: undefined })]), 'cross'), false);     // JSON drops undefined: six keys only
  // the kill: the service gives up after about 55 s (HTTP 200 with an error body), or the socket times out
  const kill = { error: { code: 400, message: '', details: ['Unable to perform query. Please check your parameters.'] } };
  assert.equal(V2.isKill(kill, {}), true);
  assert.equal(V2.isKill(null, { error: 'timeout' }), true);
  assert.equal(V2.isKill({ error: { code: 400, details: ["'where' parameter is invalid"] } }, {}), false);   // a bad request is not a kill
  assert.equal(V2.isOverflow(Object.assign(response([crossRow({})]), { exceededTransferLimit: true }), 'cross'), true);
  assert.equal(V2.isOverflow(response(new Array(8000).fill(crossRow({}))), 'cross'), true);
  assert.equal(V2.isOverflow(response([crossRow({})]), 'cross'), false);
  assert.equal(V2.isOverflow(Object.assign(response([]), { exceededTransferLimit: true }), 'totals'), false); // only the cross-tabulation can overflow
});

// ------------------------------------------------------------------
//  Assembly on a synthetic journal
// ------------------------------------------------------------------
const GEOMETRY = { '99999': { label: 'Synthetic', envelope: '0,0,2,2' } };
const write = (root, file, body) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), JSON.stringify(body)); };
const CROSS = (cls, mat, geom, year, count, sqft, value) => row({ cell__count: count, cell__sqft: sqft, cell__value: value, bldgtype: mat, EXPR_1: cls, EXPR_2: geom, EXPR_3: year });
const TOTALS = (count, sqft, value) => response([row({ county__count: count, county__sqft: count ? sqft : null, county__pack: count ? count * V1.PACK + Math.floor(sqft) : null, county__value: count ? value : null })]);
const CENTROID = (x, y, n) => response(n ? [row({ county__x: x, county__y: y, county__count: n })] : []);
/** A two-by-two county whose south-west cell was quartered; ten structures, every figure consistent between the three requests. */
function syntheticJournal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nsi-v2-'));
  const w = (file, body) => write(root, '99999/' + file, body);
  w('grid@pinned.json', { grid: 2, count: 10 });
  w('count@all.json', response([row({ county__count: 10 })]));
  w('wholec@all.json', response([row({ county__count: 10 })]));
  w('totals@s0-0.json', TOTALS(3, 3000.5, 30001));
  w('totals@s0-1.json', TOTALS(4, 4000.25, 40000));
  w('totals@s1-0q0-0.json', TOTALS(1, 1000, 10000));     // quartered: leaves only, the coarse response was never journaled
  w('totals@s1-0q1-1.json', TOTALS(0, 0, 0));            // an empty quarter answers with null sums
  w('totals@s1-1.json', TOTALS(2, 2000, 20000));
  w('cross@s0-0.json', response([CROSS('RES1', 'W', 'w1conv', 'y2003p', 2, 2000, 20000.4), CROSS('RES1', 'W', 'w1eng', 'lt1940', 1, 1000.5, 10000.6)]));
  w('cross@s0-1.json', response([CROSS('RES1', 'M', 's3', null, 2, 2000, 20000), CROSS('RES1', 'M', 'le2gt5000', 'y1976_1994', 2, 2000.25, 20000)]));
  w('cross@s1-0q0-0.json', response([CROSS('COM1', 'C', 's3', 'y1995_2002', 1, 1000, 10000)]));
  w('cross@s1-0q1-1.json', response([]));
  w('cross@s1-1.json', response([CROSS('RES6', 'H', 'le2null', 'y2003p', 2, 2000, 20000)]));
  w('centroid@s0-0.json', CENTROID(0.5, 1.5, 3));
  w('centroid@s0-1.json', CENTROID(1.5, 1.5, 4));
  w('centroid@s1-0q0-0.json', CENTROID(0.25, 0.25, 1));
  w('centroid@s1-0q1-1.json', CENTROID(0, 0, 0));
  w('centroid@s1-1.json', CENTROID(1.5, 0.5, 2));
  return root;
}

test('assembly: shard sums, the count-weighted centroid, and every record in its level', () => {
  const root = syntheticJournal();
  try {
    const sha = {};
    const county = V2.assembleCounty('99999', GEOMETRY, sha, root);
    assert.deepEqual(county.total, { count: 10, sqft: 10000.75, valueUsd: 100001 });
    assert.deepEqual(county.packedTotal, { sqft: 10000, truncation: 0.75 });   // whole square feet per structure, summed per part; what the flooring left out
    assert.equal(county.wholeEnvelopeCount, 10);
    assert.equal(county.grid, 2);
    // the part means of x / y weighted by their counts (the empty quarter counts nothing)
    assert.deepEqual(county.centroid, { lat: (1.5 * 3 + 1.5 * 4 + 0.25 * 1 + 0.5 * 2) / 10, lng: (0.5 * 3 + 1.5 * 4 + 0.25 * 1 + 1.5 * 2) / 10, structures: 10 });
    assert.deepEqual(county.parts, { totals: 5, cross: 5, centroid: 5 });
    assert.equal(county.crossRows, 6);
    assert.deepEqual(Object.keys(sha).sort(), fs.readdirSync(path.join(root, '99999')).sort());
    assert.deepEqual(county.unclassified, {});
    const res1 = county.classes.RES1;
    assert.deepEqual([res1.count, res1.sqft], [7, 7000.75]);
    assert.ok(Math.abs(res1.valueUsd - 70001) < 1e-9);
    // wood: two known-year cells with their values in whole dollars; masonry: one known-year cell and one of unknown year
    assert.deepEqual(res1.materials.W.geometries.w1conv, { count: 2, sqft: 2000, years: { y2003p: { count: 2, sqft: 2000, valueUsd: 20000 } } });
    assert.deepEqual(res1.materials.W.geometries.w1eng, { count: 1, sqft: 1000.5, years: { lt1940: { count: 1, sqft: 1000.5, valueUsd: 10001 } } });
    assert.deepEqual([res1.materials.W.count, res1.materials.W.sqft, Object.keys(res1.materials.W)], [3, 3000.5, ['count', 'sqft', 'valueUsd', 'geometries']]);
    assert.deepEqual(res1.materials.M.geometries.s3, { count: 2, sqft: 2000, years: null });
    assert.deepEqual(res1.materials.M.geometries.le2gt5000, { count: 2, sqft: 2000.25, years: { y1976_1994: { count: 2, sqft: 2000.25, valueUsd: 20000 } } });
    assert.deepEqual(Object.keys(res1.materials.M.geometries), ['le2gt5000', 's3']);   // cells are assembled in key order
    assert.equal(res1.materials.M.count, 4);
    assert.equal(res1.otherMaterials, undefined);
    assert.deepEqual([county.classes.COM1.count, county.classes.COM1.materials.C.count, county.classes.RES6.materials.H.geometries.le2null.years.y2003p.valueUsd], [1, 1, 20000]);
    // a geometry bin carries no value of its own
    assert.equal('valueUsd' in county.classes.RES6.materials.H.geometries.le2null, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('assembly: unknown height, another wall material and an unclassified occupancy stay visible in the totals of their level', () => {
  const root = syntheticJournal();
  try {
    write(root, '99999/cross@s1-1.json', response([
      CROSS('COM1', 'W', null, 'lt1940', 1, 1000, 10000),        // unknown height
      CROSS('COM1', 'X', 'w1eng', 'y2003p', 1, 1000, 10000)        // a wall material outside W / M / C / S / H
    ]));
    write(root, '99999/cross@s1-0q1-1.json', response([CROSS('RES9', 'W', 'w1conv', 'y2003p', 1, 1000, 10000)]));   // outside the 28 classes
    const county = V2.assembleCounty('99999', GEOMETRY, {}, root);
    const com1 = county.classes.COM1;
    assert.deepEqual(com1.materials.W.unknownHeight, { count: 1, sqft: 1000, valueUsd: 10000 });
    assert.deepEqual(Object.keys(com1.materials.W.geometries), []);
    assert.deepEqual(com1.otherMaterials, { X: { count: 1, sqft: 1000, valueUsd: 10000 } });
    assert.deepEqual([com1.count, com1.sqft], [3, 3000]);
    assert.deepEqual(county.unclassified, { RES9: { count: 1, sqft: 1000, valueUsd: 10000 } });
    assert.equal(county.classes.RES6, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('assembly guards: a shard journaled both quartered and unquartered, and a packed statistic that disagrees with its part, throw', () => {
  // Los Angeles s3-2 was journaled both ways by concurrent fetch processes; summed twice it made the cells overrun the county
  for (const name of ['totals', 'cross', 'centroid']) {
    const root = syntheticJournal();
    try {
      const body = name === 'totals' ? TOTALS(1, 1000, 10000) : name === 'cross' ? response([CROSS('RES6', 'H', 'le2null', 'y2003p', 1, 1000, 10000)]) : CENTROID(0.25, 0.25, 1);
      write(root, '99999/' + name + '@s1-0.json', body);                                     // the unquartered shard beside its quarter leaves
      assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /s1-0\.json and its quarter \S+s1-0q0-0\.json are both journaled \(the shard would be summed twice\)/, name);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
  let root = syntheticJournal();
  try {
    write(root, '99999/totals@s1-0q0-0q1-1.json', TOTALS(1, 1000, 10000));                   // a quarter of a quarter beside its parent
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /are both journaled/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  // the packed statistic of a part (count x 2^32 + whole square feet) against the part's own count and area:
  // an area the truncation could not make up, a negative remainder, a negative truncation, a truncation above the structure count
  for (const [count, sqft, pack] of [[4, 4000.25, 4 * V1.PACK + 9999], [4, 4000.25, 3 * V1.PACK + 4000], [4, 4000.25, 4 * V1.PACK + 4000.75], [4, 4000.25, 4 * V1.PACK + 3000]]) {
    root = syntheticJournal();
    try {
      write(root, '99999/totals@s0-1.json', response([row({ county__count: count, county__sqft: sqft, county__pack: pack, county__value: 40000 })]));
      assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /the packed statistic of a totals part disagrees with its plain count and floor area/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('assembly guards: a foreign grid leaf, a count mismatch, an unexpected key and a centroid that does not cover the stock all throw', () => {
  let root = syntheticJournal();
  try {
    write(root, '99999/cross@s2-0.json', response([]));
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /not a leaf of the pinned 2 x 2 grid/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  root = syntheticJournal();
  try {
    write(root, '99999/count@all.json', response([row({ county__count: 11 })]));
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /shard totals count 10 structures, the whole envelope 11/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nsi-v2-'));
  try {
    write(root, '99999/grid@pinned.json', { grid: 2, count: 10 });
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /journal incomplete/);   // nothing journaled but the pin
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  root = syntheticJournal();
  try {
    write(root, '99999/cross@s0-0.json', response([row({ cell__count: 1, cell__sqft: 10, cell__value: 20, occtype: 'RES1', bldgtype: 'W', EXPR_1: 'w1conv', EXPR_2: 'y2003p' })]));
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /unexpected group keys EXPR_1,EXPR_2,bldgtype,occtype/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  root = syntheticJournal();
  try {
    write(root, '99999/centroid@s0-0.json', CENTROID(0.5, 1.5, 2));
    assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), /centroid parts count 9 structures, the totals 10/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  // the server's CASE answers a known bin or nothing: a v1-style bin or an unknown year is refused, never sorted into a remainder
  for (const [bad, message] of [[CROSS('RES1', 'W', 'le2', 'y2003p', 1, 1000, 10000), /unexpected geometry bin le2/], [CROSS('RES1', 'W', 'w1conv', 'y1999', 1, 1000, 10000), /unexpected year bin y1999/]]) {
    root = syntheticJournal();
    try {
      write(root, '99999/cross@s1-1.json', response([bad]));
      assert.throws(() => V2.assembleCounty('99999', GEOMETRY, {}, root), message);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

// ------------------------------------------------------------------
//  Scorecard pure functions
// ------------------------------------------------------------------
test('spearman: monotone, reversed, ties', () => {
  assert.equal(S2.spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(S2.spearman([1, 2, 3, 4], [40, 30, 20, 10]), -1);
  assert.equal(S2.spearman([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.8);                    // two adjacent swaps: 1 - 6*4/120
  assert.ok(Math.abs(S2.spearman([1, 1, 2, 3], [5, 5, 5, 9]) - 3 / Math.sqrt(13.5)) < 1e-15);
});

const cell = (count, sqft, valueUsd) => ({ count, sqft, valueUsd: valueUsd == null ? undefined : valueUsd });
/** A county in the v2 shape: classes occ: [count, sqft, valueUsd, { material: [sqft, valueUsd, { geometry: [sqft, { year: [count, sqft, value] } | null] }] }] (class counts are given, as the builder does not derive them). */
function v2County(spec) {
  const classes = {};
  for (const occ in spec.classes) {
    const [count, sqft, valueUsd, mats] = spec.classes[occ];
    const materials = {};
    for (const m in mats) {
      const [msqft, mvalue, geoms] = mats[m];
      const geometries = {};
      for (const g in geoms) {
        const [gsqft, years] = geoms[g];
        const ycells = years ? Object.fromEntries(Object.entries(years).map(([y, c]) => [y, cell(c[0], c[1], c[2])])) : null;
        geometries[g] = { count: ycells ? Object.values(ycells).reduce((t, c) => t + c.count, 0) : 0, sqft: gsqft, years: ycells };
      }
      materials[m] = { count: Object.values(geometries).reduce((t, g) => t + g.count, 0), sqft: msqft, valueUsd: mvalue, geometries };
    }
    classes[occ] = { count, sqft, valueUsd, materials };
  }
  return Object.assign({ label: 'S', centroid: { lat: 1, lng: 1 }, packedTotal: { sqft: spec.total.sqft, truncation: 0 }, wholeEnvelopeCount: spec.total.count, unclassified: {} }, spec, { classes });
}
const oneClass = (count, sqft, valueUsd, extra) => v2County(Object.assign({ total: { count, sqft, valueUsd }, classes: { RES1: [count, sqft, valueUsd, { W: [sqft, valueUsd, { w1conv: [sqft, { y2003p: [count, sqft, valueUsd] }] }] }] } }, extra || {}));

test('county facts: partition, unsplit share, value deviation and the RES1 non-wood share on synthetic counties', () => {
  // RES1: 4 wood structures in a known year, 1 masonry in a known year and 200 sq ft of masonry of unknown year;
  // COM1 concrete: $200 and $50 per sq ft around a $100 mean
  const s = v2County({ total: { count: 9, sqft: 1000, valueUsd: 100000 }, classes: {
    RES1: [6, 700, 70000, {
      W: [400, 40000, { w1conv: [400, { y2003p: [4, 400, 40000] }] }],
      M: [300, 30000, { s3: [200, null], le2: [100, { y1976_1994: [1, 100, 10000] }] }]
    }],
    COM1: [3, 300, 30000, { C: [300, 30000, { le2: [300, { lt1940: [1, 100, 20000], y2003p: [2, 200, 10000] }] }] }]
  } });
  const f = S2.countyFacts({ counties: { '99999': s } }, '99999');
  assert.deepEqual(f.cells, { count: 9, sqft: 1000, valueUsd: 100000 });
  assert.equal(f.partition.countExact, true);
  assert.equal(f.partition.sqftRelDiff, 0);
  assert.equal(f.partition.valueRelDiff, 0);
  assert.equal(f.partition.packedConsistent, true);
  assert.equal(f.partition.shardsMatchWholeEnvelope, true);
  assert.equal(f.partition.v1CountAgrees, null);                 // no frozen v1 count passed: nothing held against it
  assert.equal(f.partition.pass, true);
  assert.equal(f.unsplitFloorShare, 0.2);                      // 200 sq ft of unknown year, none of unknown height
  // COM1 C: mean $/sq ft = 30000/300 = 100; relative deviations |200-100|/100 over 100 sq ft and |50-100|/100 over 200 sq ft = 200,
  // floor-area weighted over every known-year cell of the county (800 sq ft; the other cells sit on their material mean)
  assert.ok(Math.abs(f.valueDeviation - 200 / 800) < 1e-12);
  assert.equal(f.res1NonWoodShare, 300 / 700);
  assert.equal(f.woodFloorShare, 0.4);
  assert.equal(f.residentialValueShare, 0.7);
  assert.equal(f.unclassifiedFloorShare, 0);
  // the cells do not reach the county total: one structure and 100 sq ft short
  const f2 = S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { total: { count: 10, sqft: 1100, valueUsd: 100000 } }) } }, '99999');
  assert.equal(f2.partition.countExact, false);
  assert.ok(Math.abs(f2.partition.sqftRelDiff - 100 / 1100) < 1e-15);
  assert.equal(f2.partition.pass, false);
  // the packed floor area is not the county's within the per-structure truncation; a truncation above the structure count
  const f4 = S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { packedTotal: { sqft: 900, truncation: 0 } }) } }, '99999');
  assert.equal(f4.partition.packedConsistent, false);
  assert.equal(f4.partition.pass, false);
  assert.equal(S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { packedTotal: { sqft: 990, truncation: 10 } }) } }, '99999').partition.packedConsistent, false);
  assert.equal(S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { packedTotal: { sqft: 995.5, truncation: 4.5 } }) } }, '99999').partition.packedConsistent, true);
  // the frozen v1 count (a shard sum on other grid lines): equal passes, unequal fails, absent is not held against the county
  const v1 = (n) => S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { wholeEnvelopeCount: null }) } }, '99999', { '99999': n }).partition;
  assert.deepEqual([v1(9).v1Count, v1(9).v1CountAgrees, v1(9).pass], [9, true, true]);
  assert.deepEqual([v1(8).v1CountAgrees, v1(8).pass], [false, false]);
  // a whole-envelope count that disagrees with the shards fails the check; a missing one is not held against it
  const f3 = S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { wholeEnvelopeCount: 8 }) } }, '99999');
  assert.equal(f3.partition.shardsMatchWholeEnvelope, false);
  assert.equal(f3.partition.pass, false);
  const f5 = S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { wholeEnvelopeCount: null }) } }, '99999');
  assert.equal(f5.partition.shardsMatchWholeEnvelope, null);
  assert.equal(f5.partition.pass, true);
  // records outside the 28 classes count towards the cells
  const f6 = S2.countyFacts({ counties: { '99999': oneClass(9, 1000, 100000, { unclassified: { RES9: { count: 1, sqft: 50, valueUsd: 5000 } } }) } }, '99999');
  assert.deepEqual(f6.cells, { count: 10, sqft: 1050, valueUsd: 105000 });
  assert.equal(f6.partition.countExact, false);
  assert.equal(f6.unclassifiedFloorShare, 50 / 1000);
});

/** A result row in the shape of computeCounty, from figures only. */
const resultRow = (fips, aal, sas475, extra) => Object.assign({ county: fips, label: fips, structures: 50000, facts: { label: fips, count: 50000, cells: { count: 50000 },
  partition: { countExact: true, sqftRelDiff: 0, valueRelDiff: 0, packedConsistent: true, wholeEnvelopeCount: null, shardsMatchWholeEnvelope: null, v1Count: null, v1CountAgrees: null, pass: true },
  unsplitFloorShare: 0, valueDeviation: 0.05 }, hazard: { sas475Gal: sas475 }, primary: { ealRatio: aal, ealUsdPerYear: aal * 1e9, mappedSqftShare: 0.95, imputedValueShare: 0.01, unmappedValueShare: 0.04 } }, extra || {});

test('evaluate: a partial report is never verdict-bearing; the gates do what the hypotheses say', () => {
  const one = { '06003': resultRow('06003', 0.001, 0.5) };
  const partial = S2.evaluate(one);
  assert.equal(partial.partial, true);
  for (const k of Object.keys(partial)) if (k !== 'partial' && k !== 'scoredCounties') { assert.equal(partial[k].evaluated, false, k); assert.equal(partial[k].pass, false, k); }
  // fifty-eight counties in step with hazard: every gate passes
  const fips = Object.keys(V1.countyGeometry()).sort();
  const full = {};
  fips.forEach((f, i) => { full[f] = resultRow(f, 1e-4 + i * 1e-6, 0.2 + i * 0.01); });
  const ok = S2.evaluate(full);
  assert.equal(ok.partial, false);
  for (const k of ['P1_partition', 'H18_coverage', 'H19_unsplit', 'H21_plausibility', 'H22_hazard_scaling', 'H23_value_homogeneity']) assert.equal(ok[k].pass, true, k);
  assert.equal(ok.H22_hazard_scaling.spearman, 1);
  // the structure floor: a county under 20,000 structures is not scored
  full[fips[0]] = resultRow(fips[0], 99, 99, { structures: 19999 });
  assert.equal(S2.evaluate(full).scoredCounties, 57);
  assert.equal(S2.evaluate(full).H21_plausibility.pass, true);
  // H21: one county outside the band; H22: hazard reversed; H23: one county above 15 %; H18: one county under 85 %
  const flip = () => { const r = {}; fips.forEach((f, i) => { r[f] = resultRow(f, 1e-3, 0.2 + (57 - i) * 0.01); }); return r; };
  assert.equal(S2.evaluate(flip()).H22_hazard_scaling.pass, false);
  const out = {}; fips.forEach((f) => { out[f] = resultRow(f, 1e-3, 0.5); }); out[fips[3]] = resultRow(fips[3], 0.02, 0.5);
  assert.equal(S2.evaluate(out).H21_plausibility.pass, false);
  const dev = {}; fips.forEach((f) => { dev[f] = resultRow(f, 1e-3, 0.5); }); dev[fips[5]].facts.valueDeviation = 0.16;
  assert.equal(S2.evaluate(dev).H23_value_homogeneity.pass, false);
  const cov = {}; fips.forEach((f) => { cov[f] = resultRow(f, 1e-3, 0.5); }); cov[fips[7]].primary.mappedSqftShare = 0.8499;
  assert.equal(S2.evaluate(cov).H18_coverage.pass, false);
  const uns = {}; fips.forEach((f) => { uns[f] = resultRow(f, 1e-3, 0.5); }); uns[fips[9]].facts.unsplitFloorShare = 0.0101;
  assert.equal(S2.evaluate(uns).H19_unsplit.pass, false);
  const bad = {}; fips.forEach((f) => { bad[f] = resultRow(f, 1e-3, 0.5); }); bad[fips[11]].facts.partition.countExact = true; bad[fips[11]].facts.partition.valueRelDiff = 1e-6; bad[fips[11]].facts.partition.pass = false;
  assert.equal(S2.evaluate(bad).P1_partition.pass, false);
  // H20 needs all five pilot counties; one outside 25 % fails it
  const pilot = {}; fips.forEach((f) => { pilot[f] = resultRow(f, 1e-3, 0.5); });
  for (const site of Object.keys(S1.SITE_COUNTY)) pilot[S1.SITE_COUNTY[site]].pilot = { siteKey: site, v1Res1RatioFrozen: 0.001, wood: { byOccupancy: { RES1: { ealRatio: 0.0012 } } } };
  assert.equal(S2.evaluate(pilot).H20_res1_robustness.pass, true);
  pilot[S1.SITE_COUNTY.fresno].pilot.wood.byOccupancy.RES1.ealRatio = 0.00126;
  assert.equal(S2.evaluate(pilot).H20_res1_robustness.pass, false);
  assert.equal(S2.MIN_STRUCTURES, 20000);
  assert.equal(S2.RES1_RULE, 'wood');
});

// ------------------------------------------------------------------
//  Data file, preregistration, frozen report, live replay
// ------------------------------------------------------------------
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('data file: 58 counties of the same NSI vintage as v1, the v1 scheme sheets, a complete cross-tabulation that partitions every county', { skip: !fs.existsSync(EXPOSURE_PATH) && 'tools/data/exposure-california-nsi-v2.json not built yet' }, () => {
  const X = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
  assert.equal(X.schema, 'quake-sim-exposure-nsi-v2');
  const p = X.provenance;
  assert.equal(p.nsi.itemId, 'ae3dcb0fe38e4d3287ab9233a9d35c3e');
  assert.equal(p.nsi.layer.dataLastEditDate, V1_EXPOSURE.provenance.nsi.layer.dataLastEditDate);   // the same data vintage as the frozen v1 file
  assert.match(p.nsi.retrievedAt, /^2026-12-/);
  assert.match(p.nsi.channel, /groupByFieldsForStatistics/);
  assert.equal(p.dimensions.yearSplitMinShare, 0);
  assert.deepEqual(p.dimensions.occupancyClasses, V1.occupancyClasses().map((c) => c.id));
  assert.deepEqual(X.scheme.sheets, V1_EXPOSURE.scheme.sheets);
  assert.equal(X.scheme.sameAs, 'public/geojson/exposure-california-nsi.json#scheme (the nine pinned West-Coast sheets, byte-identical)');
  const fips = Object.keys(V1.countyGeometry()).sort();
  assert.deepEqual(Object.keys(X.counties), fips);
  let structures = 0, cells = 0;
  for (const f of fips) {
    const c = X.counties[f];
    structures += c.total.count;
    assert.equal(c.label, V1.countyGeometry()[f].label);
    // the packed statistic: the floor area as read part by part (summed over a county the packed values pass 2^53 —
    // Los Angeles read a count of 2,551,174 in the first file), and the per-structure truncation under one square foot each
    assert.ok(c.packedTotal.sqft >= 0 && c.packedTotal.truncation >= 0 && c.packedTotal.truncation <= c.total.count + 1e-3 &&
      Math.abs(c.total.sqft - c.packedTotal.sqft - c.packedTotal.truncation) <= 1e-9 * c.total.sqft + 1, f);
    assert.equal('count' in c.packedTotal, false, f);
    // the five v1 counties count exactly as the frozen v1 file: a shard sum on other grid lines (Los Angeles has no whole-envelope count)
    if (V1_EXPOSURE.counties[f]) assert.equal(c.total.count, V1_EXPOSURE.counties[f].total.count, f + ' the frozen v1 count');
    // the centroid lies in its county envelope
    const [xmin, ymin, xmax, ymax] = c.envelope;
    assert.ok(c.centroid.lat >= ymin && c.centroid.lat <= ymax && c.centroid.lng >= xmin && c.centroid.lng <= xmax, f);
    if (c.grid === 1) assert.equal(c.wholeEnvelopeCount, c.total.count, f);
    for (const file in p.requests[f].responsesSha256) assert.match(p.requests[f].responsesSha256[file], /^[0-9a-f]{64}$/);
    // the cells partition the county
    let count = 0, sqft = 0, valueUsd = 0, unclassified = Object.keys(c.unclassified).length;
    for (const k in c.unclassified) { count += c.unclassified[k].count; sqft += c.unclassified[k].sqft; valueUsd += c.unclassified[k].valueUsd; }
    for (const occ in c.classes) {
      const cls = c.classes[occ];
      count += cls.count; sqft += cls.sqft; valueUsd += cls.valueUsd;
      assert.ok(p.dimensions.occupancyClasses.includes(occ), f + ' ' + occ);
      for (const m in cls.materials) {
        const mat = cls.materials[m];
        assert.ok(V2.MATERIALS.includes(m), f + ' ' + m);
        let geometrySqft = mat.unknownHeight ? mat.unknownHeight.sqft : 0;
        for (const g in mat.geometries) {
          const geo = mat.geometries[g];
          assert.ok(V2.GEOMS.includes(g), f + ' ' + g);
          assert.equal(geo.valueUsd, undefined);
          geometrySqft += geo.sqft;
          let yearSqft = 0, yearCount = 0;
          for (const y in geo.years || {}) {
            const yc = geo.years[y];
            assert.ok(YEARS.includes(y) && Number.isInteger(yc.valueUsd) && yc.count > 0 && yc.sqft >= 0, [f, occ, m, g, y].join(' '));
            yearSqft += yc.sqft; yearCount += yc.count; cells++;
          }
          assert.ok(yearSqft <= geo.sqft * (1 + 1e-12) && yearCount <= geo.count, f + ' year cells above the geometry');
        }
        assert.ok(geometrySqft <= mat.sqft * (1 + 1e-12), f + ' geometries above the material');
      }
      let materialSqft = 0;
      for (const m in cls.materials) materialSqft += cls.materials[m].sqft;
      for (const code in cls.otherMaterials || {}) materialSqft += cls.otherMaterials[code].sqft;
      assert.ok(materialSqft <= cls.sqft * (1 + 1e-12), f + ' materials above the class');
    }
    assert.equal(count, c.total.count, f + ' the cells partition the county');
    assert.ok(Math.abs(sqft - c.total.sqft) <= 1e-9 * c.total.sqft && Math.abs(valueUsd - c.total.valueUsd) <= 1e-9 * c.total.valueUsd, f);
    assert.equal(unclassified, 0, f + ' unclassified occupancy classes');
  }
  assert.ok(structures > 11000000, structures);   // the California copy of NSI 2022 is about 11.7 million structures
  assert.ok(cells > 50000, cells);
});

test('preregistration: v2 frozen before the first run with the site amendment on record; the v1 diagnosis corrected without touching a verdict', () => {
  const v2 = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california-exposure-v2.js'), 'utf8');
  assert.match(v2, /Preregistration frozen 2026-12-13, BEFORE the first scoring run/);
  for (const h of ['P1  PARTITION', 'H18 COVERAGE', 'H19 UNSPLIT', 'H20 RES1 ROBUSTNESS', 'H21 PLAUSIBILITY', 'H22 HAZARD SCALING', 'H23 VALUE HOMOGENEITY']) assert.ok(v2.includes(h), h);
  assert.match(v2, /Amendment \(2026-12-13, disclosed BEFORE the first scoring run; the site/);
  assert.match(v2, /Second amendment \(2026-12-13, still BEFORE the first scoring run; P1's/);
  assert.match(v2, /journaled BOTH quartered and[\s\S]*unquartered/);
  assert.match(v2, /read a packed count of 2,551,174/);
  assert.match(v2, /CENTRE OF THE QUERY ENVELOPE/);
  assert.match(v2, /Smoke of this file's code on a SYNTHETIC v2-shaped exposure/);
  const v1 = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california-exposure.js'), 'utf8');
  assert.match(v1, /Post-run correction of a DIAGNOSIS \(2026-12-13, disclosed; no verdict,/);
  assert.match(v1, /genuine threshold tail is 9\.8 % and 8\.7 %/);
  assert.match(v1, /H11 stays FAIL as measured/);
  // the frozen v1 verdicts and figures are untouched by the correction
  const R1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'loss-california-exposure-report.json'), 'utf8'));
  assert.equal(R1.verdicts.H11_imputed_share.pass, false);
  assert.equal(R1.results.losangeles.primary.ealRatio, 0.0027295037);
  // the engine is byte-unchanged in this batch (the v1 page-script hash still holds)
  assert.equal(crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'public', 'loss-estimation.js'))).digest('hex').slice(0, 6), '697ef1');
});

test('frozen v2 report: the first run of 2026-12-13, verdicts as measured', { skip: !fs.existsSync(REPORT_PATH) && 'the v2 scoring run has not been written yet' }, () => {
  const R = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  assert.equal(R.schema, 'quake-sim-loss-california-exposure-v2');
  assert.equal(R.provenance.exposure.sha256, sha256(EXPOSURE_PATH));
  assert.equal(R.provenance.hazusInventoryManual.pdfSha256, 'c775ed169f0edd76dc628e2f048d15be1c83fd80c3210d684d576fe82d7f9e42');
  assert.equal(Object.keys(R.results).length, 58);
  assert.deepEqual(S2.evaluate(R.results), R.verdicts);
  for (const h of Object.keys(R.verdicts)) if (!['partial', 'scoredCounties'].includes(h)) assert.equal(R.verdicts[h].evaluated, true, h);
  // FROZEN VERDICTS — the first scoring run (2026-12-13), as measured: six pass, H23 fails
  const pass = { P1_partition: true, H18_coverage: true, H19_unsplit: true, H20_res1_robustness: true, H21_plausibility: true, H22_hazard_scaling: true, H23_value_homogeneity: false };
  for (const h of Object.keys(pass)) assert.equal(R.verdicts[h].pass, pass[h], h);
  const V = R.verdicts;
  assert.equal(V.scoredCounties, 44);                                   // the 14 counties under 20,000 structures are not scored
  // P1: every county partitions; the shards equal the whole-envelope count in 57 counties and the frozen v1 count in the
  // five pilot counties — the only whole-count guard of Los Angeles (06037), where the service returned none
  assert.equal(V.P1_partition.rows.length, 58);
  assert.ok(V.P1_partition.maxSqftRelDiff < 1e-9 && V.P1_partition.maxValueRelDiff < 1e-9);
  assert.ok(V.P1_partition.rows.every((r) => r.countExact && r.packedConsistent), 'every row exact and packed-consistent');
  assert.equal(V.P1_partition.rows.filter((r) => r.wholeEnvelopeCount != null).length, 57);
  assert.deepEqual(V.P1_partition.rows.filter((r) => r.v1Count != null).map((r) => [r.county, r.count, r.cellCount, r.v1Count]),
    [['06019', 299607, 299607, 299607], ['06037', 2551173, 2551173, 2551173], ['06067', 480121, 480121, 480121], ['06073', 995327, 995327, 995327], ['06075', 222799, 222799, 222799]]);
  assert.equal(V.H18_coverage.minMappedSqftShare, 0.987852);            // Humboldt, the lowest
  assert.equal(V.H19_unsplit.maxUnsplitFloorShare, 0);
  assert.equal(V.H20_res1_robustness.maxAbsShift, 0.08725554366512589); // San Diego, the largest
  assert.deepEqual(V.H20_res1_robustness.rows.map((r) => [r.site, r.ratio]), [['fresno', 1.00648], ['losangeles', 0.997234], ['sacramento', 1.01966], ['sandiego', 1.08726], ['sanfrancisco', 1.00017]]);
  assert.equal(V.H21_plausibility.minRatio, 0.00026780331);             // Siskiyou
  assert.equal(V.H21_plausibility.maxRatio, 0.0070649071);              // Imperial
  assert.equal(V.H22_hazard_scaling.n, 44);
  assert.equal(V.H22_hazard_scaling.spearman, 0.978858);
  // H23 FAILS as measured: Imperial County alone sits above 15 %. Post-run diagnosis, no verdict or band moved: the
  // depreciated value of its agricultural concrete stock is not proportional to floor area — one year cell of 9.7
  // million sqft is valued at $0.10 per sqft against $57-157 in the other cells of the same class and material.
  assert.equal(V.H23_value_homogeneity.maxDeviation, 0.18557983499144004);
  assert.deepEqual(V.H23_value_homogeneity.rows.filter((r) => r.valueDeviation > 0.15).map((r) => r.county), ['06025']);
  assert.deepEqual([R.statewide.counties, R.statewide.structures, R.statewide.ealRatio, R.statewide.ealUsdPerYear, R.statewide.woodFloorShare, R.statewide.meanValueDeviation],
    [58, 11704506, 0.0035455022, 17207925121.71, 0.408872, 0.0832505]);
});

test('live replay: the facts of all 58 counties and one county end to end reproduce the frozen report bit for bit', { skip: !fs.existsSync(REPORT_PATH) && 'the v2 scoring run has not been written yet' }, () => {
  const X = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
  const R = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  const v1Counts = {};
  for (const site in S1.SITE_COUNTY) v1Counts[S1.SITE_COUNTY[site]] = V1_EXPOSURE.counties[S1.SITE_COUNTY[site]].total.count;
  for (const k of Object.keys(X.counties)) assert.deepEqual(S2.countyFacts(X, k, v1Counts), R.results[k].facts, k);
  // Alpine, the smallest county: hazard levels, portfolio loss under the wood rule, the summary rows
  const r = JSON.parse(JSON.stringify(S2.computeCounty('06003', X, S2.hazusTables(), null, v1Counts)));
  assert.deepEqual(r, R.results['06003']);
});
