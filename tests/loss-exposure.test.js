// ================================================================
//  tests/loss-exposure.test.js — v7.2.1 C3 follow-up (3): building
//  exposure (USACE National Structure Inventory 2022 cross-tabulation)
//  -> Hazus specific building types and design levels -> county portfolio
//  loss (Hazus 6.1 Section 5.6.3, Eq. 5-29).
//  Locks: the packed count-and-area statistic, Table 5-1 systems and height
//  variants, the scheme mapping on synthetic cells, the design-level rules
//  (Inventory Technical Manual Table 5-23; earthquake Tables 5-4 / 5-5), the
//  portfolio algebra on a synthetic exposure, the pinned data file and the
//  frozen California report (verdicts frozen as measured).
//  Run with:  node --test tests/loss-exposure.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..');
const Loss = require('../public/loss-estimation.js');
const Builder = require('../tools/build-exposure-california.js');
const Scorecard = require('../tools/scorecard-loss-california-exposure.js');
const CSM = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-csm.json'), 'utf8'));
const HAZUS = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json'), 'utf8'));
const EXPOSURE_PATH = path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json');
const REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-exposure-report.json');
const EXPOSURE = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
const SHEETS = EXPOSURE.scheme.sheets;
const HAZUS_TABLES = {
  capacity: CSM.capacity, structural: HAZUS.structural, nonstructuralDrift: CSM.nonstructuralDrift,
  nonstructuralAccel: CSM.nonstructuralAccel, degradationK: CSM.degradationK, repair: CSM.repairCostRatioPct
};
const DUR = { short: 0, moderate: 1, long: 2 };
const kFor = (type, level) => (rp) => CSM.degradationK[type][level][DUR[Loss.durationClass(rp)]];
const repairOf = (occ) => ({ structural: CSM.repairCostRatioPct.structural[occ], acceleration: CSM.repairCostRatioPct.acceleration[occ], drift: CSM.repairCostRatioPct.drift[occ] });
const powerLawLevels = () => {
  const sas = Loss.logGrid(1e-3, 60, 200);
  return { sasG: sas, sa1G: sas.map((x) => x / 2.5), annualRates: sas.map((x) => 0.5 * Math.pow(x / 0.3, -2.2)) };
};
const LEVELS = powerLawLevels();
const CLASSES = ['RES1', 'RES2', 'RES3A-F', 'RES4', 'RES5', 'RES6', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'COM10', 'IND1', 'IND2', 'IND3', 'IND4', 'IND5', 'IND6', 'AGR1', 'REL1', 'GOV1', 'GOV2', 'EDU1', 'EDU2'];
const GEOMS = ['w1conv', 'w1eng', 'le2gt5000', 'le2null', 'le2', 's3', 's4_7', 's8p'];
const YEARS = ['lt1940', 'y1940_1950', 'y1951_1970', 'y1971_1975', 'y1976_1994', 'y1995_2002', 'y2003p'];
const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-300);

/** Reference: the building repair EAL ratio and 50-year probabilities of one type / level / occupancy. */
function unit(sbt, level, occ, years) {
  return Loss.analyzeBuilding(Loss.capacityCurve(CSM.capacity[level][sbt]), LEVELS, {
    structural: HAZUS.structural[level][sbt], nonstructuralDrift: CSM.nonstructuralDrift[level][sbt], nonstructuralAccel: CSM.nonstructuralAccel[level][sbt]
  }, repairOf(occ), { kFor: kFor(sbt, level), years });
}
const geo = (sqft, years) => ({ count: 1, sqft, years });
const mat = (sqft, valueUsd, geometries) => ({ count: 1, sqft, valueUsd, geometries });
const klass = (sqft, valueUsd, materials) => ({ count: 1, sqft, valueUsd, materials });
const synthetic = (classes) => ({ schema: 'synthetic', scheme: { sheets: SHEETS }, counties: { '99999': { label: 'Synthetic', total: { count: 0, sqft: 0, valueUsd: 0 }, materials: {}, classes } } });
const run = (classes, options) => Loss.portfolioLoss(synthetic(classes), '99999', LEVELS, HAZUS_TABLES, options);

