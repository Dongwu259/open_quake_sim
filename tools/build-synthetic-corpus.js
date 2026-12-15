'use strict';
// ==================================================================
//  tools/build-synthetic-corpus.js — the synthetic-motion corpus
//  generator (the research line's P1 deliverable 3: one command, one
//  frozen configuration, one versioned corpus).
//
//  What it produces: for every cell of a magnitude × distance × Vs30
//  grid, N realizations of a stochastic ground-motion time series
//  whose peak acceleration is drawn lognormally around the engine's
//  own GMPE median (Physics.calcPGA, zhao2006 for the Japan path v1)
//  with the engine's own ln-sigma, and whose waveform is the seeded
//  Brune carrier of Physics.synthesizeWaveform scaled to that peak.
//  Every artifact carries the full configuration snapshot, the seed
//  and the physics build hash, so the identical corpus can be
//  regenerated bit-for-bit from one command.
//
//  Honest scope (the task protocol, docs/synthetic-source-dossier.md):
//  these are GMPE-anchored stochastic synthetics — spectral shape from
//  the Brune carrier, amplitude from the transcription-verified GMPE
//  with its site term — NOT wave-propagation-faithful seismograms.
//  They are for structural-response and measurement research where the
//  intensity and spectral content at the structure matter; they cannot
//  substitute real records for station-level waveform validation.
//
//  Usage:
//    node tools/build-synthetic-corpus.js --out <dir>                 # full default grid
//    node tools/build-synthetic-corpus.js --out <dir> --config c.json
//    node tools/build-synthetic-corpus.js --out <dir> --smoke         # 1 cell x 2 realizations
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const Physics = require(path.join(ROOT, 'public', 'physics.js'));

const DEFAULT_CONFIG = {
  schema: 'quake-sim-corpus-config-v1',
  mags: [5.0, 5.5, 6.0, 6.5, 7.0],
  distsKm: [10, 20, 50, 100, 200],
  vs30s: [200, 400, 760],
  realizations: 8,
  depthKm: 10,
  stressDropMPa: 10,
  sampleRate: 100,
  durationCapS: 40,
  seedBase: 20261215,
  gmpModel: 'zhao2006',
  epicenterSrc: 'crustal',
  rake: 0,
  dipDeg: 90,
};

const argv = process.argv.slice(2);
const argOf = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const OUT = argOf('--out', null);
if (!OUT) throw new Error('--out <dir> required');
const SMOKE = argv.includes('--smoke');

const config = SMOKE
  ? Object.assign({}, DEFAULT_CONFIG, {
      mags: [6.0], distsKm: [50], vs30s: [400], realizations: 2,
      sampleRate: 50, durationCapS: 20, seedBase: 424242,
    })
  : (() => {
      const cf = argOf('--config', null);
      const cfg = cf ? JSON.parse(fs.readFileSync(cf, 'utf8')) : DEFAULT_CONFIG;
      if (cfg.schema !== 'quake-sim-corpus-config-v1') throw new Error('config schema must be quake-sim-corpus-config-v1');
      return Object.assign({}, DEFAULT_CONFIG, cfg);
    })();

function physicsSha1_6() {
  return crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'public', 'physics.js'))).digest('hex').slice(0, 6);
}

// one realization: seeded lognormal draw around the GMPE median, carrier scaled to it
function buildSample(mag, distKm, vs30, k, cfg) {
  const seed = (cfg.seedBase + ((mag * 10) | 0) * 1000003 + ((distKm * 10) | 0) * 2003 + ((vs30 / 10) | 0) * 31 + k) >>> 0;
  const rng = Physics.seededRng(seed);
  const eps = Physics.gaussRng(rng);
  const medianGal = Physics.calcPGA(mag, distKm, cfg.gmpModel, cfg.depthKm, mag, mag, cfg.epicenterSrc,
    null, null, null, null, vs30, cfg.rake, cfg.dipDeg);
  const sigmaLn = Physics.getGmpSigma(cfg.gmpModel);
  const targetGal = medianGal * Math.exp(sigmaLn * eps);
  const dur = Math.min(Physics.physicalDuration(mag, distKm, cfg.stressDropMPa), cfg.durationCapS);
  const carrier = Physics.synthesizeWaveform(mag, distKm, cfg.stressDropMPa, 1.0, dur, cfg.sampleRate, seed);
  let peak = 0;
  for (const s of carrier) { const a = Math.abs(s.a); if (a > peak) peak = a; }
  const scale = targetGal / peak;
  const series = carrier.map((s) => +(s.a * scale).toFixed(6));
  return { seed, eps: +eps.toFixed(6), medianGal: +medianGal.toFixed(4), sigmaLn: +sigmaLn.toFixed(6),
    pgaTargetGal: +targetGal.toFixed(4), pgaCarrierGal: +(peak).toFixed(4), dt: 1 / cfg.sampleRate, series };
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const physicsV = physicsSha1_6();
  const configSha = crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16);
  const cells = [];
  let total = 0;
  for (const mag of config.mags) {
    for (const distKm of config.distsKm) {
      for (const vs30 of config.vs30s) {
        const samples = [];
        for (let k = 0; k < config.realizations; k++) samples.push(buildSample(mag, distKm, vs30, k, config));
        const cell = {
          schema: 'quake-sim-corpus-cell-v1',
          cell: { mag, distKm, vs30 },
          gmp: { model: config.gmpModel, medianGal: samples[0].medianGal, sigmaLn: samples[0].sigmaLn },
          samples,
        };
        const name = `cell-m${mag.toFixed(1)}-r${((distKm * 10) | 0)}-vs${((vs30 / 10) | 0)}.json`;
        fs.writeFileSync(path.join(OUT, name), JSON.stringify(cell));
        cells.push({ name, mag, distKm, vs30, realizations: config.realizations, sha256: crypto.createHash('sha256').update(JSON.stringify(cell)).digest('hex') });
        total += samples.length;
      }
    }
  }
  const manifest = {
    schema: 'quake-sim-corpus-v1',
    synthetic: true,
    engine: { appVersion: 'v7.2.1', physics: physicsV, gmpModel: config.gmpModel },
    config: config,
    configSha256_16: configSha,
    cells: cells,
    totalSamples: total,
    repro: `node tools/build-synthetic-corpus.js --out <dir> --config <this config>`,
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`corpus: ${cells.length} cells, ${total} samples -> ${OUT} (physics ${physicsV}, config ${configSha})`);
}
main();
