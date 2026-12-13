#!/usr/bin/env node
'use strict';
// tools/scorecard-loss-california-exposure-v2.js — v7.2.1 C3 follow-up (5):
// the COUNTY PORTFOLIO loss of California on the COMPLETE building exposure,
// closing the four follow-ups the v1 exposure report registered:
//   (1) the county total against the same statistic as the cells (H9 of v1);
//   (2) RES1 mapped to wood whatever the NSI wall material (H15 / H17 of v1);
//   (3) the year split of every combination (H11 of v1);
//   (4) more counties: all 58.
// The exposure is tools/data/exposure-california-nsi-v2.json, built by
// tools/build-exposure-california-v2.js from the USACE National Structure
// Inventory 2022 (one grouped statistic query per county shard: occupancy
// class x wall material x geometry x year-built bin, with counts, floor areas
// and values; ungrouped county totals; the centroid of the structures).
// The consequence model is the frozen engine of follow-ups (1)-(3):
// Hazus 6.1 capacity-spectrum performance points, structural and
// nonstructural fragility, building repair loss (public/loss-estimation.js,
// byte-unchanged in this batch).
//
// Preregistration frozen 2026-12-13, BEFORE the first scoring run and before
// any v2 cross-tabulation was assembled or inspected (the statewide fetch was
// in flight; only raw responses had been journaled).
//
// ── Fixed choices (made before the run; none is a hypothesis) ──
//   exposure   the v2 file: 58 counties, complete cross-tabulation (no split
//              threshold), ungrouped county totals, structure centroid.
//   RES1 rule  the Hazus general building stock rule: RES1 is wood whatever
//              the NSI wall material says (W1 up to two stories and 5,000 sq
//              ft, W2 otherwise) — IN-CORE's NSI mapping rule. The v1 rule
//              (RES1 non-wood unmapped) stays the comparison arm at the five
//              pilot sites.
//   geometry   the seven v1 bins for every wall material (the four low-rise
//              ones were wood-only in v1); the engine maps them unchanged.
//   site       the centroid of the county's structures — the mean of the
//              layer's x / y coordinate columns, the part means of a grid
//              county weighted by their counts — at Vs30 = 600, under the
//              app's California hazard pack; hazard levels by the frozen
//              capacity-spectrum recipe, design spectral accelerations as in
//              the v1 scorecard (Inventory Technical Manual 6.0 Table 5-23;
//              earthquake Tables 5-4 / 5-5).
//   value      a cell's value is its floor-area share of its class x material
//              (the engine, unchanged); the measured cell values serve H23.
//   records the cross-tabulation does not reach (unknown year, unknown
//              height, another wall material, a class outside the 28) take
//              the area-weighted mean ratio of the finest mapped level
//              available (engine) and are reported.
//   scored     a county with at least 20,000 structures in the v2 totals.
//
// ── Hypotheses (frozen before the first run; verdicts recorded as measured) ──
//   P1  PARTITION (a check, not a prediction): in every county the cells
//       partition the county — their counts sum to the ungrouped county count
//       EXACTLY, their floor area and value to the ungrouped totals within
//       1e-9; the packed statistic of the totals request agrees with the
//       count and the floor area of every part (the builder checks it part by
//       part) and the packed floor area equals the county's; where the
//       service returned the count of the WHOLE county envelope, the shards
//       sum to it exactly (guards the grid lines); and in the five v1
//       counties the count equals the frozen v1 count (a shard sum on other
//       grid lines).  [amended before the run — second amendment below]
//   H18 COVERAGE: at least 85 % of the classified floor area of every scored
//       county is mapped to Hazus specific building types (the H17 band of
//       v1, re-tested under the wood rule and the complete split).
//   H19 UNSPLIT: records outside the year cells (unknown year, unknown
//       height) are at most 1 % of the floor area of every scored county.
//   H20 RES1 ROBUSTNESS: at the five v1 pilot sites, the RES1 occupancy-class
//       EAL ratio of the complete stock under the wood rule differs from the
//       frozen v1 figure (wood cells only) by at most 25 % in every county.
//       No directional prediction.
//   H21 PLAUSIBILITY: the county building-repair AAL ratio (structural +
//       nonstructural, per year, fraction of the depreciated structure value)
//       at the centroid site lies in [1e-4, 1e-2] for every scored county
//       (the H16 band of v1; a band, not a calibration).
//   H22 HAZARD SCALING: across the scored counties the AAL ratio and the
//       site's RP475 Sa(0.3 s) have a Spearman rank correlation of at least
//       0.5 (hazard should dominate the stock composition).
//   H23 VALUE HOMOGENEITY: within a class x material, the value per square
//       foot of the known-year cells deviates from the material's mean by a
//       floor-area-weighted mean absolute deviation of at most 15 % in every
//       scored county (the engine allocates value by area; this measures the
//       assumption). No directional prediction.
//
// Disclosed before the first run (what had been seen when this header was
// written): raw aggregate responses of the channel probes — San Francisco's
// material counts and packed sums (already public in the v1 file), the row
// count of a 142-group occupancy x material count table and its first rows,
// about ten material x geometry x year cells of San Francisco, the structure
// counts of three Los Angeles shards; Alpine's structure count and its first
// raw rows; a STRUCTURE check of Alpine's assembled county (keys only, no
// figure printed). Diagnostics derived from the frozen v1 file and journal:
// the v1 unsplit shares by cause and by candidate threshold, the RES1 and
// RES1-non-wood floor shares, the unknown-material and unknown-height shares
// of the five v1 counties. So: H18's direction is foreseeable (the wood rule
// maps 19.0-26.7 points of floor area that v1 left unmapped) but not its
// verdict (Fresno may stay under 85 %); H19 was 0.00 % in the five v1
// counties; P1 is arithmetic. The other 53 counties are unexamined.
// Smoke of this file's code on a SYNTHETIC v2-shaped exposure made of the
// frozen v1 Fresno county (v1 data, v1 pilot site as the "centroid"): the
// v1-rule arm reproduced the frozen v1 figures exactly, and the county ratio
// under the wood rule came out 0.0009355237 against 0.00071893449 — a v1-data
// figure (v1's unsplit non-wood RES1 records included), not a v2
// measurement; it bears on no verdict below (H20 is the RES1 class ratio).
//
// Amendment (2026-12-13, disclosed BEFORE the first scoring run; the site
// definition only): the header first read "the service's CentroidAggregate".
// While fetching, that aggregate proved too slow for the large counties
// (killed through three levels of quartering on Los Angeles) and, asked on
// two one-kilometre cells, it answered the CENTRE OF THE QUERY ENVELOPE
// (within 0.2 m) — not a centroid of the points. On San Francisco County it
// sat 0.2 km east and 1.2 km north of the mean of the layer's x / y columns,
// the structure coordinates NSI itself publishes. The site is now that mean
// (a plain AVG per shard, 1-9 s). Seen while checking the amended assembly:
// the centroid coordinates of San Francisco and Alpine. No loss, share or
// coverage figure had been computed at the time of either version.
//
// Disclosed after the assembly, still BEFORE the first scoring run (the
// integrity summary of the assembled file; no loss, share or coverage
// figure): 11,704,506 structures in 77,895 year cells; no structure of an
// unclassified occupancy, of unknown height, of unknown year or of a wall
// material outside W / M / C / S / H in any county; the five v1 counties
// count exactly as in the frozen v1 file (Los Angeles 2,551,173, a v1 shard
// sum on other grid lines); the service returned no whole-envelope count for
// Los Angeles (its guard is null there). So H19 is now foreseeable (zero
// everywhere), as P1 was from the start.
//
// Second amendment (2026-12-13, still BEFORE the first scoring run; P1's
// arithmetic only). The data-file anchor of tests/loss-exposure-v2.test.js
// failed on the first assembled file, on Los Angeles, twice:
//   (a) one Los Angeles shard had been journaled BOTH quartered and
//       unquartered by concurrent fetch processes, and the file summed it
//       twice (2,863,810 cells against 2,551,173 totals). The builder now
//       refuses overlapping leaves. The two partitions of that shard agree
//       exactly — 312,637 structures both ways — and P1 gains the frozen v1
//       count of the five pilot counties: a shard sum on other grid lines,
//       and the only whole-count guard of Los Angeles, where the service
//       returned none.
//   (b) "the packed statistic carries the same count" cannot be decided over
//       a whole county: the floor area of Los Angeles (7.38e9 sqft) overflows
//       the 2^32 slot, and the first file read a packed count of 2,551,174.
//       P1 now asks the packed statistic to agree with the count and the
//       floor area of every part (the builder throws otherwise; all 154
//       journaled parts agree) and the packed floor area to equal the
//       county's within the per-structure truncation.
// No loss, share or coverage figure had been computed at the time of this
// amendment; no band moved.
//
// FIRST RUN — 2026-12-13, written to
// tools/data/loss-california-exposure-v2-report.json, verdicts frozen as
// measured (tests/loss-exposure-v2.test.js locks them and replays a county):
//   P1  PASS  max relative differences 1.2e-13 (floor area) and 3.2e-13
//             (value); 57 whole-envelope counts, the five frozen v1 counts
//   H18 PASS  lowest mapped floor-area share 98.79 % (Humboldt)
//   H19 PASS  no county has an unsplit record
//   H20 PASS  largest shift 8.73 % (San Diego 1.0873; Fresno 1.0065, Los
//             Angeles 0.9972, Sacramento 1.0197, San Francisco 1.0002)
//   H21 PASS  2.68e-4 (Siskiyou) .. 7.06e-3 (Imperial) over 44 scored
//             counties; statewide 0.00355, \$17.2 billion a year
//   H22 PASS  Spearman 0.979 (n = 44)
//   H23 FAIL  Imperial 18.56 %, above the 15 % band; every other county
//             within (statewide floor-area-weighted mean 8.33 %)
// Post-run diagnosis of H23 — no verdict or band moved: value is not
// proportional to floor area for agricultural stock. One Imperial cell
// (AGR1, concrete, over 5,000 sqft, built 1995-2002; 9.74 million sqft, 4.9 %
// of the county) is valued by NSI at \$0.10 per sqft, against \$57-157 in the
// other cells of the same class and material; the material's mean falls to
// \$1.40 and every other cell deviates from it 39- to 110-fold. Without that
// one cell the county would sit at 14.1 %. The engine allocates a cell's
// value by floor area (the assumption H23 measures); the complete v2 year
// cells carry their own values, which the engine does not read yet.
//
// Usage: node tools/scorecard-loss-california-exposure-v2.js [--write] [--only <fips>]
//   --only gives a partial report (diagnostics only, no verdict) and never writes.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Physics = require('../public/physics.js');
const Loss = require('../public/loss-estimation.js');
const CSM = require('./scorecard-loss-california-csm.js');
const V1 = require('./scorecard-loss-california-exposure.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tools', 'data', 'loss-california-exposure-v2-report.json');
const EXPOSURE_PATH = path.join(ROOT, 'tools', 'data', 'exposure-california-nsi-v2.json');
const CSM_DATA_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-csm.json');
const HAZUS_PATH = path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json');
const MODEL_PATH = path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json');
const V1_REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-exposure-report.json');
const V1_EXPOSURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'exposure-california-nsi.json'), 'utf8'));
const NS_REPORT_PATH = path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json');
const MIN_STRUCTURES = 20000;
const RES1_RULE = 'wood';
const RESIDENTIAL = ['RES1', 'RES2', 'RES3A-F', 'RES4', 'RES5', 'RES6'];
const FAMILIES = ['structural', 'nonstructuralDrift', 'nonstructuralAccel'];

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const p8 = (v) => (v == null ? null : +v.toPrecision(8));
const p6 = (v) => (v == null ? null : +v.toPrecision(6));
const share = (num, den) => (den > 0 ? num / den : null);