test('packed statistic: count and floor area travel in one integer sum', () => {
  assert.equal(Builder.PACK, 4294967296);
  assert.deepEqual(Builder.unpack(null), { count: 0, sqft: 0 });
  assert.deepEqual(Builder.unpack(Builder.PACK * 112927 + 202129401), { count: 112927, sqft: 202129401 });
  assert.deepEqual(Builder.unpack(Builder.PACK * 2000000 + 4294967295), { count: 2000000, sqft: 4294967295 });
  // beyond 2^53 the double can no longer hold every integer: the packing is exact below 2^21 structures
  assert.notEqual(Builder.unpack(Builder.PACK * 2500000 + 4294967295).count, 2500000);
  // exactness of the packing below 2^53: every partial sum of integer-valued doubles is an integer double
  let s = 0;
  for (let i = 0; i < 2000000; i++) s += Builder.PACK + 1746;
  assert.equal(s, Builder.PACK * 2000000 + 1746 * 2000000);
  assert.deepEqual(Builder.unpack(s), { count: 2000000, sqft: 1746 * 2000000 });
  const st = Builder.statisticsFor([['pack', 'a|b|c', "x='y'"], ['value', 'v', 'z'], ['count', 'n', null], ['sqft', 's', null], ['usd', 'u', null]]);
  assert.deepEqual(st.map((x) => x.outStatisticFieldName), ['a__b__c', 'v', 'n', 's', 'u']);
  assert.equal(st[0].onStatisticField, "CASE WHEN x='y' THEN 4294967296 + FLOOR(COALESCE(sqft, 0)) END");
  assert.equal(st[1].onStatisticField, 'CASE WHEN z THEN val_struct END');
  assert.equal(st[2].onStatisticField, '*');
  assert.throws(() => Builder.statisticsFor([['bogus', 'x', null]]), /unknown statistic kind/);
});

test('Table 5-1: 36 specific building types on 15 structural systems, height variants', () => {
  assert.equal(Object.keys(Loss.SBT_SYSTEM).length, 36);
  assert.equal(new Set(Object.values(Loss.SBT_SYSTEM)).size, 15);
  assert.deepEqual(Object.keys(Loss.SYSTEM_VARIANT).sort(), [...new Set(Object.values(Loss.SBT_SYSTEM))].sort());
  const g = ['le2', 's3', 's4_7', 's8p'];
  assert.deepEqual(g.map((x) => Loss.variantFor('S1', x)), ['S1L', 'S1L', 'S1M', 'S1H']);
  assert.deepEqual(g.map((x) => Loss.variantFor('W', x)), ['W1', 'W2', 'W2', 'W2']);        // W1 stops at two stories
  assert.deepEqual(g.map((x) => Loss.variantFor('URM', x)), ['URML', 'URMM', 'URMM', 'URMM']);
  assert.deepEqual(g.map((x) => Loss.variantFor('RM1', x)), ['RM1L', 'RM1L', 'RM1M', 'RM1M']); // no high-rise variant
  assert.deepEqual(g.map((x) => Loss.variantFor('RM2', x)), ['RM2L', 'RM2L', 'RM2M', 'RM2H']);
  for (const single of ['S3', 'PC1', 'MH']) assert.deepEqual(g.map((x) => Loss.variantFor(single, x)), [single, single, single, single]);
  // every one of the 36 types is reachable, and each carries its material
  const reached = new Set();
  for (const sys of Object.keys(Loss.SYSTEM_VARIANT)) for (const x of GEOMS) reached.add(Loss.variantFor(sys, x));
  for (const sbt of Object.keys(Loss.SBT_SYSTEM)) { assert.ok(reached.has(sbt), sbt); assert.equal(Loss.SYSTEM_MATERIAL[Loss.SBT_SYSTEM[sbt]] !== undefined, true); }
  const MATERIAL_OF = { W1: 'W', W2: 'W', S3: 'S', PC1: 'C', PC2H: 'C', RM1M: 'M', URMM: 'M', MH: 'H' };
  for (const sbt in MATERIAL_OF) assert.equal(Loss.SYSTEM_MATERIAL[Loss.SBT_SYSTEM[sbt]], MATERIAL_OF[sbt], sbt);
});

test('scheme era and scheme rows, with the IN-CORE height fallback', () => {
  assert.deepEqual(YEARS.map(Loss.schemeEra), ['Pre1950', 'Pre1950', '1950-1970', 'Post1970', 'Post1970', 'Post1970', 'Post1970']);
  const direct = Loss.schemeRow(SHEETS, 'COM4', 'mid', 'Post1970');
  assert.equal(direct.sheetHeight, 'mid');
  assert.equal(direct.row.S1M, 37);
  // COM1 has no high-rise row: the next lower sheet (mid-rise)
  const fallback = Loss.schemeRow(SHEETS, 'COM1', 'high', 'Post1970');
  assert.equal(fallback.sheetHeight, 'mid');
  assert.equal(fallback.row.C2M, 17);
  // IND1's mid-rise row is empty (all blank): low-rise
  assert.equal(Loss.schemeRow(SHEETS, 'IND1', 'mid', 'Post1970').sheetHeight, 'low');
  // the repair tables name the class RES3A-F; the scheme row is RES3
  assert.equal(Loss.schemeRow(SHEETS, 'RES3A-F', 'low', 'Pre1950').row.W1, 73);
  assert.equal(Loss.schemeRow(SHEETS, 'RES1', 'low', 'Post1970'), null);
});

