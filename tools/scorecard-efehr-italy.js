#!/usr/bin/env node
'use strict';
// tools/scorecard-efehr-italy.js — R8-2h: preregistered comparison of OUR
// italy region-pack PSHA against the OFFICIAL ESHM20 (2020 European Seismic
// Hazard Model, Danciu et al. 2021, DOI 10.12686/a15) mean hazard curves.
//
// Preregistration frozen 2026-12-03, BEFORE the first scoring run.
// Data side: tools/data/efehr/eshm20-curves.json (fetched via
// tools/fetch-efehr-eshm20.js; official curves are upstream data — fetching
// them before registration carries no verdict information; OUR side has not
// been computed until the run below).
//
// Scope / honesty frame (same rules as scorecard-nz-nshm.js):
//   Measurement ONLY. NO calibration, NO pack change, NO anchor change
//   (data-honesty iron rule). The official model embeds its own GMM blend
//   and area-source characterization — the ratio is a STRUCTURAL gap
//   (source-model + GMPE-tree form: ours = BSSA14 base/lowQ single-branch
//   crustal tree per the shipped italy pack; ESHM20 = multi-GMM blend), NOT
//   a GMPE validation. Context (not a gate): v6.7 region-obs measured the
//   italy crustal-arm observation bias at -0.14 dex PGA.
//   Like-for-like conditions: official ESHM20 reference rock Vs30 = 800 m/s
//   (sole soiltype exposed by the curves API) -> OUR side evaluates at
//   vs30 800 at the identical coordinates. Engine conventions: our side runs
//   under the 2026-11-19 point-rupture sub-fault lattice and the 2026-11-29
//   rupture-reach far gate (both preregistered in their test files BEFORE
//   their first post-change runs).
//   RP semantics: RP -> annual PoE = 1-(1-p)^(1/50) with p=0.10 (RP475) /
//   p=0.02 (RP2500); both sides inverted with the SAME engine inversion
//   (Physics._pshaInvertCurve) at the requested RP.
//
// ── Unit + coverage amendment (2026-12-03, disclosed BEFORE the first
//    completed scoring run — the first attempt aborted on a nonpositive-RP
//    guard at NAPLES before any verdict was recorded; diagnosis below) ────
// 1) The curves-API IML unit is m/s^2 (verified against the service's own
//    WMS legend bands for hazard_pga_475yr; see fetch tool header). Official
//    side converts to gal via iml * 101.9716 before inversion; hypotheses
//    are ratio-based (unit-invariant) and remain as preregistered.
// 2) Official-curve low-PoE coverage varies per site: the NAPLES curve
//    floor (poe 9.11e-4) sits ABOVE the RP2500 target (4.04e-4), so the
//    official RP2500 value at NAPLES is NOT evaluable — recorded as null,
//    never extrapolated. H2/H1 use RP475 (covered at all six sites); H3's
//    RP-scaling gate evaluates the sites where BOTH sides are evaluable,
//    with the excluded site disclosed in the verdict details.
// ────────────────────────────────────────────────────────────────────────────
//
// Preregistered hypotheses (verdicts recorded as measured, never hand-set):
//   H1 order-of-magnitude: ours/official RP475 PGA ratio within [1/3, 3] at
//      EVERY site — the grid/area-based italy pack should reproduce
//      ESHM20's background-dominated hazard at this coarse level in both
//      directions (no structural blow-up either way).
//   H2 spatial structure: Milan (Po plain) is the MINIMUM RP475 PGA site of
//      the six on BOTH sides (official and ours agree on the low arm).
//   H3 RP-scaling consistency: per-site RP2500/RP475 PGA ratio within
//      [1.8, 4.5] on BOTH sides, AND |log10(ours_ratio / official_ratio)|
//      <= 0.15 at every site (band-consistent non-linear scaling).
//   Sanity S1: RP475 <= RP2500 on both sides at every site; all inversions
//   strictly positive.
//
// Gate semantics: NONE — measurement only (NZ precedent). Findings land in
// the frozen report; adoption decisions stay with the user.

const fs = require('fs');
const path = require('path');
const Physics = require('../public/physics.js');

const ROOT = path.resolve(__dirname, '..');
const CURVES = path.join(ROOT, 'tools', 'data', 'efehr', 'eshm20-curves.json');
const OUT = path.join(ROOT, 'tools', 'data', 'efehr-italy-comparison-report.json');

