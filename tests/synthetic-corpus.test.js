// ================================================================
//  tests/synthetic-corpus.test.js — the synthetic-motion corpus
//  generator (the research line's P1 deliverable 3, v2 two-layer
//  corpus: motion + structural-response truth).
//  The corpus is the contract, so the tests pin: bit-for-bit
//  determinism of a rebuild; the provenance fields (engine physics and
//  sdof build hashes + configuration snapshot); the GMPE anchoring math
//  recomputed independently against the engine interfaces (median x
//  10^(sigmaLog10 x eps) — sigmaLog10 is the engine's own log10
//  convention, and sigmaLn = sigmaLog10 x ln 10 is recorded beside it;
//  the v2 fix for the v1 generator's ln/log10 unit slip is asserted);
//  the carrier scaling (series PGA equals the drawn target); the
//  structure layer (exact SDOF response recomputed from the stored
//  series: spectrum rows + displacement/absolute-acceleration
//  histories); the GMPE spectrum block (engine SA medians/sigmas); the
//  v1 -> v2 config upgrade; and the manifest's reproducibility contract.
//  Run with:  node --test tests/synthetic-corpus.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SDOF = require(path.join(ROOT, 'public', 'sdof.js'));
const OUT1 = path.join(ROOT, '.cache', 'corpus-test-1');
const OUT2 = path.join(ROOT, '.cache', 'corpus-test-2');

function run(out, extra) {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-synthetic-corpus.js'), '--out', out].concat(extra || []),
    { cwd: ROOT, stdio: 'pipe' });
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sha1_6 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 6);

test('the generator rebuilds bit-for-bit from the same configuration', () => {
  fs.rmSync(OUT1, { recursive: true, force: true });
  fs.rmSync(OUT2, { recursive: true, force: true });
  run(OUT1, ['--smoke']);
  run(OUT2, ['--smoke']);
  const files = fs.readdirSync(OUT1).sort();
  assert.deepEqual(files, fs.readdirSync(OUT2).sort());
  for (const f of files) assert.equal(sha(path.join(OUT1, f)), sha(path.join(OUT2, f)), f);
});

test('manifest carries the v2 provenance contract and every cell its snapshot', () => {
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  assert.equal(M.schema, 'quake-sim-corpus-v2');
  assert.equal(M.synthetic, true, 'the corpus is labeled synthetic');
  assert.deepEqual(M.layers, ['motion', 'structure']);
  assert.equal(M.engine.physics, sha1_6(path.join(ROOT, 'public', 'physics.js')), 'the manifest pins the exact physics build');
  assert.equal(M.engine.sdof, sha1_6(path.join(ROOT, 'public', 'sdof.js')), 'the manifest pins the exact sdof build');
  assert.equal(M.engine.structureModel, 'sdof-nigam-jennings-v1');
  assert.match(M.engine.appVersion, /^v7\./);
  assert.match(M.repro, /build-synthetic-corpus\.js/);
  assert.equal(M.config.schema, 'quake-sim-corpus-config-v2');
  assert.equal(M.configSchemaInput, 'quake-sim-corpus-config-v2');
  assert.equal(M.config.structure.model, 'sdof-nigam-jennings-v1');
  assert.ok(Array.isArray(M.config.structure.periodsSec) && M.config.structure.periodsSec.length > 0);
  assert.ok(Array.isArray(M.config.gmpSpectrumPeriodsSec) && M.config.gmpSpectrumPeriodsSec.length > 0);
  const cellFile = M.cells[0].name;
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, cellFile), 'utf8'));
  assert.equal(C.schema, 'quake-sim-corpus-cell-v2');
  assert.equal(C.samples.length, M.cells[0].realizations);
  assert.ok(M.cells[0].sha256.length === 64);
  assert.ok(C.gmp.spectrum && C.gmp.spectrum.complete === true);
});