test('cell mapping: wood direct by Table 5-1 geometry, other materials by the scheme within the material', () => {
  const sum = (r) => Object.keys(r.shares).reduce((a, k) => a + r.shares[k], 0);
  assert.deepEqual(Loss.mapExposureCell(SHEETS, 'RES1', 'W', 'w1conv', 'y1951_1970'), { shares: { W1: 1 }, unmapped: 0, reason: null });
  assert.deepEqual(Loss.mapExposureCell(SHEETS, 'RES1', 'W', 'le2null', 'y1951_1970').shares, { W1: 1 });
  for (const g of ['le2gt5000', 's3', 's4_7', 's8p']) assert.deepEqual(Loss.mapExposureCell(SHEETS, 'COM4', 'W', g, 'y2003p').shares, { W2: 1 }, g);
  // LowRise-Pre1950 COM1: W2 22, S1L 2, S5L 20, C2L 17, C3L 1, RM1L 6, URML 23
  const m = Loss.mapExposureCell(SHEETS, 'COM1', 'M', 'le2', 'lt1940');
  assert.deepEqual(Object.keys(m.shares), ['RM1L', 'URML']);
  assert.ok(near(m.shares.RM1L, 6 / 29, 1e-15) && near(m.shares.URML, 23 / 29, 1e-15));
  const m3 = Loss.mapExposureCell(SHEETS, 'COM1', 'M', 's3', 'lt1940');
  assert.deepEqual(Object.keys(m3.shares), ['RM1L', 'URMM']);                      // three stories: URM takes its mid-rise variant
  const s = Loss.mapExposureCell(SHEETS, 'COM1', 'S', 'le2', 'y1940_1950');
  assert.deepEqual(Object.keys(s.shares), ['S1L', 'S3', 'S4L', 'S5L']);
  assert.ok(near(s.shares.S5L, 20 / 31, 1e-15) && near(sum(s), 1, 1e-15));
  assert.deepEqual(Object.keys(Loss.mapExposureCell(SHEETS, 'COM1', 'C', 'le2', 'lt1940').shares), ['C2L', 'C3L']);
  assert.equal(Loss.mapExposureCell(SHEETS, 'COM1', 'H', 'le2', 'lt1940').unmapped, 1);
  assert.match(Loss.mapExposureCell(SHEETS, 'COM1', 'H', 'le2', 'lt1940').reason, /material absent/);
  // unknown material: the whole row
  const all = Loss.mapExposureCell(SHEETS, 'COM1', null, 'le2', 'lt1940');
  assert.equal(all.shares.W1, 0.22);
  assert.ok(near(sum(all), 1, 1e-15));
  // a high-rise class without a high-rise row keeps the scheme's systems at Table 5-1's high-rise variants
  const hi = Loss.mapExposureCell(SHEETS, 'COM1', 'S', 's8p', 'y2003p');
  assert.deepEqual(Object.keys(hi.shares), ['S1H', 'S2H', 'S4H']);
  assert.ok(near(hi.shares.S1H, 34 / 46, 1e-15));
});

test('the full grid maps without error; RES1 non-wood is unmapped unless asked', () => {
  let cells = 0, unmapped = { row: 0, material: 0 };
  for (const c of CLASSES) for (const m of ['W', 'M', 'C', 'S', 'H']) for (const g of GEOMS) for (const y of YEARS) {
    const r = Loss.mapExposureCell(SHEETS, c, m, g, y);
    cells++;
    if (r.unmapped) { unmapped[r.reason.indexOf('no scheme row') === 0 ? 'row' : 'material']++; continue; }
    assert.ok(near(Object.keys(r.shares).reduce((a, k) => a + r.shares[k], 0), 1, 1e-12), [c, m, g, y].join(' '));
    for (const sbt in r.shares) assert.ok(Loss.SBT_SYSTEM[sbt] && r.shares[sbt] > 0, [c, m, g, y, sbt].join(' '));
  }
  assert.equal(cells, CLASSES.length * 5 * GEOMS.length * YEARS.length);
  assert.equal(unmapped.row, 4 * GEOMS.length * YEARS.length);   // RES1 x {M, C, S, H}
  assert.ok(unmapped.material > 1000);
  // the IN-CORE alternative (RES1 mapped to wood regardless of material) is opt-in
  assert.deepEqual(Loss.mapExposureCell(SHEETS, 'RES1', 'C', 'w1conv', 'y2003p', 'wood').shares, { W1: 1 });
  assert.equal(Loss.mapExposureCell(SHEETS, 'RES1', 'C', 's3', 'y2003p', 'wood').shares.W2, 1);
});

