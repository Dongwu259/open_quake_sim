// ================================================================
//  R8-2h EFEHR ESHM20 external-gate comparison (Italy) — tripwire locks.
//  The frozen report is MEASUREMENT ONLY (no calibration, pack unchanged).
//  Locks keep the preregistered comparison reproducible and make any
//  silent re-pull, unit reinterpretation or pack drift that would change
//  the recorded verdicts fail loudly.
//  Run with:  node --test tests/efehr-italy.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Physics = require('../public/physics.js');

const ROOT = path.join(__dirname, '..');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'efehr-italy-comparison-report.json'), 'utf8'));
const curves = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'efehr', 'eshm20-curves.json'), 'utf8'));

const SITES = ['ROME', 'MILAN', 'NAPLES', 'PALERMO', 'CATANIA', 'CAGLIARI'];
const MS2_TO_GAL = 980.665 / 9.80665; // 1 m/s^2 in gal

test('frozen report: schema, preregistration pointer, official provenance + unit', () => {
  assert.equal(report.schema, 'quake-sim-efehr-italy-comparison-v1');
  assert.match(report.preregistration, /scorecard-efehr-italy\.js/);
  assert.match(report.official.hazardModel.name, /ESHM20/);
  assert.equal(report.official.aggregate, 'arithmetic');
  assert.equal(report.official.vs30, 800);
  assert.equal(report.official.soiltype, 'rock_vs30_800ms-1');
  assert.equal(report.official.curveFingerprintSha256_12, '684f7f12c704');
  assert.match(report.note, /MEASUREMENT ONLY/);
  // raw curve freeze: 6 sites x 2 IMTs, unit + license verbatim
  assert.equal(curves.schema, 'quake-sim-efehr-eshm20-curves-v1');
  assert.equal(curves.curves.length, 12);
  assert.match(curves.hazardModel.name, /ESHM20/);
  assert.match(curves.imlUnit, /m\/s\^2/);
  assert.equal(curves.vs30, 800);
  assert.match(curves.license, /CC BY 4\.0/);
  for (const site of SITES) for (const imt of ['PGA', 'SA[1.00s]']) {
    const c = curves.curves.find((x) => x.site === site && x.imt === imt);
    assert.ok(c && c.points.length === 25, site + ' ' + imt);
  }
});

test('preregistered verdicts frozen: H1 pass, H2/H3 falsified as measured', () => {
  assert.equal(report.hypotheses.H1_order_band_all_sites_pga_rp475.verdict, true);
  assert.equal(report.hypotheses.H2_milan_minimum_both_sides_pga_rp475.verdict, false);
  assert.equal(report.hypotheses.H3_rp_scaling_consistency_pga.verdict, false);
  // NAPLES official RP2500 is NOT evaluable (curve floor above target) — excluded, disclosed
  assert.deepEqual(report.hypotheses.H3_rp_scaling_consistency_pga.evaluatedSites,
    ['ROME', 'MILAN', 'PALERMO', 'CATANIA', 'CAGLIARI']);
  assert.equal(report.sites.NAPLES.official.pga.rp2500, null);
  assert.equal(report.sites.NAPLES.ratio.pga.rp2500, null);
  assert.ok(report.findings.length >= 5);
});

test('headline PGA RP475 ratios byte-frozen', () => {
  const want = { ROME: 1.75341, MILAN: 1.76521, NAPLES: 0.668364, PALERMO: 2.02319, CATANIA: 1.26608, CAGLIARI: 1.24269 };
  for (const [sid, v] of Object.entries(want)) {
    assert.ok(Math.abs(report.sites[sid].ratio.pga.rp475 - v) < 0.001, sid + ' rp475 ' + report.sites[sid].ratio.pga.rp475);
  }
  assert.ok(Math.abs(report.sites.NAPLES.ratio.sa10.rp475 - 0.304217) < 0.001, 'NAPLES sa10 ' + report.sites.NAPLES.ratio.sa10.rp475);
});

test('official RP475 values re-derive from the frozen curves (m/s^2 -> gal, shared inversion)', () => {
  for (const site of SITES) {
    const c = curves.curves.find((x) => x.site === site && x.imt === 'PGA');
    const gal = c.points.map((p) => p.iml * MS2_TO_GAL);
    const poe = c.points.map((p) => p.poe);
    const rp475 = Physics._pshaInvertCurve(gal.slice(), poe.slice(), 1 - Math.pow(0.9, 1 / 50));
    const got = report.sites[site].official.pga.rp475;
    assert.ok(got > 0, site + ' official rp475 present');
    assert.equal(+rp475.toPrecision(6), got, site + ' ' + rp475 + ' vs ' + got); // report stores toPrecision(6)
  }
});

test('sanity sweep: all evaluable entries positive, sanityS1 locked true', () => {
  assert.equal(report.sanityS1_rp475_le_rp2500_both_sides, true);
  for (const sid of SITES) {
    const v = report.sites[sid];
    for (const imt of ['pga', 'sa10']) {
      assert.ok(v.ours[imt].rp475 > 0, sid + ' ' + imt + ' ours rp475');
      if (v.official[imt].rp2500 !== null) assert.ok(v.official[imt].rp2500 > 0, sid + ' ' + imt + ' official rp2500');
    }
  }
});

test('determinism: re-running the scorecard reproduces the frozen our-side values', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'tools', 'scorecard-efehr-italy.js')],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const rerun = JSON.parse(out);
  for (const sid of SITES) {
    assert.ok(Math.abs(rerun.sites[sid].ours.pga.rp475 - report.sites[sid].ours.pga.rp475) < 1e-9, sid);
    if (rerun.sites[sid].ratio.pga.rp2500 !== null) {
      assert.ok(Math.abs(rerun.sites[sid].ratio.pga.rp2500 - report.sites[sid].ratio.pga.rp2500) < 1e-9, sid + ' rp2500');
    }
  }
});
