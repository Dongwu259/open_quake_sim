#!/usr/bin/env node
'use strict';
// tools/scorecard-loss-california-exposure.js — v7.2.1 C3 follow-up (3):
// BUILDING EXPOSURE and the PORTFOLIO loss of the five pilot counties, on the
// performance points and consequence model of the frozen follow-ups (1) and
// (2). The exposure is the USACE National Structure Inventory 2022 as
// aggregated by tools/build-exposure-california.js (county x occupancy class
// x wall material x geometry x year-built bin; every figure a server-side
// aggregate, none typed by hand).
//
// Preregistration frozen 2026-12-07, BEFORE the first scoring run (no
// assembled exposure file had been looked at when this header was written).
//
// Fixed choices (made before the run; none is a hypothesis):
//   specific building type  wood direct by the Table 5-1 geometry (W1 up to
//     two stories and 5,000 sq ft, unknown size taken as W1; W2 otherwise);
//     every other wall material takes the Hazus GBS scheme row (West Coast
//     tables pinned from the IN-CORE transcription) of the occupancy class,
//     height class and era, keeps the types of that material, and gives each
//     the Table 5-1 variant of the geometry (expected value, no draw);
//     a class with no scheme row for that height takes the next lower sheet.
//   RES1 has no scheme row: its non-wood cells stay UNMAPPED (the Hazus stock
//     maps RES1 to W1 regardless of material; not adopted here).
//   design level  California benchmark years of the Hazus Inventory
//     Technical Manual 6.0, Table 5-23 (pre-1940 Pre-Code, 1941-1975
//     Low-Code, 1976-1994 Moderate-Code, 1995-2000 High-Code); the 2003-and-
//     later bin is the IBC era of the Hazus 6.1 earthquake model: Tables 5-4
//     / 5-5 at the site's design spectral accelerations (two thirds of the
//     2 %-in-50-year motion of the pilot hazard, Sa(0.2 s) for SDS and
//     Sa(1.0 s) for SD1; uniform-hazard, not risk-targeted).
//   value of a cell  its share of the floor area of its class x material.
//   Eq. 5-29  occupancy-class damage probabilities are floor-area weighted.
//   records the cross-tabulation does not split (unknown year, a combination
//     below the 0.2 % split threshold, unknown wall material) take the
//     area-weighted mean ratio of the finest mapped level available and are
//     reported as imputed.
//
// ── Hypotheses (frozen before the first run; verdicts recorded as measured) ──
//   H9  PARTITION: in every county the 28 occupancy classes partition the
//       stock — their counts sum to the county count exactly and their floor
//       area and value to the county totals within 1e-6 (necessary condition
//       of the pipeline).
//   H10 REFINEMENT: everywhere year cells do not exceed their geometry bin,
//       geometry bins their material and materials their class (counts and
//       floor area; necessary condition).
//   H11 IMPUTED SHARE: at most 10 % of the floor area of every county lies
//       outside the year-split cells (expert band).
//   H12 WOOD: wood-frame buildings (NSI wall material W) carry at least 50 %
//       of the floor area of every county (expert prior).
//   H13 RESIDENTIAL: residential classes (RES1-RES6) hold more than 50 % of
//       the structure value of every county (expert prior).
//   H14 IBC-ERA OVERLAY: taking the 2003-and-later stock through Tables 5-4 /
//       5-5 instead of High-Code moves the county AAL ratio by at most 25 %
//       (expert band). Disclosed: the five sites' design accelerations were
//       computed before this band was written (SDS 0.62-1.94 g, SD1 0.24-
//       0.72 g), so the sign was foreseeable — inward cities Moderate instead
//       of High, coastal cities Very High / Severe.
//   H15 RES1 NON-WOOD: at most 15 % of the RES1 floor area of every county
//       has a non-wood or unknown wall material (expert prior; bounds the
//       unmapped share of the largest class).
//   H16 PLAUSIBILITY: the county building-repair AAL ratio (structural +
//       nonstructural, per year, fraction of the depreciated structure value)
//       lies in [1e-4, 1e-2] for every county (expert band, not a
//       calibration).
//   H17 COVERAGE: at least 85 % of the floor area of every county is mapped
//       to Hazus specific building types (expert band).
//
// Disclosed before the first run: while probing the service, the Los Angeles
// County structure count (2,551,173) and its wood RES1 count (896,975), a
// handful of Los Angeles COM1 wood-cell counts and the Fresno County
// structure count (299,607) were seen; no portfolio loss, share or ratio
// had been computed. Diagnostics without a verdict: type mix, imputed and
// unmapped value, design-level mix, per-occupancy ratios and 50-year damage
// probabilities, AAL in dollars, the sign of the IBC-era effect.
//
// Amendment (2026-12-11, disclosed BEFORE the first valid scoring run): a
// pipeline smoke test on the three completed counties' raw aggregates (with a
// SYNTHETIC placeholder hazard, so no loss figure of it is meaningful) showed
// RES1's non-wood floor-area share at about one half in Fresno — far above
// the H15 band. The mapping choice stays as frozen (RES1 non-wood unmapped;
// the Hazus GBS maps RES1 to W1 unconditionally, and NSI's "M" single-family
// wall is usually veneer on a wood frame — remapping is a REGISTERED
// follow-up, not a silent change); H15 and H17 will be recorded as measured.
// The smoke test is part of engine debugging (it caught a journal-merge bug
// in the scratch reader, none in the engine); its counts are disclosed here.
//
// Post-run record (2026-12-11, after the first valid scoring run; verdicts
// frozen as measured, the report file byte-frozen): H10 / H13 / H14 / H16
// pass; H9 / H11 / H12 / H15 / H17 FAIL, as follows.
//   H9  counts partition EXACTLY in all five counties; the floor-area and
//       value sums sit at 2.1e-14 (Fresno, whose county totals came from the
//       older unpacked request) and 2.9-3.9e-5 relative (the other four,
//       whose class totals are PACKED statistics — floor area truncated to
//       whole square feet per structure — against an unpacked county total).
//       A statistic-granularity artifact of the measurement, not a partition
//       violation; the registered follow-up is a packed county total so the
//       comparison is apples-to-apples.
//   H11 unsplit floor share 6.9 / 7.6 / 12.4 / 23.0 / 25.6 % (Fresno ..
//       Los Angeles) — the 0.2 % year-split threshold skips too much in the
//       diverse large counties; registered follow-up: split more combinations.
//   H12 wood carries only 39.9-45.2 % of the floor area — NSI's modelled
//       wall-type distribution (about one half of RES1 assigned "M") falsifies
//       the expert prior, not the data pipeline.
//   H15 RES1 non-wood share 50.1-50.5 % in EVERY county — the same NSI
//       regional distribution; consequence: with RES1 non-wood unmapped
//       (frozen choice) the largest class contributes no EAL for half its
//       floor area.
//   H17 mapped floor share 52.4-68.8 % — dominated by the RES1 non-wood
//       choice plus the H11 skips; registered follow-ups: the RES1 remap
//       (Hazus maps RES1 to W1 regardless of wall material) and a finer year
//       split. Until then the county AAL ratios are computed on the mapped
//       and imputed stock only and carry the coverage number with them.
//
// Post-run correction of a DIAGNOSIS (2026-12-13, disclosed; no verdict,
// band or measured value of the frozen report changed): while planning the
// registered follow-up, the v1 exposure file was found to carry 32 (San
// Diego) and 33 (Los Angeles) material x geometry combinations ABOVE the
// 0.2 % threshold with no year cells at all — 13.1 % and 16.9 % of the two
// counties' floor area. Pass 2 of those two counties had been planned while
// the parallel pass-1 processes were still writing, i.e. from an incomplete
// pass 1. The H11 record above ("the 0.2 % year-split threshold skips too
// much in the diverse large counties") is therefore wrong for them: their
// genuine threshold tail is 9.8 % and 8.7 %; the rest is a completeness
// defect of the v1 file. H11 stays FAIL as measured (12.4 / 23.0 / 25.6 %);
// the imputed share of the two counties' loss is larger than the threshold
// alone would cause. Fresno, Sacramento and San Francisco have no such
// combination. The H9 diagnosis (packed class totals against an unpacked
// county total) stands.
//
// The follow-up is measured by tools/scorecard-loss-california-exposure-v2.js
// on the complete cross-tabulation of tools/build-exposure-california-v2.js.
//
// Usage: node tools/scorecard-loss-california-exposure.js [--write] [--only <siteKey>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Physics = require('../public/physics.js');
const Loss = require('../public/loss-estimation.js');
const CSM = require('./scorecard-loss-california-csm.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'loss-california-exposure-report.json');
const EXPOSURE_PATH = path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json');
const CSM_DATA_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-csm.json');
const HAZUS_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json');
const MODEL_PATH = path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json');
const MODEL = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
const NS_REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json');
const INVENTORY_MANUAL_SHA256 = 'c775ed169f0edd76dc628e2f048d15be1c83fd80c3210d684d576fe82d7f9e42';
const SITE_COUNTY = { fresno: '06019', sacramento: '06067', sanfrancisco: '06075', sandiego: '06073', losangeles: '06037' };
const MCE_RATE = -Math.log(1 - 0.02) / 50;
const IM_LO_GAL = 0.5, IM_HI_GAL = 60000, IM_N = 200;   // the working grid of the frozen capacity-spectrum scorecard
const G = Loss.STANDARD_GAL;
const RESIDENTIAL = ['RES1', 'RES2', 'RES3A-F', 'RES4', 'RES5', 'RES6'];

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const p8 = (v) => (v == null ? null : +v.toPrecision(8));
const p6 = (v) => (v == null ? null : +v.toPrecision(6));

/** Design spectral accelerations of a site (g): two thirds of the 2 %-in-50-year Sa(0.2 s) and Sa(1.0 s). */
function designAccelerations(site) {
  const grid = Loss.logGrid(IM_LO_GAL, IM_HI_GAL, IM_N);
  const h02 = Physics.hazardCurve(MODEL, site, 'sa:0.20', { years: 50, imLevels: grid }).meanRate;
  const h1 = Physics.hazardCurve(MODEL, site, 'sa:1.00', { years: 50, imLevels: grid }).meanRate;
  const sa02 = CSM.invertRate(grid, h02, MCE_RATE) / G, sa10 = CSM.invertRate(grid, h1, MCE_RATE) / G;
  return { sa02G: p8(sa02), sa10G: p8(sa10), sdsG: p8(2 * sa02 / 3), sd1G: p8(2 * sa10 / 3) };
}

/** Facts of one county straight from the exposure file (no mapping involved). */
function countyFacts(exposure, fips) {
  const county = exposure.counties[fips];
  const f = { label: county.label, count: county.total.count, sqft: county.total.sqft, valueUsd: county.total.valueUsd, materials: county.materials };
  let classCount = 0, classSqft = 0, classValue = 0, woodSqft = 0, residentialValue = 0, unsplitSqft = 0;
  let minGeometryCoverage = 1, minGeometryCoverageAt = null, violations = [];
  for (const occ in county.classes) {
    const cls = county.classes[occ];
    classCount += cls.count; classSqft += cls.sqft; classValue += cls.valueUsd;
    if (RESIDENTIAL.includes(occ)) residentialValue += cls.valueUsd;
    let splitSqft = 0, materialSqft = 0;
    for (const m in cls.materials) {
      const mat = cls.materials[m];
      materialSqft += mat.sqft;
      if (m === 'W') woodSqft += mat.sqft;
      if (mat.count > cls.count + 1e-9 || mat.sqft > cls.sqft * (1 + 1e-9)) violations.push(`${occ}|${m}: material above class`);
      let geometrySqft = 0;
      for (const g in mat.geometries) {
        const geo = mat.geometries[g];
        geometrySqft += geo.sqft;
        if (geo.count > mat.count + 1e-9 || geo.sqft > mat.sqft * (1 + 1e-9)) violations.push(`${occ}|${m}|${g}: geometry above material`);
        if (!geo.years) continue;
        let yearCount = 0, yearSqft = 0;
        for (const y in geo.years) { yearCount += geo.years[y].count; yearSqft += geo.years[y].sqft; }
        if (yearCount > geo.count + 1e-9 || yearSqft > geo.sqft * (1 + 1e-9)) violations.push(`${occ}|${m}|${g}: year cells above geometry`);
        splitSqft += yearSqft;
      }
      if (mat.sqft >= 0.002 * county.total.sqft && mat.sqft > 0) {
        const coverage = geometrySqft / mat.sqft;
        if (coverage < minGeometryCoverage) { minGeometryCoverage = coverage; minGeometryCoverageAt = `${occ}|${m}`; }
      }
    }
    unsplitSqft += cls.sqft - splitSqft;
  }
  f.classCountSum = classCount; f.classSqftSum = classSqft; f.classValueSum = classValue;
  f.partition = { countExact: classCount === county.total.count, sqftRelDiff: Math.abs(classSqft - county.total.sqft) / county.total.sqft, valueRelDiff: Math.abs(classValue - county.total.valueUsd) / county.total.valueUsd };
  f.refinementViolations = violations;
  f.woodFloorShare = woodSqft / county.total.sqft;
  f.residentialValueShare = residentialValue / county.total.valueUsd;
  f.unsplitFloorShare = unsplitSqft / county.total.sqft;
  f.minGeometryCoverage = { coverage: minGeometryCoverage, at: minGeometryCoverageAt };
  const res1 = county.classes.RES1;
  f.res1NonWoodShare = res1 && res1.sqft > 0 ? (res1.sqft - (res1.materials.W ? res1.materials.W.sqft : 0)) / res1.sqft : null;
  return f;
}

function hazusTables() {
  const csm = JSON.parse(fs.readFileSync(CSM_DATA_PATH, 'utf8'));
  const hazus = JSON.parse(fs.readFileSync(HAZUS_PATH, 'utf8'));
  return { capacity: csm.capacity, structural: hazus.structural, nonstructuralDrift: csm.nonstructuralDrift, nonstructuralAccel: csm.nonstructuralAccel, degradationK: csm.degradationK, repair: csm.repairCostRatioPct };
}

/** One site: its county's facts and two portfolio runs (primary, and the 2003+ stock as High-Code). */
function computeSite(siteKey, exposure, hazus) {
  const site = CSM.SITES[siteKey];
  const fips = SITE_COUNTY[siteKey];
  const design = designAccelerations(site);
  const levels = CSM.hazardLevels(site);
  const cache = {};
  const primary = Loss.portfolioLoss(exposure, fips, levels, hazus, { site: { sdsG: design.sdsG, sd1G: design.sd1G }, responseCache: cache });
  const highCode = Loss.portfolioLoss(exposure, fips, levels, hazus, { site: null, responseCache: cache });
  const facts = countyFacts(exposure, fips);
  const occupations = {};
  let mappedSqft = 0;
  for (const occ in primary.byOccupancy) {
    mappedSqft += primary.byOccupancy[occ].mappedSqft;
    const o = primary.byOccupancy[occ];
    occupations[occ] = { count: o.count, sqft: p8(o.sqft), valueUsd: p8(o.valueUsd), ealRatio: p8(o.ealRatio), ealUsd: p8(o.ealUsd),
      mappedSqftShare: p6(o.mappedSqft / Math.max(1e-300, o.sqft)), imputedSqftShare: p6(o.imputedSqft / Math.max(1e-300, o.sqft)), unmappedSqftShare: p6(o.unmappedSqft / Math.max(1e-300, o.sqft)),
      probs50y: { structural: o.probs50y.structural.map(p8), nonstructuralDrift: o.probs50y.nonstructuralDrift.map(p8), nonstructuralAccel: o.probs50y.nonstructuralAccel.map(p8) } };
  }
  const types = {};
  for (const key in primary.types) types[key] = { sqft: p8(primary.types[key].sqft), valueUsd: p8(primary.types[key].valueUsd), ealRatio: p8(primary.types[key].valueUsd > 0 ? primary.types[key].ealUsd / primary.types[key].valueUsd : null) };
  return {
    site: siteKey, siteLabel: site.label, county: fips, designAccelerations: design,
    hazard: { sas475Gal: p8(CSM.invertRate(levels.gridGal, levels.annualRates, 1 / 475)), sas2475Gal: p8(CSM.invertRate(levels.gridGal, levels.annualRates, 1 / 2475)) },
    facts,
    primary: { ealRatio: p8(primary.total.ealRatio), ealUsdPerYear: p8(primary.total.ealUsd), mappedValueShare: p6(primary.total.mappedValueUsd / primary.total.valueUsd), mappedSqftShare: p6(primary.total.sqft > 0 ? mappedSqft / primary.total.sqft : null), imputedValueShare: p6(primary.total.imputedValueUsd / primary.total.valueUsd), unmappedValueShare: p6(primary.total.unmappedValueUsd / primary.total.valueUsd) },
    highCode: { ealRatio: p8(highCode.total.ealRatio), ealUsdPerYear: p8(highCode.total.ealUsd) },
    ibcEraRatio: highCode.total.ealRatio > 0 ? p6(primary.total.ealRatio / highCode.total.ealRatio) : null,
    byOccupancy: occupations, types
  };
}

function evaluate(results) {
  const keys = Object.keys(results);
  const partial = keys.length < Object.keys(SITE_COUNTY).length;
  const rows = keys.map((k) => ({ site: k, county: results[k].county, r: results[k] }));
  const every = (fn) => rows.every(fn);
  const h = (name, hypothesis, detail, pass) => Object.assign({ hypothesis, evaluated: !partial, pass: !partial && !!pass }, detail);
  return {
    partial,
    H9_partition: h('H9', 'the 28 occupancy classes partition the stock of every county', {
      rows: rows.map((x) => ({ site: x.site, countExact: x.r.facts.classCountSum === x.r.facts.count, countSum: x.r.facts.classCountSum, count: x.r.facts.count, sqftRelDiff: x.r.facts.partition.sqftRelDiff, valueRelDiff: x.r.facts.partition.valueRelDiff })),
      maxSqftRelDiff: Math.max(...rows.map((x) => x.r.facts.partition.sqftRelDiff)), maxValueRelDiff: Math.max(...rows.map((x) => x.r.facts.partition.valueRelDiff))
    }, every((x) => x.r.facts.partition.countExact && x.r.facts.partition.sqftRelDiff <= 1e-6 && x.r.facts.partition.valueRelDiff <= 1e-6)),
    H10_refinement: h('H10', 'year cells never exceed their geometry bin, bins their material, materials their class', {
      violations: rows.flatMap((x) => x.r.facts.refinementViolations.map((v) => x.site + ' ' + v)),
      minGeometryCoverage: Math.min(...rows.map((x) => x.r.facts.minGeometryCoverage.coverage))
    }, every((x) => x.r.facts.refinementViolations.length === 0)),
    H11_imputed_share: h('H11', 'at most 10 % of the floor area lies outside the year-split cells', {
      maxUnsplitFloorShare: Math.max(...rows.map((x) => x.r.facts.unsplitFloorShare)),
      rows: rows.map((x) => ({ site: x.site, unsplitFloorShare: p6(x.r.facts.unsplitFloorShare), imputedValueShare: x.r.primary.imputedValueShare }))
    }, every((x) => x.r.facts.unsplitFloorShare <= 0.10)),
    H12_wood: h('H12', 'wood-frame buildings carry at least 50 % of the floor area', {
      minWoodFloorShare: Math.min(...rows.map((x) => x.r.facts.woodFloorShare)),
      rows: rows.map((x) => ({ site: x.site, woodFloorShare: p6(x.r.facts.woodFloorShare) }))
    }, every((x) => x.r.facts.woodFloorShare >= 0.5)),
    H13_residential: h('H13', 'residential classes hold more than 50 % of the structure value', {
      minResidentialValueShare: Math.min(...rows.map((x) => x.r.facts.residentialValueShare)),
      rows: rows.map((x) => ({ site: x.site, residentialValueShare: p6(x.r.facts.residentialValueShare) }))
    }, every((x) => x.r.facts.residentialValueShare > 0.5)),
    H14_ibc_era_overlay: h('H14', 'Tables 5-4 / 5-5 for the 2003+ stock move the county AAL ratio by at most 25 % (against High-Code)', {
      rows: rows.map((x) => ({ site: x.site, primaryOverHighCode: x.r.ibcEraRatio, design: x.r.designAccelerations })),
      minRatio: Math.min(...rows.map((x) => x.r.ibcEraRatio)), maxRatio: Math.max(...rows.map((x) => x.r.ibcEraRatio))
    }, every((x) => Math.abs(x.r.ibcEraRatio - 1) <= 0.25)),
    H15_res1_non_wood: h('H15', 'at most 15 % of the RES1 floor area has a non-wood or unknown wall material', {
      maxRes1NonWoodShare: Math.max(...rows.map((x) => x.r.facts.res1NonWoodShare)),
      rows: rows.map((x) => ({ site: x.site, res1NonWoodShare: p6(x.r.facts.res1NonWoodShare) }))
    }, every((x) => x.r.facts.res1NonWoodShare != null && x.r.facts.res1NonWoodShare <= 0.15)),
    H16_plausibility: h('H16', 'county building-repair AAL ratio in [1e-4, 1e-2] per year (expert band, not a calibration)', {
      band: [1e-4, 1e-2], minRatio: Math.min(...rows.map((x) => x.r.primary.ealRatio)), maxRatio: Math.max(...rows.map((x) => x.r.primary.ealRatio)),
      rows: rows.map((x) => ({ site: x.site, ealRatio: x.r.primary.ealRatio, ealUsdPerYear: x.r.primary.ealUsdPerYear }))
    }, every((x) => x.r.primary.ealRatio >= 1e-4 && x.r.primary.ealRatio <= 1e-2)),
    H17_coverage: h('H17', 'at least 85 % of the floor area is mapped to Hazus specific building types', {
      minMappedSqftShare: Math.min(...rows.map((x) => x.r.primary.mappedSqftShare)),
      rows: rows.map((x) => ({ site: x.site, mappedSqftShare: x.r.primary.mappedSqftShare, mappedValueShare: x.r.primary.mappedValueShare, unmappedValueShare: x.r.primary.unmappedValueShare }))
    }, every((x) => x.r.primary.mappedSqftShare >= 0.85))
  };
}

function buildReport(results) {
  const exposure = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
  const nsReport = JSON.parse(fs.readFileSync(NS_REPORT_PATH, 'utf8'));
  // INFORMATIONAL ONLY: a portfolio type-level aggregates several occupancy
  // classes (each with its own repair-cost table), so its EAL ratio cannot
  // equal the frozen single-typology figure of follow-up (2); the honest
  // unit identity (one type == analyzeBuilding exactly) is locked by
  // tests/loss-exposure.test.js on synthetic exposures.
  const consistency = { informational: true, note: 'portfolio type-level mixes occupancy classes; compare against the frozen single-typology figures only qualitatively', rows: {} };
  for (const k of Object.keys(results)) {
    const frozen = nsReport.results[k] && nsReport.results[k].typologies;
    consistency.rows[k] = {};
    for (const ty of CSM.TYPOLOGIES) {
      const here = results[k].types[ty.type + '-' + ty.level];
      consistency.rows[k][ty.id] = frozen && here && here.ealRatio != null && frozen[ty.id].ealRatio.building > 0 ? { exposureRun: here.ealRatio, frozenSingleTypology: frozen[ty.id].ealRatio.building, ratio: p6(here.ealRatio / frozen[ty.id].ealRatio.building) } : null;
    }
  }
  return {
    schema: 'quake-sim-loss-california-exposure-v1',
    generatedAt: new Date().toISOString().slice(0, 10),
    preregistration: 'tools/scorecard-loss-california-exposure.js header (frozen 2026-12-07, before the first scoring run)',
    method: {
      exposure: exposure.provenance.nsi.method,
      mapping: 'wood direct by Table 5-1 geometry; other materials by the Hazus GBS scheme row (expected value) with Table 5-1 height variants; RES1 non-wood unmapped',
      designLevel: 'Hazus Inventory Technical Manual 6.0 Table 5-23 California benchmark years; 2003+ bin by Hazus 6.1 earthquake Tables 5-4 / 5-5 at the site design spectral accelerations (uniform-hazard 2 % in 50 years x 2/3)',
      loss: 'building repair EAL (structural + drift-sensitive + acceleration-sensitive, the frozen capacity-spectrum performance points), a fraction of the depreciated structure value per year; county under the uniform hazard of its pilot site',
      probabilities: 'Poisson, 50-year horizon, floor-area weighted (Eq. 5-29)',
      units: { ealRatio: 'fraction of structure value per year', ealUsdPerYear: 'US dollars per year (NSI 2022 price level)' }
    },
    provenance: {
      exposure: { file: 'public/geojson/exposure-california-nsi.json', sha256: sha256File(EXPOSURE_PATH), dataset: exposure.provenance.nsi.title, dataLastEditDate: exposure.provenance.nsi.layer.dataLastEditDate, retrievedAt: exposure.provenance.nsi.retrievedAt },
      hazusInventoryManual: { title: 'FEMA Hazus 6.0 Inventory Technical Manual (2022)', table: '5-23 California row', pdfSha256: INVENTORY_MANUAL_SHA256, url: 'https://www.fema.gov/sites/default/files/documents/fema_hazus-6-inventory-technical-manual.pdf' },
      hazusCsm: { dataFileSha256: sha256File(CSM_DATA_PATH) }, hazusFragility: { dataFileSha256: sha256File(HAZUS_PATH) },
      hazard: { model: 'public/geojson/psha-source-model-california.json', sha256: sha256File(MODEL_PATH), schema: JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8')).schema, vs30: 600 },
      nsReport: { file: 'tools/data/loss-california-ns-report.json', generatedAt: nsReport.generatedAt }
    },
    limitations: [
      'the whole county is scored under the hazard of one site (uniform-hazard portfolio); hazard varies across a county',
      'NSI is a modelled inventory; med_yr_blt is a census-tract median, not the year of the structure',
      'RES1 non-wood cells are unmapped (reported); records outside the year-split cells take the mean ratio of their finest mapped level (reported as imputed)',
      'the IBC-era design level uses the uniform-hazard 2 %-in-50-year motion, not the risk-targeted MCE_R, and site soil effects only as far as the Vs30 = 600 pilot hazard carries them'
    ],
    siteCounty: SITE_COUNTY,
    results,
    consistencyWithNonstructuralReport: consistency,
    verdicts: evaluate(results)
  };
}

function main() {
  const argv = process.argv.slice(2);
  const only = argv.indexOf('--only');
  const keys = only >= 0 ? [argv[only + 1]] : Object.keys(SITE_COUNTY);
  for (const k of keys) if (!SITE_COUNTY[k]) throw new Error('unknown site ' + k);
  const exposure = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
  const hazus = hazusTables();
  const results = {};
  for (const k of keys) {
    const t0 = Date.now();
    results[k] = computeSite(k, exposure, hazus);
    console.error(k + ' done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const report = buildReport(results);
  if (argv.includes('--write')) {
    if (only >= 0) throw new Error('--write needs the full run (no --only)');
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  }
  console.log(JSON.stringify(report, null, 1));
}

module.exports = { SITE_COUNTY, MCE_RATE, designAccelerations, countyFacts, computeSite, evaluate, buildReport };
if (require.main === module) main();