test('design levels: Table 5-23 benchmark years and the IBC-era Tables 5-4 / 5-5', () => {
  const site = { sdsG: 1, sd1G: 0.5 };
  assert.deepEqual(['lt1940', 'y1940_1950', 'y1951_1970', 'y1971_1975', 'y1976_1994', 'y1995_2002'].map((y) => Loss.designLevelFor(y, 'C1L', 'le2', site)), ['PC', 'LC', 'LC', 'LC', 'MC', 'HC']);
  assert.equal(Loss.designLevelFor('y2003p', 'C1L', 'le2', null), 'HC');
  assert.throws(() => Loss.designLevelFor('y1999', 'C1L', 'le2', site), /unknown year bin/);
  // Table 5-4, low-rise (non-W1) by SDS
  const low = (x) => Loss.ibcDesignLevel('C1L', 'le2', { sdsG: x, sd1G: 9 });
  assert.deepEqual([0.44, 0.45, 0.89, 0.9, 1.39, 1.4, 1.74, 1.75, 3].map(low), ['LC', 'MC', 'MC', 'HC', 'HC', 'VC', 'VC', 'SC', 'SC']);
  // Table 5-4, mid- and high-rise by SD1
  const mid = (x) => Loss.ibcDesignLevel('S1M', 's4_7', { sdsG: 9, sd1G: x });
  assert.deepEqual([0.19, 0.2, 0.39, 0.4, 0.79, 0.8, 1.14, 1.15, 3].map(mid), ['LC', 'MC', 'MC', 'HC', 'HC', 'VC', 'VC', 'SC', 'SC']);
  assert.equal(Loss.ibcDesignLevel('C1H', 's8p', { sdsG: 9, sd1G: 0.3 }), 'MC');
  // Table 5-5: small W1 (conventional) by its own SDS breakpoints, large W1 (engineered) by the Table 5-4 ones
  const conv = (x) => Loss.ibcDesignLevel('W1', 'w1conv', { sdsG: x, sd1G: 9 });
  assert.deepEqual([0.49, 0.5, 1.16, 1.17, 1.39, 1.4, 1.74, 1.75].map(conv), ['LC', 'MC', 'MC', 'HC', 'HC', 'VC', 'VC', 'SC']);
  const eng = (x) => Loss.ibcDesignLevel('W1', 'w1eng', { sdsG: x, sd1G: 9 });
  assert.deepEqual([0.44, 0.45, 0.89, 0.9, 1.39, 1.4, 1.74, 1.75].map(eng), ['LC', 'MC', 'MC', 'HC', 'HC', 'VC', 'VC', 'SC']);
  assert.equal(Loss.ibcDesignLevel('W1', 'le2null', { sdsG: 0.47, sd1G: 9 }), 'LC');   // unknown size: conventional
  assert.equal(Loss.ibcDesignLevel('W2', 'le2gt5000', { sdsG: 0.44, sd1G: 0.1 }), 'LC');   // W2 is not W1: Table 5-4
  assert.equal(Loss.ibcDesignLevel('W2', 'le2gt5000', { sdsG: 0.47, sd1G: 0.1 }), 'MC');
});

test('portfolio algebra on a synthetic exposure: one type reproduces analyzeBuilding exactly', () => {
  const w1 = unit('W1', 'HC', 'RES1', 50);
  const r = run({ RES1: klass(1000, 1e6, { W: mat(1000, 1e6, { w1conv: geo(1000, { y1995_2002: { count: 1, sqft: 1000 } }) }) }) });
  assert.equal(Object.keys(r.types).length, 1);
  assert.equal(Object.keys(r.types)[0], 'W1-HC');
  assert.ok(near(r.total.ealRatio, w1.loss.buildingEalRatio, 1e-13));
  assert.ok(near(r.total.ealUsd, w1.loss.buildingEalRatio * 1e6, 1e-13));
  assert.equal(r.total.imputedValueUsd, 0);
  assert.equal(r.total.unmappedValueUsd, 0);
  assert.equal(r.total.mappedValueUsd, 1e6);
  assert.equal(r.total.valueUsd, 1e6);
  assert.equal(r.total.count, 1);
  const o = r.byOccupancy.RES1;
  // area weights multiply and divide by the cell area: identical to the last digit
  for (let k = 0; k < 4; k++) {
    assert.ok(o.probs50y.structural[k] === w1.structural.probs[k] || near(o.probs50y.structural[k], w1.structural.probs[k], 1e-15));
    assert.ok(near(o.probs50y.nonstructuralDrift[k], w1.nonstructuralDrift.probs[k], 1e-15));
    assert.ok(near(o.probs50y.nonstructuralAccel[k], w1.nonstructuralAccel.probs[k], 1e-15));
  }
  assert.ok(near(r.types['W1-HC'].ealUsd / r.types['W1-HC'].valueUsd, w1.loss.buildingEalRatio, 1e-13));
});