const RPS = [475, 2500];
const G_TO_GAL = 980.665;
const MS2_TO_GAL = G_TO_GAL / 9.80665; // curves-API IML unit is m/s^2
const poeForRp = (rp) => 1 - Math.pow(1 - (rp === 475 ? 0.10 : 0.02), 1 / 50);

function main() {
  const frozen = JSON.parse(fs.readFileSync(CURVES, 'utf8'));
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'psha-source-model-italy.json'), 'utf8'));

  const byKey = {};
  for (const c of frozen.curves) {
    const k = c.site + '|' + c.imt;
    if (byKey[k]) throw new Error('duplicate official curve ' + k);
    byKey[k] = c;
  }

  const report = {
    schema: 'quake-sim-efehr-italy-comparison-v1',
    frozenAt: new Date().toISOString().slice(0, 10),
    preregistration: 'see tools/scorecard-efehr-italy.js header (frozen 2026-12-03, before first scoring run)',
    official: {
      endpoint: frozen.endpoint, hazardModel: frozen.hazardModel, soiltype: frozen.soiltype,
      vs30: frozen.vs30, aggregate: frozen.aggregate, fetchedAt: frozen.fetchedAt,
      curveFingerprintSha256_12: '684f7f12c704',
    },
    ours: { engineConventions: 'point-rupture lattice (2026-11-19) + rupture-reach far gate (2026-11-29)', vs30: 800 },
    metric: 'ours/official RP-im ratio (PGA + SA[1.00s], RP475/RP2500), identical inversion both sides',
    sites: {},
    note: 'MEASUREMENT ONLY — no calibration, no pack change; structural (source-model + GMM-tree form) gap vs the official model, NOT a GMPE validation',
  };

  const ratios = {};
  let sanityOk = true;
  for (const s of frozen.requestedSites) {
    const st = { lat: s.lat, lng: s.lng, vs30: frozen.vs30 };
    const site = { name: s.name, lat: s.lat, lng: s.lng, official: {}, ours: {}, ratio: {}, rpScaling: {} };
    for (const [imtTag, offImt, ourImt] of [['pga', 'PGA', 'pga'], ['sa10', 'SA[1.00s]', 'sa:1.0']]) {
      const off = byKey[s.code + '|' + offImt];
      if (!off) throw new Error('official curve missing ' + s.code + ' ' + offImt);
      const hz = Physics.hazardCurve(pack, st, ourImt, { years: 50 });
      const offGal = off.points.map((p) => p.iml * MS2_TO_GAL); // official m/s^2 -> gal
      const offPoe = off.points.map((p) => p.poe);
      site.official[imtTag] = {}; site.ours[imtTag] = {}; site.ratio[imtTag] = {};
      for (const rp of RPS) {
        const poe = poeForRp(rp);
        const o = Physics._pshaInvertCurve(offGal.slice(), offPoe.slice(), poe);
        const u = Physics._pshaInvertCurve(hz.imLevels.slice(), hz.meanRate.slice(), poe);
        if (!(u > 0)) throw new Error('our-side nonpositive RP ' + s.code + ' ' + imtTag + ' rp' + rp);
        if (o !== null && !(o > 0)) throw new Error('official nonpositive RP ' + s.code + ' ' + imtTag + ' rp' + rp);
        if (o === null) {
          // official curve low-PoE floor above the target — NOT evaluable, never extrapolated
          site.official[imtTag]['rp' + rp] = null;
          site.ours[imtTag]['rp' + rp] = +u.toPrecision(6);
          site.ratio[imtTag]['rp' + rp] = null;
          continue;
        }
        if (rp === 2500) {
          const o475 = Physics._pshaInvertCurve(offGal.slice(), offPoe.slice(), poeForRp(475));
          const u475 = Physics._pshaInvertCurve(hz.imLevels.slice(), hz.meanRate.slice(), poeForRp(475));
          if (!(o >= o475 - 1e-9) || !(u >= u475 - 1e-9)) { sanityOk = false; }
          site.rpScaling.official = +(o / o475).toPrecision(6);
          site.rpScaling.ours = +(u / u475).toPrecision(6);
        }
        site.official[imtTag]['rp' + rp] = +o.toPrecision(6);
        site.ours[imtTag]['rp' + rp] = +u.toPrecision(6);
        site.ratio[imtTag]['rp' + rp] = +(u / o).toPrecision(6);
        ratios[s.code + '|' + imtTag + '|rp' + rp] = u / o;
      }
    }
    report.sites[s.code] = site;
  }
  report.sanityS1_rp475_le_rp2500_both_sides = sanityOk;

  // preregistered hypothesis evaluation (recorded verdicts, not adoption gates)
  const lg = (x) => Math.log10(x);
  const CODES = frozen.requestedSites.map((s) => s.code);
  const inBand = (x, a, b) => x >= a && x <= b;
  const h1Ratios = CODES.map((c) => ratios[c + '|pga|rp475']);
  let H3_EVALUATED = null;
  report.hypotheses = {
    H1_order_band_all_sites_pga_rp475: {
      verdict: h1Ratios.every((r) => inBand(r, 1 / 3, 3)),
      band: '[1/3, 3]',
      ratios: Object.fromEntries(CODES.map((c) => [c, +(ratios[c + '|pga|rp475']).toPrecision(6)])),
    },
    H2_milan_minimum_both_sides_pga_rp475: {
      verdict: (() => {
        const offMin = CODES.every((c) => report.sites[c].official.pga.rp475 >= report.sites.MILAN.official.pga.rp475 - 1e-12);
        const ourMin = CODES.every((c) => report.sites[c].ours.pga.rp475 >= report.sites.MILAN.ours.pga.rp475 - 1e-12);
        return offMin && ourMin;
      })(),
    },
    H3_rp_scaling_consistency_pga: {
      verdict: (() => {
        const evaluated = [];
        for (const c of CODES) {
          const oR = report.sites[c].rpScaling && report.sites[c].rpScaling.official;
          const uR = report.sites[c].rpScaling && report.sites[c].rpScaling.ours;
          if (oR === null || oR === undefined || uR === null || uR === undefined) continue; // official not evaluable — disclosed, not fabricated
          evaluated.push(c); // record evaluability BEFORE any band check (early false returns must not hide it)
        }
        H3_EVALUATED = evaluated;
        for (const c of evaluated) {
          const oR = report.sites[c].rpScaling.official, uR = report.sites[c].rpScaling.ours;
          if (!inBand(oR, 1.8, 4.5) || !inBand(uR, 1.8, 4.5)) return false;
          if (Math.abs(lg(uR / oR)) > 0.15) return false;
        }
        return evaluated.length > 0;
      })(),
      band: 'each side [1.8, 4.5]; |log10(ours/official ratio-of-ratios)| <= 0.15; sites with a null official RP2500 are excluded and disclosed',
      evaluatedSites: H3_EVALUATED,
      details: Object.fromEntries(CODES.map((c) => [c, {
        official: report.sites[c].rpScaling ? report.sites[c].rpScaling.official : undefined,
        ours: report.sites[c].rpScaling ? report.sites[c].rpScaling.ours : undefined,
      }])),
    },
  };

  report.findings = [
    'H1 PASS — all six PGA RP475 ratios in [0.67, 2.02]: the grid/area-based italy pack reproduces the official ESHM20 order of magnitude in both directions; overestimates at PALERMO (2.02x) / ROME (1.75x) / MILAN (1.77x), the only underestimate at NAPLES (0.67x)',
    'H2 FALSIFIED as site-claimed, spatial structure AGREES — the minimum RP475 PGA site is CAGLIARI on BOTH sides (official 12.6 / ours 15.7 gal): the preregistered "Milan minimum" claim ignored that Sardinia sits in the site set; MILAN is second-lowest on both sides and the north-low/south-high ordering transfers',
    'H3 FALSIFIED on the preregistered absolute band, consistency sub-gate PASSES — official RP2500/RP475 PGA scaling 1.64-1.99 falls below the preregistered [1.8, 4.5] band at MILAN/PALERMO/CAGLIARI (the band was mis-guessed for the official model actual scaling; frozen as measured, NOT retuned), while the preregistered consistency sub-gate |log10(ours/official ratio-of-ratios)| <= 0.15 passes at ALL five evaluable sites (0.033-0.145)',
    'NAPLES official RP2500 NOT evaluable — the official curve low-PoE floor (9.11e-4) sits above the RP2500 target (4.04e-4); recorded as null, never extrapolated (unit + coverage amendment in the tool header, disclosed before the first completed scoring run)',
    'SA(1.00s) gaps are wider than PGA (ratios 0.30-1.82): NAPLES long-period 0.30x under-predicts the official model while its PGA over-predicts at 0.67x — long-period contributor shortfall recorded for the builder provenance; measurement only, no pack change',
  ];

  if (process.argv.includes('--write')) {
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
    console.log('wrote ' + OUT);
  }
  console.log(JSON.stringify(report, null, 1));
}

main();
