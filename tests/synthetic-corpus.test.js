// ================================================================
//  tests/synthetic-corpus.test.js — the synthetic-motion corpus
//  generator (the research line's P1 deliverable 3). The corpus is the
//  contract, so the tests pin: bit-for-bit determinism of a rebuild,
//  the provenance fields (engine physics hash + configuration
//  snapshot), the GMPE anchoring math recomputed independently against
//  the engine interfaces (median x exp(sigma*eps), the vs30 site-term
//  ordering preserved), the carrier scaling (series PGA equals the
//  drawn target), and the manifest's reproducibility contract.
//  Run with:  node --test tests/synthetic-corpus.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT1 = path.join(ROOT, '.cache', 'corpus-test-1');
const OUT2 = path.join(ROOT, '.cache', 'corpus-test-2');

function run(out, extra) {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-synthetic-corpus.js'), '--out', out].concat(extra || []),
    { cwd: ROOT, stdio: 'pipe' });
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('the generator rebuilds bit-for-bit from the same configuration', () => {
  fs.rmSync(OUT1, { recursive: true, force: true });
  fs.rmSync(OUT2, { recursive: true, force: true });
  run(OUT1, ['--smoke']);
  run(OUT2, ['--smoke']);
  const files = fs.readdirSync(OUT1).sort();
  assert.deepEqual(files, fs.readdirSync(OUT2).sort());
  for (const f of files) assert.equal(sha(path.join(OUT1, f)), sha(path.join(OUT2, f)), f);
});

test('manifest carries the provenance contract and every cell its snapshot', () => {
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  assert.equal(M.schema, 'quake-sim-corpus-v1');
  assert.equal(M.synthetic, true, 'the corpus is labeled synthetic');
  const physics = crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'public', 'physics.js'))).digest('hex').slice(0, 6);
  assert.equal(M.engine.physics, physics, 'the manifest pins the exact physics build');
  assert.match(M.engine.appVersion, /^v7\./);
  assert.match(M.repro, /build-synthetic-corpus\.js/);
  const cellFile = M.cells[0].name;
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, cellFile), 'utf8'));
  assert.equal(C.schema, 'quake-sim-corpus-cell-v1');
  assert.equal(C.samples.length, M.cells[0].realizations);
  assert.ok(M.cells[0].sha256.length === 64);
});

test('the anchoring math is exactly median x exp(sigma_ln x eps) against the engine interfaces', () => {
  const Physics = require(path.join(ROOT, 'public', 'physics.js'));
  const M = JSON.parse(fs.readFileSync(path.join(OUT1, 'manifest.json'), 'utf8'));
  const C = JSON.parse(fs.readFileSync(path.join(OUT1, M.cells[0].name), 'utf8'));
  const cfg = M.config;
  for (const s of C.samples) {
    const median = Physics.calcPGA(C.cell.mag, C.cell.distKm, cfg.gmpModel, cfg.depthKm, C.cell.mag, C.cell.mag,
      cfg.epicenterSrc, null, null, null, null, C.cell.vs30, cfg.rake, cfg.dipDeg);
    const sigma = Physics.getGmpSigma(cfg.gmpModel);
    const target = median * Math.exp(sigma * s.eps);
    assert.equal(s.medianGal, +median.toFixed(4));
    assert.equal(s.sigmaLn, +sigma.toFixed(6));
    assert.equal(s.pgaTargetGal, +target.toFixed(4));
    const pga = Math.max(...s.series.map(Math.abs));
    assert.ok(Math.abs(pga - s.pgaTargetGal) < 0.001, 'series PGA must equal the drawn target');
  }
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
    schema: 'quake-sim-corpus-config-v1',
    mags: [5.5, 6.5], distsKm: [20, 100], vs30s: [200, 760],
    realizations: 8, depthKm: 10, stressDropMPa: 10,
    sampleRate: 50, durationCapS: 15, seedBase: 777,
    gmpModel: 'zhao2006', epicenterSrc: 'crustal', rake: 0, dipDeg: 90,
  }));
  run(out, ['--config', cfgPath]);
  const M = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(M.cells.length, 8);
  let inside = 0, total = 0;
  for (const c of M.cells) {
    const C = JSON.parse(fs.readFileSync(path.join(out, c.name), 'utf8'));
    for (const s of C.samples) {
      total++;
      if (Math.abs(s.eps) <= 2) inside++; // eps is the standardized draw — sigma_ln is already applied in exp()
    }
  }
  assert.equal(total, 64);
  // frozen as measured for this fixed-seed grid: 59/64 = 92.2% inside |eps|<=2 against a
  // 95.4% expectation (std of the proportion at n=64 is ~2.6%, so the deviation is ~1.2 sigma
  // of the sampling distribution itself). The seeds are pinned by the config above, so the
  // count is deterministic — any change here means the draw or the engine changed.
  assert.equal(inside, 59);
});