test('portfolio algebra: a mix is the floor-area-weighted mean (Eq. 5-29), a cell value is its area share of its class x material', () => {
  // LowRise-Post1970 COM4: RM1L 24, RM2L 2 (Moderate-Code era); MidRise-Post1970 COM4: S1M 37, S2M 10, S4M 12 (High-Code era)
  const rm1 = unit('RM1L', 'MC', 'COM4', 50), rm2 = unit('RM2L', 'MC', 'COM4', 50);
  const s1 = unit('S1M', 'HC', 'COM4', 50), s2 = unit('S2M', 'HC', 'COM4', 50), s4 = unit('S4M', 'HC', 'COM4', 50);
  const ratioM = (24 * rm1.loss.buildingEalRatio + 2 * rm2.loss.buildingEalRatio) / 26;
  const ratioS = (37 * s1.loss.buildingEalRatio + 10 * s2.loss.buildingEalRatio + 12 * s4.loss.buildingEalRatio) / 59;
  const r = run({ COM4: klass(900, 3e6, {
    M: mat(300, 1.5e6, { le2: geo(300, { y1976_1994: { count: 1, sqft: 300 } }) }),
    S: mat(600, 1.5e6, { s4_7: geo(600, { y1995_2002: { count: 1, sqft: 600 } }) })
  }) });
  // the occupancy-class ratio is floor-area weighted (Eq. 5-29); the county ratio is value weighted
  const expected = (300 * ratioM + 600 * ratioS) / 900;
  assert.ok(near(r.byOccupancy.COM4.ealRatio, expected, 1e-13), r.byOccupancy.COM4.ealRatio + ' vs ' + expected);
  assert.ok(near(r.total.ealUsd, 1.5e6 * ratioM + 1.5e6 * ratioS, 1e-13));
  assert.ok(near(r.total.ealRatio, (ratioM + ratioS) / 2, 1e-13));
  assert.equal(Object.keys(r.types).length, 5);
  // value follows floor area inside a class x material: the masonry half is worth 1.5e6 of 3e6
  const mValue = Object.keys(r.types).filter((k) => k.indexOf('RM') === 0).reduce((a, k) => a + r.types[k].valueUsd, 0);
  assert.ok(near(mValue, 1.5e6, 1e-15));
  assert.ok(near(r.types['RM1L-MC'].valueUsd, 1.5e6 * 24 / 26, 1e-15));
  // Eq. 5-29: probabilities are area-weighted too
  const o = r.byOccupancy.COM4;
  for (let k = 0; k < 4; k++) {
    const pm = (24 * rm1.structural.probs[k] + 2 * rm2.structural.probs[k]) / 26;
    const ps = (37 * s1.structural.probs[k] + 10 * s2.structural.probs[k] + 12 * s4.structural.probs[k]) / 59;
    assert.ok(near(o.probs50y.structural[k], (300 * pm + 600 * ps) / 900, 1e-13), 'state ' + k);
  }
  // a convex combination lies between its parts
  const parts = [rm1, rm2, s1, s2, s4].map((u) => u.loss.buildingEalRatio);
  assert.ok(r.total.ealRatio >= Math.min(...parts) && r.total.ealRatio <= Math.max(...parts));
  assert.equal(r.total.imputedValueUsd, 0);
});

test('portfolio algebra: unsplit, unknown-year and unknown-material records take the mean ratio of their finest mapped level', () => {
  const w1 = unit('W1', 'HC', 'RES1', 50);
  const ratio = w1.loss.buildingEalRatio;
  // w1conv 1,200 sq ft of which 1,000 in the year cell (200 unknown year); w1eng 500 sq ft not split; 300 sq ft of unknown wall material
  const r = run({ RES1: klass(2000, 2e6, { W: mat(1700, 1.7e6, { w1conv: geo(1200, { y1995_2002: { count: 1, sqft: 1000 } }), w1eng: geo(500, null) }) }) });
  assert.ok(near(r.total.ealRatio, ratio, 1e-13));
  assert.ok(near(r.total.ealUsd, ratio * 2e6, 1e-13));
  const o = r.byOccupancy.RES1;
  assert.equal(o.mappedSqft, 1000);
  assert.equal(o.imputedSqft, 1000);
  assert.equal(o.unmappedSqft, 0);
  assert.equal(o.mappedSqft + o.imputedSqft + o.unmappedSqft, 2000);
  assert.ok(near(r.total.mappedValueUsd, 1e6, 1e-15));
  assert.ok(near(r.total.imputedValueUsd, 1e6, 1e-15));
  // a class with nothing mapped is unmapped, never zero loss in disguise
  const u = run({ RES1: klass(100, 1e5, { M: mat(100, 1e5, { le2: geo(100, { y1995_2002: { count: 1, sqft: 100 } }) }) }) });
  assert.equal(u.byOccupancy.RES1.ealRatio, null);
  assert.equal(u.total.ealUsd, 0);
  assert.equal(u.total.ealRatio, 0);
  assert.equal(u.total.unmappedValueUsd, 1e5);
  assert.equal(u.total.mappedValueUsd, 0);
  assert.equal(u.total.imputedValueUsd, 0);
  // ... or mapped to wood on request
  const w = run({ RES1: klass(100, 1e5, { M: mat(100, 1e5, { le2: geo(100, { y1995_2002: { count: 1, sqft: 100 } }) }) }) }, { res1NonWood: 'wood' });
  assert.deepEqual(Object.keys(w.types), ['W1-HC']);
  assert.equal(w.total.unmappedValueUsd, 0);
});