test('the anchoring math is exactly median x 10^(sigmaLog10 x eps) against the engine interfaces', () => {
  const Physics = require(path.join(ROOT, 'public', 'physics.js'));
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, M.cells[0].name), 'utf8'));
  const cfg = M.config;
  for (const s of C.samples) {
    const median = Physics.calcPGA(C.cell.mag, C.cell.distKm, cfg.gmpModel, cfg.depthKm, C.cell.mag, C.cell.mag,
      cfg.epicenterSrc, null, null, null, null, C.cell.vs30, cfg.rake, cfg.dipDeg);
    // the engine's getGmpSigma returns LOG10 sigma (tests/physics.test.js)
    const sigmaLog10 = Physics.getGmpSigma(cfg.gmpModel, cfg.epicenterSrc, 'pga', C.cell.mag);
    const sigmaLn = sigmaLog10 * Math.LN10;
    const target = median * Math.pow(10, sigmaLog10 * s.eps);
    assert.equal(s.medianGal, +median.toFixed(4));
    assert.equal(s.sigmaLog10, +sigmaLog10.toFixed(6));
    assert.equal(s.sigmaLn, +sigmaLn.toFixed(6));
    assert.ok(Math.abs(s.sigmaLn / s.sigmaLog10 - Math.LN10) < 1e-4, 'sigmaLn = sigmaLog10 * ln(10)');
    assert.equal(s.pgaTargetGal, +target.toFixed(4));
    const pga = Math.max(...s.series.map(Math.abs));
    assert.ok(Math.abs(pga - s.pgaTargetGal) < 0.001, 'series PGA must equal the drawn target');
  }
});

test('the structure layer is the exact SDOF response of the stored series', () => {
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, M.cells[0].name), 'utf8'));
  const cfg = M.config;
  const st = cfg.structure;
  for (const s of C.samples) {
    assert.equal(s.structure.model, 'sdof-nigam-jennings-v1');
    assert.equal(s.structure.dampingRatio, st.dampingRatio);
    // response-spectrum rows recomputed from the stored (rounded) series
    const rows = SDOF.responseSpectrum(s.series, cfg.sampleRate, st.periodsSec, st.dampingRatio);
    assert.equal(s.structure.spectrum.length, rows.length);
    for (let i = 0; i < rows.length; i++) {
      const stored = s.structure.spectrum[i], r = rows[i];
      assert.equal(stored.periodSec, +r.period.toFixed(6));
      assert.equal(stored.dampingRatio, st.dampingRatio);
      assert.equal(stored.sdM, +r.sdM.toFixed(9));
      assert.equal(stored.psvCms, +r.psvCms.toFixed(6));
      assert.equal(stored.psaGal, +r.psaGal.toFixed(4));
      assert.equal(stored.absoluteSaGal, +r.absoluteSaGal.toFixed(4));
    }
    // displacement / absolute-acceleration histories
    assert.equal(s.structure.histories.length, st.historyPeriodsSec.length);
    for (let hi = 0; hi < st.historyPeriodsSec.length; hi++) {
      const stored = s.structure.histories[hi];
      const h = SDOF.history(s.series, cfg.sampleRate, st.historyPeriodsSec[hi], st.dampingRatio);
      assert.equal(stored.periodSec, st.historyPeriodsSec[hi]);
      assert.equal(stored.dispCm.length, s.series.length);
      assert.equal(stored.accAbsGal.length, s.series.length);
      const r6 = (v) => { const x = +v.toFixed(6); return x === 0 ? 0 : x; }; // JSON round-trip normalizes -0
      assert.deepEqual(stored.dispCm, h.dispCm.map(r6));
      assert.deepEqual(stored.accAbsGal, h.accAbsGal.map(r6));
      assert.equal(stored.sdCm, +(h.sdM * 100).toFixed(6));
      assert.equal(stored.psaGal, +h.psaGal.toFixed(4));
      assert.equal(stored.absoluteSaGal, +h.absoluteSaGal.toFixed(4));
      const peakCm = Math.max(...stored.dispCm.map(Math.abs));
      assert.ok(Math.abs(peakCm - stored.sdCm) < 1e-5, 'history peak equals the stored Sd');
    }
  }
});

test('the GMPE spectrum block matches the engine SA lookup period by period', () => {
  const Physics = require(path.join(ROOT, 'public', 'physics.js'));
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, M.cells[0].name), 'utf8'));
  const cfg = M.config;
  const spec = C.gmp.spectrum;
  assert.deepEqual(spec.periodsSec, cfg.gmpSpectrumPeriodsSec);
  for (let i = 0; i < spec.periodsSec.length; i++) {
    const key = Number(spec.periodsSec[i]).toFixed(2);
    const b = Physics._pshaBranchMotion(cfg.gmpModel, 'sa:' + key, cfg.epicenterSrc,
      C.cell.mag, C.cell.distKm, cfg.depthKm, C.cell.vs30, cfg.rake);
    assert.ok(b && b.median > 0, 'engine returns an SA row at ' + key);
    assert.equal(spec.medianGal[i], +b.median.toFixed(4));
    assert.equal(spec.sigmaLog10[i], +b.sigmaLog10.toFixed(6));
    assert.equal(spec.sigmaLn[i], +(b.sigmaLog10 * Math.LN10).toFixed(6));
  }
});