/** Spearman rank correlation (average ranks for ties). */
function spearman(x, y) {
  const n = x.length;
  const ranks = (v) => { const order = v.map((a, i) => [a, i]).sort((a, b) => a[0] - b[0]); const r = new Array(n); for (let i = 0; i < n;) { let j = i; while (j + 1 < n && order[j + 1][0] === order[i][0]) j++; for (let k = i; k <= j; k++) r[order[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; };
  const rx = ranks(x), ry = ranks(y), mean = (n + 1) / 2;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - mean) * (ry[i] - mean); sxx += (rx[i] - mean) ** 2; syy += (ry[i] - mean) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
}

/** Facts of one county straight from the exposure file (no mapping, no loss). `v1Counts` (optional): frozen counts of the v1 file by county — an independent shard sum on other grid lines. */
function countyFacts(exposure, fips, v1Counts) {
  const county = exposure.counties[fips];
  const total = county.total;
  const packed = county.packedTotal;
  const v1Count = v1Counts && v1Counts[fips] != null ? v1Counts[fips] : null;
  const f = { label: county.label, count: total.count, sqft: total.sqft, valueUsd: total.valueUsd };
  let cellCount = 0, cellSqft = 0, cellValue = 0, unknownYearSqft = 0, unknownHeightSqft = 0, woodSqft = 0, residentialValue = 0;
  let deviationArea = 0, deviationSqft = 0;
  for (const occ in county.classes) {
    const cls = county.classes[occ];
    cellCount += cls.count; cellSqft += cls.sqft; cellValue += cls.valueUsd;
    if (RESIDENTIAL.includes(occ)) residentialValue += cls.valueUsd;
    for (const m in cls.materials) {
      const mat = cls.materials[m];
      if (m === 'W') woodSqft += mat.sqft;
      if (mat.unknownHeight) unknownHeightSqft += mat.unknownHeight.sqft;
      // value per square foot of the material's known-year cells, and each cell's distance from it
      let yearSqft = 0, yearValue = 0;
      for (const g in mat.geometries) for (const y in mat.geometries[g].years || {}) { yearSqft += mat.geometries[g].years[y].sqft; yearValue += mat.geometries[g].years[y].valueUsd; }
      const meanRate = yearSqft > 0 ? yearValue / yearSqft : 0;
      for (const g in mat.geometries) {
        const geo = mat.geometries[g];
        let split = 0;
        for (const y in geo.years || {}) {
          const cell = geo.years[y];
          split += cell.sqft;
          if (cell.sqft > 0 && meanRate > 0) { deviationArea += cell.sqft * Math.abs(cell.valueUsd / cell.sqft - meanRate) / meanRate; deviationSqft += cell.sqft; }
        }
        unknownYearSqft += geo.sqft - split;
      }
    }
  }
  let unclassifiedCount = 0, unclassifiedSqft = 0, unclassifiedValue = 0;
  for (const k in county.unclassified) { unclassifiedCount += county.unclassified[k].count; unclassifiedSqft += county.unclassified[k].sqft; unclassifiedValue += county.unclassified[k].valueUsd; }
  f.cells = { count: cellCount + unclassifiedCount, sqft: cellSqft + unclassifiedSqft, valueUsd: cellValue + unclassifiedValue };
  f.partition = {
    countExact: f.cells.count === total.count, sqftRelDiff: Math.abs(f.cells.sqft - total.sqft) / total.sqft, valueRelDiff: Math.abs(f.cells.valueUsd - total.valueUsd) / total.valueUsd,
    // the packed statistic (count x 2^32 + whole square feet, summed per part): its floor area is the county's within what the
    // per-structure flooring left out — under one square foot per structure (a whole county's packed values overflow 2^53)
    packedConsistent: Number.isFinite(packed.sqft) && Number.isFinite(packed.truncation) && packed.sqft >= 0 && packed.truncation >= 0 && packed.truncation <= total.count + 1e-3 &&
      Math.abs(total.sqft - packed.sqft - packed.truncation) <= 1e-9 * total.sqft + 1,
    wholeEnvelopeCount: county.wholeEnvelopeCount, shardsMatchWholeEnvelope: county.wholeEnvelopeCount == null ? null : county.wholeEnvelopeCount === total.count,
    v1Count, v1CountAgrees: v1Count == null ? null : v1Count === total.count
  };
  f.partition.pass = f.partition.countExact && f.partition.sqftRelDiff <= 1e-9 && f.partition.valueRelDiff <= 1e-9 && f.partition.packedConsistent &&
    f.partition.shardsMatchWholeEnvelope !== false && f.partition.v1CountAgrees !== false;
  f.unclassifiedFloorShare = share(unclassifiedSqft, total.sqft);
  f.unsplitFloorShare = share(unknownYearSqft + unknownHeightSqft, total.sqft);
  f.unknownYearSqft = unknownYearSqft; f.unknownHeightSqft = unknownHeightSqft;
  f.woodFloorShare = share(woodSqft, total.sqft);
  f.residentialValueShare = share(residentialValue, total.valueUsd);
  f.valueDeviation = share(deviationArea, deviationSqft);
  const res1 = county.classes.RES1;
  f.res1NonWoodShare = res1 && res1.sqft > 0 ? (res1.sqft - (res1.materials.W ? res1.materials.W.sqft : 0)) / res1.sqft : null;
  return f;
}

function hazusTables() {
  const csm = JSON.parse(fs.readFileSync(CSM_DATA_PATH, 'utf8'));
  const hazus = JSON.parse(fs.readFileSync(HAZUS_PATH, 'utf8'));
  return { capacity: csm.capacity, structural: hazus.structural, nonstructuralDrift: csm.nonstructuralDrift, nonstructuralAccel: csm.nonstructuralAccel, degradationK: csm.degradationK, repair: csm.repairCostRatioPct };
}

/** Headline figures of one portfolio run. */
function summary(run) {
  let mappedSqft = 0;
  for (const occ in run.byOccupancy) mappedSqft += run.byOccupancy[occ].mappedSqft;
  return {
    ealRatio: p8(run.total.ealRatio), ealUsdPerYear: p8(run.total.ealUsd),
    mappedValueShare: p6(share(run.total.mappedValueUsd, run.total.valueUsd)), mappedSqftShare: p6(share(mappedSqft, run.total.sqft)),
    imputedValueShare: p6(share(run.total.imputedValueUsd, run.total.valueUsd)), unmappedValueShare: p6(share(run.total.unmappedValueUsd, run.total.valueUsd))
  };
}

function occupancyRows(run) {
  const out = {};
  for (const occ in run.byOccupancy) {
    const o = run.byOccupancy[occ];
    out[occ] = { count: o.count, sqft: p8(o.sqft), valueUsd: p8(o.valueUsd), ealRatio: p8(o.ealRatio), ealUsd: p8(o.ealUsd),
      mappedSqftShare: p6(share(o.mappedSqft, o.sqft)), imputedSqftShare: p6(share(o.imputedSqft, o.sqft)), unmappedSqftShare: p6(share(o.unmappedSqft, o.sqft)),
      p50complete: { structural: p8(o.probs50y.structural[3]), nonstructuralDrift: p8(o.probs50y.nonstructuralDrift[3]), nonstructuralAccel: p8(o.probs50y.nonstructuralAccel[3]) } };
  }
  return out;
}

function typeRows(run) {
  const out = {};
  for (const key in run.types) out[key] = { sqft: p8(run.types[key].sqft), valueUsd: p8(run.types[key].valueUsd), ealRatio: p8(run.types[key].valueUsd > 0 ? run.types[key].ealUsd / run.types[key].valueUsd : null) };
  return out;
}

function hazardAnchors(levels) {
  return { sas475Gal: p8(CSM.invertRate(levels.gridGal, levels.annualRates, 1 / 475)), sas2475Gal: p8(CSM.invertRate(levels.gridGal, levels.annualRates, 1 / 2475)) };
}

/** One county: its centroid-site portfolio (primary) and, for a pilot county, the two rules at the v1 pilot site. */
function computeCounty(fips, exposure, hazus, pilotSiteKey, v1Counts) {
  const county = exposure.counties[fips];
  const site = { lat: county.centroid.lat, lng: county.centroid.lng, vs30: 600 };
  const cache = {};
  const design = V1.designAccelerations(site);
  const levels = CSM.hazardLevels(site);
  const primary = Loss.portfolioLoss(exposure, fips, levels, hazus, { site: { sdsG: design.sdsG, sd1G: design.sd1G }, res1NonWood: RES1_RULE, responseCache: cache });
  const out = {
    county: fips, label: county.label, site: { kind: 'structure centroid', lat: p8(site.lat), lng: p8(site.lng) }, structures: county.total.count,
    designAccelerations: design, hazard: hazardAnchors(levels),
    facts: countyFacts(exposure, fips, v1Counts),
    primary: Object.assign(summary(primary), { res1Rule: RES1_RULE, byOccupancy: occupancyRows(primary) })
  };
  if (pilotSiteKey) {
    const pilot = CSM.SITES[pilotSiteKey];
    const pilotLevels = CSM.hazardLevels(pilot);
    const pilotDesign = V1.designAccelerations(pilot);
    const siteOption = { site: { sdsG: pilotDesign.sdsG, sd1G: pilotDesign.sd1G }, responseCache: cache };
    const v1rule = Loss.portfolioLoss(exposure, fips, pilotLevels, hazus, siteOption);
    const wood = Loss.portfolioLoss(exposure, fips, pilotLevels, hazus, Object.assign({}, siteOption, { res1NonWood: RES1_RULE }));
    out.pilot = {
      siteKey: pilotSiteKey, hazard: hazardAnchors(pilotLevels), designAccelerations: pilotDesign,
      v1rule: Object.assign(summary(v1rule), { res1Rule: 'unmapped', byOccupancy: occupancyRows(v1rule), types: typeRows(v1rule) }),
      wood: Object.assign(summary(wood), { res1Rule: RES1_RULE, byOccupancy: occupancyRows(wood), types: typeRows(wood) })
    };
  }
  return out;
}

function evaluate(results) {
  const keys = Object.keys(results);
  const scored = keys.filter((k) => results[k].structures >= MIN_STRUCTURES);
  const rows = scored.map((k) => ({ county: k, r: results[k] }));
  const complete = keys.length >= 58;   // a partial report is never verdict-bearing
  const every = (fn) => rows.every(fn);
  const h = (name, hypothesis, detail, pass) => Object.assign({ hypothesis, evaluated: complete, pass: complete && rows.length > 0 && !!pass }, detail);
  const ratios = rows.map((x) => x.r.primary.ealRatio), hazards = rows.map((x) => x.r.hazard.sas475Gal);
  const pilotKeys = rows.filter((x) => x.r.pilot).map((x) => x.county);
  return {
    partial: !complete, scoredCounties: rows.length,
    P1_partition: h('P1', 'the cells partition every county: counts exactly, floor area and value within 1e-9, the packed statistic consistent with the count and floor area of every part, the shards equal to the whole-envelope count where the service returned it and to the frozen v1 count in the five v1 counties', {
      rows: keys.map((k) => ({ county: k, label: results[k].label, countExact: results[k].facts.partition.countExact, count: results[k].facts.count, cellCount: results[k].facts.cells.count,
        sqftRelDiff: results[k].facts.partition.sqftRelDiff, valueRelDiff: results[k].facts.partition.valueRelDiff, packedConsistent: results[k].facts.partition.packedConsistent,
        wholeEnvelopeCount: results[k].facts.partition.wholeEnvelopeCount, v1Count: results[k].facts.partition.v1Count })),
      maxSqftRelDiff: Math.max(...keys.map((k) => results[k].facts.partition.sqftRelDiff)), maxValueRelDiff: Math.max(...keys.map((k) => results[k].facts.partition.valueRelDiff))
    }, keys.every((k) => results[k].facts.partition.pass)),
    H18_coverage: h('H18', 'at least 85 % of the classified floor area of every scored county is mapped to Hazus specific building types', {
      minMappedSqftShare: rows.length ? Math.min(...rows.map((x) => x.r.primary.mappedSqftShare)) : null,
      rows: rows.map((x) => ({ county: x.county, label: x.r.label, mappedSqftShare: x.r.primary.mappedSqftShare, imputedValueShare: x.r.primary.imputedValueShare, unmappedValueShare: x.r.primary.unmappedValueShare }))
    }, every((x) => x.r.primary.mappedSqftShare >= 0.85)),
    H19_unsplit: h('H19', 'records outside the year cells are at most 1 % of the floor area of every scored county', {
      maxUnsplitFloorShare: rows.length ? Math.max(...rows.map((x) => x.r.facts.unsplitFloorShare)) : null,
      rows: rows.map((x) => ({ county: x.county, label: x.r.label, unsplitFloorShare: p6(x.r.facts.unsplitFloorShare) }))
    }, every((x) => x.r.facts.unsplitFloorShare <= 0.01)),
    H20_res1_robustness: h('H20', 'at the five v1 pilot sites the RES1 EAL ratio of the complete stock under the wood rule is within 25 % of the frozen v1 figure', {
      rows: pilotKeys.map((k) => { const r = results[k]; return { county: k, site: r.pilot.siteKey, v1Frozen: r.pilot.v1Res1RatioFrozen, v2Wood: r.pilot.wood.byOccupancy.RES1.ealRatio, ratio: p6(share(r.pilot.wood.byOccupancy.RES1.ealRatio, r.pilot.v1Res1RatioFrozen)) }; }),
      maxAbsShift: pilotKeys.length ? Math.max(...pilotKeys.map((k) => Math.abs(results[k].pilot.wood.byOccupancy.RES1.ealRatio / results[k].pilot.v1Res1RatioFrozen - 1))) : null
    }, pilotKeys.length === 5 && pilotKeys.every((k) => Math.abs(results[k].pilot.wood.byOccupancy.RES1.ealRatio / results[k].pilot.v1Res1RatioFrozen - 1) <= 0.25)),
    H21_plausibility: h('H21', 'county building-repair AAL ratio in [1e-4, 1e-2] per year at the centroid site (expert band, not a calibration)', {
      band: [1e-4, 1e-2], minRatio: rows.length ? Math.min(...ratios) : null, maxRatio: rows.length ? Math.max(...ratios) : null,
      rows: rows.map((x) => ({ county: x.county, label: x.r.label, ealRatio: x.r.primary.ealRatio, ealUsdPerYear: x.r.primary.ealUsdPerYear }))
    }, every((x) => x.r.primary.ealRatio >= 1e-4 && x.r.primary.ealRatio <= 1e-2)),
    H22_hazard_scaling: h('H22', 'across the scored counties the AAL ratio and the RP475 Sa(0.3 s) have a Spearman rank correlation of at least 0.5', {
      n: rows.length, spearman: rows.length > 2 ? p6(spearman(hazards, ratios)) : null
    }, rows.length > 2 && spearman(hazards, ratios) >= 0.5),
    H23_value_homogeneity: h('H23', 'within a class x material the value per square foot of the known-year cells deviates from the material mean by at most 15 % (floor-area weighted, every scored county)', {
      maxDeviation: rows.length ? Math.max(...rows.map((x) => x.r.facts.valueDeviation)) : null,
      rows: rows.map((x) => ({ county: x.county, label: x.r.label, valueDeviation: p6(x.r.facts.valueDeviation) }))
    }, every((x) => x.r.facts.valueDeviation != null && x.r.facts.valueDeviation <= 0.15))
  };
}

function buildReport(results, exposure) {
  const v1Report = JSON.parse(fs.readFileSync(V1_REPORT_PATH, 'utf8'));
  const nsReport = JSON.parse(fs.readFileSync(NS_REPORT_PATH, 'utf8'));
  const keys = Object.keys(results);
  const sum = (fn) => keys.reduce((s, k) => s + fn(results[k]), 0);
  // Diagnostics only — no verdict is attached to anything below.
  const statewide = {
    counties: keys.length, structures: sum((r) => r.structures), valueUsd: p8(sum((r) => r.facts.valueUsd)), ealUsdPerYear: sum((r) => r.primary.ealUsdPerYear),
    ealRatio: null, woodFloorShare: null, meanValueDeviation: null
  };
  statewide.ealRatio = p8(share(statewide.ealUsdPerYear, sum((r) => Object.values(r.primary.byOccupancy).reduce((s, o) => s + o.valueUsd, 0))));
  let woodSqft = 0, devArea = 0, devSqft = 0;
  for (const k of keys) {
    woodSqft += results[k].facts.woodFloorShare * results[k].facts.sqft;
    devArea += results[k].facts.valueDeviation * results[k].facts.sqft; devSqft += results[k].facts.sqft;
  }
  statewide.woodFloorShare = p6(share(woodSqft, sum((r) => r.facts.sqft)));
  statewide.meanValueDeviation = p6(share(devArea, devSqft));
  // the AAL the v1 report left out, at the pilot sites: complete stock under the wood rule against the frozen v1 figures
  const pilot = {};
  for (const k of keys) {
    const r = results[k];
    if (!r.pilot) continue;
    const frozen = v1Report.results[r.pilot.siteKey];
    pilot[k] = {
      site: r.pilot.siteKey,
      aalRatio: { v1Frozen: frozen.primary.ealRatio, v2DataV1Rule: r.pilot.v1rule.ealRatio, v2DataWoodRule: r.pilot.wood.ealRatio },
      aalUsdPerYear: { v1Frozen: frozen.primary.ealUsdPerYear, v2DataV1Rule: r.pilot.v1rule.ealUsdPerYear, v2DataWoodRule: r.pilot.wood.ealUsdPerYear },
      dataCompletion: p6(share(r.pilot.v1rule.ealUsdPerYear, frozen.primary.ealUsdPerYear)), res1Remap: p6(share(r.pilot.wood.ealUsdPerYear, r.pilot.v1rule.ealUsdPerYear)),
      shareOfCompleteAalMissedByV1: p6(1 - share(frozen.primary.ealUsdPerYear, r.pilot.wood.ealUsdPerYear)),
      mappedSqftShare: { v1Frozen: frozen.primary.mappedSqftShare, v2DataV1Rule: r.pilot.v1rule.mappedSqftShare, v2DataWoodRule: r.pilot.wood.mappedSqftShare }
    };
  }
  // INFORMATIONAL ONLY: a portfolio type-level aggregates several occupancy classes (each with its own repair-cost table)
  const consistency = { informational: true, note: 'portfolio type-level mixes occupancy classes; compare against the frozen single-typology figures only qualitatively', rows: {} };
  for (const k of keys) {
    const r = results[k];
    if (!r.pilot) continue;
    const frozen = nsReport.results[r.pilot.siteKey] && nsReport.results[r.pilot.siteKey].typologies;
    consistency.rows[k] = {};
    for (const ty of CSM.TYPOLOGIES) {
      const here = r.pilot.wood.types[ty.type + '-' + ty.level];
      consistency.rows[k][ty.id] = frozen && here && here.ealRatio != null && frozen[ty.id].ealRatio.building > 0 ? { exposureRun: here.ealRatio, frozenSingleTypology: frozen[ty.id].ealRatio.building, ratio: p6(here.ealRatio / frozen[ty.id].ealRatio.building) } : null;
    }
  }
  return {
    schema: 'quake-sim-loss-california-exposure-v2',
    generatedAt: new Date().toISOString().slice(0, 10),
    preregistration: 'tools/scorecard-loss-california-exposure-v2.js header (frozen 2026-12-13, before the first scoring run)',
    method: {
      exposure: exposure.provenance.nsi.method,
      mapping: 'RES1 is wood whatever the NSI wall material (Hazus general building stock rule; W1 up to two stories and 5,000 sq ft, W2 otherwise); every other material by the Hazus GBS scheme row (expected value) with Table 5-1 height variants',
      site: 'the centroid of the county\'s structures (mean of the x / y coordinate columns), Vs30 = 600; the whole county under the hazard of that one site',
      designLevel: v1Report.method.designLevel,
      loss: v1Report.method.loss,
      probabilities: v1Report.method.probabilities,
      units: v1Report.method.units
    },
    provenance: {
      exposure: { file: 'tools/data/exposure-california-nsi-v2.json', sha256: sha256File(EXPOSURE_PATH), dataset: exposure.provenance.nsi.title, dataLastEditDate: exposure.provenance.nsi.layer.dataLastEditDate, retrievedAt: exposure.provenance.nsi.retrievedAt, channel: exposure.provenance.nsi.channel },
      hazusInventoryManual: v1Report.provenance.hazusInventoryManual,
      hazusCsm: { dataFileSha256: sha256File(CSM_DATA_PATH) }, hazusFragility: { dataFileSha256: sha256File(HAZUS_PATH) },
      hazard: { model: 'public/geojson/psha-source-model-california.json', sha256: sha256File(MODEL_PATH), vs30: 600 },
      v1Report: { file: 'tools/data/loss-california-exposure-report.json', generatedAt: v1Report.generatedAt }, nsReport: { file: 'tools/data/loss-california-ns-report.json', generatedAt: nsReport.generatedAt }
    },
    limitations: [
      'the whole county is scored under the hazard of one site, the centroid of its structures; hazard varies across a county, most of all in the large ones',
      'NSI is a modelled inventory; med_yr_blt is a census-tract median, not the year of the structure',
      'the wood rule takes every RES1 record as a wood frame whatever the NSI wall material says (about one half of RES1 is coded masonry): a Hazus general-building-stock convention, not an observation of these buildings',
      'records outside the year cells take the mean ratio of their finest mapped level (reported as imputed); cells whose material is absent from the scheme row stay unmapped (reported)',
      'the IBC-era design level uses the uniform-hazard 2 %-in-50-year motion, not the risk-targeted MCE_R',
      'values are NSI depreciated replacement values in the price level of the 2022 base data; a cell value is allocated by floor area (H23 measures that assumption)'
    ],
    minStructures: MIN_STRUCTURES, res1Rule: RES1_RULE,
    results, statewide, pilotSites: pilot, consistencyWithNonstructuralReport: consistency,
    verdicts: evaluate(results)
  };
}

function main() {
  const argv = process.argv.slice(2);
  const only = argv.indexOf('--only');
  if (only >= 0 && argv.includes('--write')) throw new Error('--write needs the full run (no --only)');
  const exposure = JSON.parse(fs.readFileSync(EXPOSURE_PATH, 'utf8'));
  const hazus = hazusTables();
  const keys = only >= 0 ? [argv[only + 1]] : Object.keys(exposure.counties).sort();
  for (const k of keys) if (!exposure.counties[k]) throw new Error('unknown county ' + k);
  const v1Report = JSON.parse(fs.readFileSync(V1_REPORT_PATH, 'utf8'));
  // the frozen v1 counts of the five pilot counties: an independent shard sum on other grid lines
  const v1Counts = {};
  for (const site in V1.SITE_COUNTY) { const c = V1_EXPOSURE.counties[V1.SITE_COUNTY[site]]; if (c) v1Counts[V1.SITE_COUNTY[site]] = c.total.count; }
  const results = {};
  for (const k of keys) {
    const t0 = Date.now();
    const pilotSiteKey = Object.keys(V1.SITE_COUNTY).find((s) => V1.SITE_COUNTY[s] === k) || null;
    results[k] = computeCounty(k, exposure, hazus, pilotSiteKey, v1Counts);
    if (pilotSiteKey) results[k].pilot.v1Res1RatioFrozen = v1Report.results[pilotSiteKey].byOccupancy.RES1.ealRatio;
    console.error(k + ' ' + results[k].label + ' done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const report = buildReport(results, exposure);
  if (argv.includes('--write')) fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify(report, null, 1));
}

module.exports = { MIN_STRUCTURES, RES1_RULE, spearman, countyFacts, hazusTables, computeCounty, evaluate, buildReport };
if (require.main === module) main();