test('portfolio algebra: conservation, the IBC-era site, and the response cache', () => {
  const classes = {
    RES1: klass(1000, 1e6, { W: mat(1000, 1e6, { w1conv: geo(1000, { y2003p: { count: 1, sqft: 1000 } }) }) }),
    COM1: klass(400, 4e6, { M: mat(400, 4e6, { s8p: geo(400, { y2003p: { count: 1, sqft: 400 } }) }) })
  };
  const options = { site: { sdsG: 1.9, sd1G: 0.7 } };
  const a = Loss.portfolioLoss(synthetic(classes), '99999', LEVELS, HAZUS_TABLES, options);
  assert.deepEqual(Object.keys(a.types).sort(), ['RM1M-HC', 'RM2H-HC', 'W1-SC']);   // W1 by SDS -> Severe; an 8-story COM1 falls back to the mid-rise row (RM1M 15, RM2M 5) at high-rise variants, by SD1 -> High
  assert.equal(a.byOccupancy.RES1.ealRatio, a.types['W1-SC'].ealUsd / a.types['W1-SC'].valueUsd);
  const keys = Object.keys(options.responseCache).length;
  const b = Loss.portfolioLoss(synthetic(classes), '99999', LEVELS, HAZUS_TABLES, options);
  assert.equal(Object.keys(options.responseCache).length, keys);                     // responses reused, nothing recomputed
  assert.deepEqual(b, a);
  const inland = Loss.portfolioLoss(synthetic(classes), '99999', LEVELS, HAZUS_TABLES, { site: { sdsG: 0.62, sd1G: 0.24 } });
  assert.deepEqual(Object.keys(inland.types).sort(), ['RM1M-MC', 'RM2H-MC', 'W1-MC']);
  const noSite = Loss.portfolioLoss(synthetic(classes), '99999', LEVELS, HAZUS_TABLES, {});
  assert.deepEqual(Object.keys(noSite.types).sort(), ['RM1M-HC', 'RM2H-HC', 'W1-HC']);
  for (const r of [a, inland, noSite]) {
    assert.equal(Object.values(r.byOccupancy).reduce((s, o) => s + o.valueUsd, 0), r.total.valueUsd);
    assert.equal(Object.values(r.byOccupancy).reduce((s, o) => s + o.count, 0), r.total.count);
    assert.ok(near(Object.values(r.byOccupancy).reduce((s, o) => s + o.ealUsd, 0), r.total.ealUsd, 1e-15));
    assert.ok(near(r.total.ealRatio, r.total.ealUsd / r.total.valueUsd, 1e-15));
    for (const key in r.types) assert.ok(near(r.types[key].ealUsd / r.types[key].valueUsd, unit(key.split('-')[0], key.split('-')[1], key.indexOf('W1') === 0 ? 'RES1' : 'COM1', 50).loss.buildingEalRatio, 1e-13), key);
  }
  assert.equal(Loss.portfolioLoss(synthetic(classes), 'nope', LEVELS, HAZUS_TABLES, {}), null);
});