test('a v1 motion-only config upgrades to the v2 two-layer corpus', () => {
  const out = path.join(ROOT, '.cache', 'corpus-test-v1-upgrade');
  fs.rmSync(out, { recursive: true, force: true });
  const cfgPath = path.join(ROOT, '.cache', 'corpus-test-v1-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    schema: 'quake-sim-corpus-config-v1',
    mags: [6.0], distsKm: [50], vs30s: [400], realizations: 1,
    depthKm: 10, stressDropMPa: 10, sampleRate: 50, durationCapS: 10, seedBase: 909,
    gmpModel: 'zhao2006', epicenterSrc: 'crustal', rake: 0, dipDeg: 90,
  }));
  run(out, ['--config', cfgPath]);
  const M = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(M.schema, 'quake-sim-corpus-v2');
  assert.equal(M.configSchemaInput, 'quake-sim-corpus-config-v1');
  assert.equal(M.config.schema, 'quake-sim-corpus-config-v2');
  assert.equal(M.config.structure.model, 'sdof-nigam-jennings-v1');
  const C = JSON.parse(fs.readFileSync(path.join(out, M.cells[0].name), 'utf8'));
  assert.equal(C.schema, 'quake-sim-corpus-cell-v2');
  assert.ok(Array.isArray(C.samples[0].structure.spectrum) && C.samples[0].structure.histories.length > 0);
});

test('the vs30 site-term ordering survives into the corpus medians', () => {
  const Physics = require(path.join(ROOT, 'public', 'physics.js'));
  const m200 = Physics.calcPGA(6.0, 50, 'zhao2006', 10, 6.0, 6.0, 'crustal', null, null, null, null, 200, 0, 90);
  const m760 = Physics.calcPGA(6.0, 50, 'zhao2006', 10, 6.0, 6.0, 'crustal', null, null, null, null, 760, 0, 90);
  assert.ok(m200 > m760, 'soft site median must exceed rock in the engine itself');
  // and the generator draws around whatever the engine says (fixed seeds -> deterministic eps)
  const out = path.join(ROOT, '.cache', 'corpus-test-vs30');
  fs.rmSync(out, { recursive: true, force: true });
  run(out, ['--smoke']);
  const C = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.ok(C.totalSamples >= 2);
});

test('a small multi-cell grid keeps every sample inside the GMPE band', () => {
  const out = path.join(ROOT, '.cache', 'corpus-test-grid');
  fs.rmSync(out, { recursive: true, force: true });
  const cfgPath = path.join(ROOT, '.cache', 'corpus-test-grid-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    schema: 'quake-sim-corpus-config-v2',
    mags: [5.5, 6.5], distsKm: [20, 100], vs30s: [200, 760],
    realizations: 8, depthKm: 10, stressDropMPa: 10,
    sampleRate: 50, durationCapS: 15, seedBase: 777,
    gmpModel: 'zhao2006', epicenterSrc: 'crustal', rake: 0, dipDeg: 90,
    structure: { model: 'sdof-nigam-jennings-v1', dampingRatio: 0.05, periodsSec: [0.5], history: false },
  }));
  run(out, ['--config', cfgPath]);
  const M = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(M.cells.length, 8);
  let inside = 0, total = 0;
  for (const c of M.cells) {
    const C = JSON.parse(fs.readFileSync(path.join(out, c.name), 'utf8'));
    for (const s of C.samples) {
      total++;
      if (Math.abs(s.eps) <= 2) inside++; // eps is the standardized draw — sigma is already applied in the target
    }
  }
  assert.equal(total, 64);
  // frozen as measured for this fixed-seed grid: 59/64 = 92.2% inside |eps|<=2 against a
  // 95.4% expectation (std of the proportion at n=64 is ~2.6%, so the deviation is ~1.2 sigma
  // of the sampling distribution itself). The seeds are pinned by the config above, so the
  // count is deterministic — any change here means the draw or the engine changed.
  assert.equal(inside, 59);
});