test('data file: pinned NSI provenance, scheme sheet hashes, cross-tabulation integrity', () => {
  assert.equal(EXPOSURE.schema, 'quake-sim-exposure-nsi-v1');
  const p = EXPOSURE.provenance;
  assert.equal(p.nsi.itemId, 'ae3dcb0fe38e4d3287ab9233a9d35c3e');
  assert.match(p.nsi.title, /National Structure Inventory 2022/);
  assert.match(p.nsi.layer.dataLastEditDate, /^2023-/);
  assert.match(p.nsi.retrievedAt, /^2026-12-0\dT/);
  assert.equal(p.dimensions.yearSplitMinShare, 0.002);
  assert.deepEqual(Object.keys(EXPOSURE.counties).sort(), [...Builder.COUNTIES].sort());
  assert.deepEqual(p.dimensions.occupancyClasses.map((c) => c.id), CLASSES);
  assert.deepEqual(Object.keys(p.dimensions.yearBinsSql), YEARS);
  // the nine West-Coast sheets, each pinned to the bytes of its CSV
  const PINS = {
    'HighRise-1950-1970': '24e2843824fdc1656d55da7019122e5a747377d431bd445b07480edf808d1918',
    'HighRise-Post1970': '0d92476f741cc694fb736a90ef8672faa9b64fe233c840980517fdca20b14873',
    'HighRise-Pre1950': '7ee90159c614fc75acea0b7d153ef9d1e47a7542ea5696ecf88422b77cc762a3',
    'LowRise-1950-1970': '2499d6d755f7358b014c34877a25a5f2a2b595959d693361307770f7fab57a62',
    'LowRise-Post1970': '780489c5054799fa5305049836725e6187092dce7ed82eb40918e094216d1d99',
    'LowRise-Pre1950': '61a97eb11bea293a09a64e09a1d234ba4e343d1befa75369190413c02b813e2f',
    'MidRise-1950-1970': '41c0b92cca022e959a323e470904485e1bccc5ec02a408c5a4982261c5f6dc15',
    'MidRise-Post1970': '8ff2b7b29669af86a9c66c7571ce73bc03b88e4db907b0c3a6849b6a2827fd45',
    'MidRise-Pre1950': '215e8d3f4d05feaa8a095abac39d298e6e729258b777723578c015b9048a0aa2'
  };
  assert.deepEqual(Object.keys(SHEETS).sort(), Object.keys(PINS).sort());
  for (const name in PINS) {
    assert.equal(SHEETS[name].sha256, PINS[name], name);
    for (const occ in SHEETS[name].rows) {
      const total = Object.values(SHEETS[name].rows[occ]).reduce((a, b) => a + b, 0);
      assert.ok(total === 100 || total === 0, name + ' ' + occ + ' sums to ' + total);
      for (const sbt in SHEETS[name].rows[occ]) assert.ok(Loss.SBT_SYSTEM[sbt], name + ' ' + sbt);
    }
  }
  assert.equal(Object.keys(SHEETS['LowRise-Post1970'].rows).length, 27);
  // every number of the cross-tabulation is accounted for by a journaled response
  for (const fips in p.requests) for (const file in p.requests[fips].responsesSha256) assert.match(p.requests[fips].responsesSha256[file], /^[0-9a-f]{64}$/);
  // integrity: classes partition the county; materials, geometries and year cells never exceed their parent
  for (const fips in EXPOSURE.counties) {
    const county = EXPOSURE.counties[fips];
    assert.ok(county.total.count > 0 && county.total.sqft > 0 && county.total.valueUsd > 0, fips);
    assert.equal(county.materials.unknown >= 0, true, fips + ' unknown wall material');
    let count = 0;
    for (const occ in county.classes) {
      const cls = county.classes[occ];
      count += cls.count;
      let materialSqft = 0;
      for (const m in cls.materials) {
        const mt = cls.materials[m];
        materialSqft += mt.sqft;
        assert.ok(mt.sqft <= cls.sqft * (1 + 1e-12) && mt.valueUsd >= 0, fips + ' ' + occ + ' ' + m);
        let geometrySqft = 0;
        for (const g in mt.geometries) {
          const ge = mt.geometries[g];
          geometrySqft += ge.sqft;
          assert.ok(ge.sqft <= mt.sqft * (1 + 1e-12), fips + ' ' + occ + ' ' + m + ' ' + g);
          if (!ge.years) continue;
          let yearSqft = 0, yearCount = 0;
          for (const y in ge.years) { yearSqft += ge.years[y].sqft; yearCount += ge.years[y].count; }
          assert.ok(yearSqft <= ge.sqft * (1 + 1e-12) && yearCount <= ge.count, fips + ' ' + occ + ' ' + m + ' ' + g + ' years');
        }
        assert.ok(geometrySqft <= mt.sqft * (1 + 1e-12), fips + ' ' + occ + ' ' + m + ' geometries');
      }
      assert.ok(materialSqft <= cls.sqft * (1 + 1e-12), fips + ' ' + occ + ' materials');
    }
    assert.equal(count, county.total.count, fips + ' classes partition the county');
  }
});

test('preregistration header: frozen before the first run, the peeking disclosure is on record', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'scorecard-loss-california-exposure.js'), 'utf8');
  assert.match(src, /Preregistration frozen 2026-12-07, BEFORE the first scoring run/);
  assert.match(src, /Disclosed before the first run: while probing the service/);
  assert.match(src, /its non-wood cells stay UNMAPPED/);
  for (const h of ['H9  PARTITION', 'H10 REFINEMENT', 'H11 IMPUTED SHARE', 'H12 WOOD', 'H13 RESIDENTIAL', 'H14 IBC-ERA OVERLAY', 'H15 RES1 NON-WOOD', 'H16 PLAUSIBILITY', 'H17 COVERAGE']) assert.ok(src.includes(h), h);
  assert.match(src, /Post-run record \(2026-12-11, after the first valid scoring run/);
  assert.match(src, /A statistic-granularity artifact of the measurement/);
  assert.match(src, /the county AAL ratios are computed on the mapped/);
  assert.equal(Scorecard.MCE_RATE, -Math.log(1 - 0.02) / 50);
  assert.deepEqual(Scorecard.SITE_COUNTY, { fresno: '06019', sacramento: '06067', sanfrancisco: '06075', sandiego: '06073', losangeles: '06037' });
  // a partial report is never verdict-bearing
  const REPORT = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  const partial = Scorecard.evaluate({ fresno: REPORT.results.fresno });
  assert.equal(partial.partial, true);
  for (const h of Object.keys(partial)) if (h !== 'partial') { assert.equal(partial[h].evaluated, false, h); assert.equal(partial[h].pass, false, h); }
  assert.deepEqual(Scorecard.evaluate(REPORT.results), REPORT.verdicts);
});

test('frozen exposure report: verdicts stay as measured', () => {
  const REPORT = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  assert.equal(REPORT.schema, 'quake-sim-loss-california-exposure-v1');
  assert.equal(REPORT.provenance.hazusInventoryManual.pdfSha256, 'c775ed169f0edd76dc628e2f048d15be1c83fd80c3210d684d576fe82d7f9e42');
  assert.equal(REPORT.provenance.exposure.sha256, crypto.createHash('sha256').update(fs.readFileSync(EXPOSURE_PATH)).digest('hex'));
  const v = REPORT.verdicts;
  assert.equal(v.partial, false);
  assert.deepEqual(Object.keys(v).filter((k) => k !== 'partial'), ['H9_partition', 'H10_refinement', 'H11_imputed_share', 'H12_wood', 'H13_residential', 'H14_ibc_era_overlay', 'H15_res1_non_wood', 'H16_plausibility', 'H17_coverage']);
  for (const h of Object.keys(v)) if (h !== 'partial') assert.equal(v[h].evaluated, true, h);
  // the five falsified and four passing verdicts, frozen as measured
  assert.equal(v.H9_partition.pass, false);
  assert.equal(v.H10_refinement.pass, true);
  assert.equal(v.H11_imputed_share.pass, false);
  assert.equal(v.H12_wood.pass, false);
  assert.equal(v.H13_residential.pass, true);
  assert.equal(v.H14_ibc_era_overlay.pass, true);
  assert.equal(v.H15_res1_non_wood.pass, false);
  assert.equal(v.H16_plausibility.pass, true);
  assert.equal(v.H17_coverage.pass, false);
  assert.equal(v.H9_partition.rows.every((r) => r.countExact), true);
  assert.ok(v.H15_res1_non_wood.rows.every((r) => r.res1NonWoodShare > 0.5 && r.res1NonWoodShare < 0.51), 'about one half everywhere');
  assert.ok(v.H17_coverage.rows.every((r) => r.mappedSqftShare > 0.52 && r.mappedSqftShare < 0.69));
  // headline AAL ratios and dollars per year
  const AAL = { fresno: 0.00071893449, sacramento: 0.0006447003, sanfrancisco: 0.0040201087, sandiego: 0.0010808368, losangeles: 0.0027295037 };
  const USD = { fresno: 82405366, sacramento: 122055830, sanfrancisco: 474999740, sandiego: 430638570, losangeles: 2896782000 };
  for (const [site, aal] of Object.entries(AAL)) {
    const r = REPORT.results[site].primary;
    assert.equal(r.ealRatio, aal, site);
    assert.equal(r.ealUsdPerYear, USD[site], site);
  }
  // the cross-report comparison is informational (a portfolio type-level mixes occupancy classes)
  const cons = REPORT.consistencyWithNonstructuralReport;
  assert.equal(cons.informational, true);
  for (const site of Object.values(cons.rows)) for (const c of Object.values(site)) if (c) assert.ok(c.ratio > 0 && c.exposureRun > 0 && c.frozenSingleTypology > 0);
  assert.equal(Object.keys(REPORT.results).length, 5);
});

test('live replay: the Fresno portfolio recomputes to the frozen figures', () => {
  const REPORT = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
  const frozen = REPORT.results.fresno;
  const got = Scorecard.computeSite('fresno', EXPOSURE, HAZUS_TABLES);
  assert.equal(got.primary.ealRatio, frozen.primary.ealRatio);
  assert.equal(got.highCode.ealRatio, frozen.highCode.ealRatio);
  assert.deepEqual(got.facts.partition, frozen.facts.partition);
  for (const occ of ['RES1', 'COM1', 'COM4']) {
    assert.equal(got.byOccupancy[occ].ealRatio, frozen.byOccupancy[occ].ealRatio, occ);
    assert.deepEqual(got.byOccupancy[occ].probs50y, frozen.byOccupancy[occ].probs50y, occ);
  }
});
