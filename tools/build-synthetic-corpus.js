'use strict';
// ==================================================================
//  tools/build-synthetic-corpus.js — the synthetic-motion corpus
//  generator (the research line's P1 deliverable 3: one command, one
//  frozen configuration, one versioned corpus).
//
//  What it produces: for every cell of a magnitude × distance × Vs30
//  grid, N realizations of a stochastic ground-motion time series
//  whose peak acceleration is drawn lognormally around the engine's
//  own GMPE median (Physics.calcPGA, zhao2006 for the Japan path)
//  with the engine's own sigma — log10 convention: pga = median ×
//  10^(sigmaLog10 × eps), recorded with sigmaLn = sigmaLog10 × ln 10
//  (v2 fixes the v1 generator, which fed the log10 sigma into an
//  exp() and so under-dispersed the log-space spread by ln 10) — and
//  whose waveform is the seeded Brune carrier of Physics.synthesizeWaveform
//  scaled to that peak. Every artifact carries the full configuration
//  snapshot, the seed and the physics + sdof build hashes, so the
//  identical corpus can be regenerated bit-for-bit from one command.
//
//  v2 two-layer corpus (research step 3): the motion layer is
//  unchanged; every sample carries a structural-response truth layer —
//  the exact SDOF oscillator response of the STORED (rounded) motion
//  series at the configured periods/damping (public/sdof.js, Nigam-
//  Jennings piecewise-linear integration): the response-spectrum rows
//  (Sd / PSV / PSA / absolute Sa) plus, for the configured history
//  periods, the relative-displacement (cm) and absolute-acceleration
//  (gal) time histories. Each cell's `gmp.spectrum` block records the
//  engine's own GMPE SA(T) median/sigma at the array of periods (the
//  same Physics._pshaBranchMotion lookup the PSHA hazardCurve/UHS
//  engine consumes), so the spectrum truth and the GMPE spectrum are
//  both in the artifact; docs/synthetic-source-dossier.md records the
//  measured link (PGA zero-period consistency) and the measured finite-
//  period spectral-shape gap (they are NOT equal).
//
//  Honest scope (the task protocol, docs/synthetic-source-dossier.md):
//  these are GMPE-anchored stochastic synthetics — spectral shape from
//  the Brune carrier, amplitude from the transcription-verified GMPE
//  with its site term — NOT wave-propagation-faithful seismograms.
//  They are for structural-response and measurement research where the
//  intensity and spectral content at the structure matter; they cannot
//  substitute real records for station-level waveform validation.
//
//  Config schema: quake-sim-corpus-config-v2 (a v1 motion-only config
//  is accepted and upgraded with default structure settings; the input
//  schema is recorded as `configSchemaInput` in the manifest).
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
const SDOF = require(path.join(ROOT, 'public', 'sdof.js'));

const DEFAULT_STRUCTURE = {
  model: 'sdof-nigam-jennings-v1',
  dampingRatio: 0.05,
  periodsSec: [0.2, 0.5, 1.0, 2.0],
  historyPeriodsSec: [1.0],
  history: true,
};

const DEFAULT_CONFIG = {
  schema: 'quake-sim-corpus-config-v2',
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
  gmpSpectrumPeriodsSec: [0.1, 0.2, 0.3, 0.5, 0.7, 1.0, 1.5, 2.0, 3.0, 5.0],
  structure: DEFAULT_STRUCTURE,
};

function normalizedConfig(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('config must be a JSON object');
  const inputSchema = raw.schema;
  let c;
  if (raw.schema === 'quake-sim-corpus-config-v1') {
    // v1 motion-only config upgrades to the v2 two-layer corpus with the
    // default structure settings; the input schema is recorded in the manifest.
    c = Object.assign({}, DEFAULT_CONFIG, raw, {
      schema: 'quake-sim-corpus-config-v2',
      gmpSpectrumPeriodsSec: DEFAULT_CONFIG.gmpSpectrumPeriodsSec.slice(),
      structure: Object.assign({}, DEFAULT_STRUCTURE),
    });
  } else if (raw.schema === 'quake-sim-corpus-config-v2') {
    c = Object.assign({}, DEFAULT_CONFIG, raw);
    c.structure = Object.assign({}, DEFAULT_STRUCTURE, raw.structure || {});
    if (!Array.isArray(c.structure.periodsSec) || !c.structure.periodsSec.length) {
      throw new Error('structure.periodsSec must be a non-empty array');
    }
    if (!Array.isArray(c.structure.historyPeriodsSec)) c.structure.historyPeriodsSec = [];
    if (c.structure.history && !c.structure.historyPeriodsSec.length) {
      c.structure.historyPeriodsSec = DEFAULT_STRUCTURE.historyPeriodsSec.slice();
    }
    if (!Array.isArray(c.gmpSpectrumPeriodsSec)) c.gmpSpectrumPeriodsSec = DEFAULT_CONFIG.gmpSpectrumPeriodsSec.slice();
  } else {
    throw new Error('config schema must be quake-sim-corpus-config-v1 or quake-sim-corpus-config-v2');
  }
  return { config: c, inputSchema: inputSchema };
}

const argv = process.argv.slice(2);
const argOf = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const OUT = argOf('--out', null);
if (!OUT) throw new Error('--out <dir> required');
const SMOKE = argv.includes('--smoke');

const configInput = SMOKE
  ? Object.assign({}, DEFAULT_CONFIG, {
      mags: [6.0], distsKm: [50], vs30s: [400], realizations: 2,
      sampleRate: 50, durationCapS: 20, seedBase: 424242,
    })
  : (() => {
      const cf = argOf('--config', null);
      return cf ? JSON.parse(fs.readFileSync(cf, 'utf8')) : DEFAULT_CONFIG;
    })();
const NORMALIZED = normalizedConfig(configInput);
const config = NORMALIZED.config;
const inputSchema = NORMALIZED.inputSchema;

function sha1_6(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, file))).digest('hex').slice(0, 6);
}

// the GMPE spectral acceleration block of one cell: the engine's own median
// and sigma at each configured period (Physics._pshaBranchMotion — the same
// lookup the PSHA hazardCurve/UHS engine consumes). sigma is recorded in
// both unit conventions: sigmaLog10 (the engine's hazard-curve convention)
// and sigmaLn = sigmaLog10 * ln(10). Periods the model does not implement
// are recorded as null and flagged `complete: false`.
function buildGmpSpectrum(mag, distKm, vs30) {
  const periods = config.gmpSpectrumPeriodsSec || [];
  const out = { periodsSec: periods.slice(), medianGal: [], sigmaLog10: [], sigmaLn: [], complete: true };
  for (const T of periods) {
    const key = Number(T).toFixed(2);
    const b = Physics._pshaBranchMotion(config.gmpModel, 'sa:' + key, config.epicenterSrc,
      mag, distKm, config.depthKm, vs30, config.rake);
    if (b && b.median > 0 && isFinite(b.sigmaLog10)) {
      out.medianGal.push(+b.median.toFixed(4));
      out.sigmaLog10.push(+b.sigmaLog10.toFixed(6));
      out.sigmaLn.push(+(b.sigmaLog10 * Math.LN10).toFixed(6));
    } else {
      out.medianGal.push(null);
      out.sigmaLog10.push(null);
      out.sigmaLn.push(null);
      out.complete = false;
    }
  }
  return out;
}

// the structural-response truth layer: exact SDOF response of the STORED
// (rounded) motion series, so a consumer recomputing from the artifact's own
// `series` reproduces this layer.
function buildStructureLayer(series) {
  const st = config.structure;
  const damping = st.dampingRatio;
  const spectrum = SDOF.responseSpectrum(series, config.sampleRate, st.periodsSec, damping).map((row) => ({
    periodSec: +row.period.toFixed(6),
    dampingRatio: damping,
    sdM: +row.sdM.toFixed(9),
    psvCms: +row.psvCms.toFixed(6),
    psaGal: +row.psaGal.toFixed(4),
    absoluteSaGal: +row.absoluteSaGal.toFixed(4),
  }));
  const histories = [];
  if (st.history) {
    for (const T of st.historyPeriodsSec) {
      const h = SDOF.history(series, config.sampleRate, T, damping);
      histories.push({
        periodSec: T,
        dampingRatio: damping,
        sdCm: +(h.sdM * 100).toFixed(6),
        psvCms: +h.psvCms.toFixed(6),
        psaGal: +h.psaGal.toFixed(4),
        absoluteSaGal: +h.absoluteSaGal.toFixed(4),
        dispCm: h.dispCm.map((v) => +v.toFixed(6)),
        accAbsGal: h.accAbsGal.map((v) => +v.toFixed(6)),
      });
    }
  }
  return { model: st.model, dampingRatio: damping, spectrum, histories };
}

// one realization: seeded lognormal draw around the GMPE median, carrier scaled to it
function buildSample(mag, distKm, vs30, k) {
  const seed = (config.seedBase + ((mag * 10) | 0) * 1000003 + ((distKm * 10) | 0) * 2003 + ((vs30 / 10) | 0) * 31 + k) >>> 0;
  const rng = Physics.seededRng(seed);
  const eps = Physics.gaussRng(rng);
  const medianGal = Physics.calcPGA(mag, distKm, config.gmpModel, config.depthKm, mag, mag, config.epicenterSrc,
    null, null, null, null, vs30, config.rake, config.dipDeg);
  // v2 unit fix: Physics.getGmpSigma returns the engine's LOG10 sigma
  // (tests/physics.test.js: Zhao ln 0.676 -> log10 0.294). The v1 generator
  // fed it into exp(sigma*eps) as if it were ln-sigma (log-space spread
  // under-dispersed by ln 10). The standard-normal draw is now applied in
  // the engine's own convention: pga = median * 10^(sigmaLog10 * eps)
  //        = median * exp(sigmaLn * eps),  sigmaLn = sigmaLog10 * ln(10).
  const sigmaLog10 = Physics.getGmpSigma(config.gmpModel, config.epicenterSrc, 'pga', mag);
  const sigmaLn = sigmaLog10 * Math.LN10;
  const targetGal = medianGal * Math.exp(sigmaLn * eps);
  const dur = Math.min(Physics.physicalDuration(mag, distKm, config.stressDropMPa), config.durationCapS);
  const carrier = Physics.synthesizeWaveform(mag, distKm, config.stressDropMPa, 1.0, dur, config.sampleRate, seed);
  let peak = 0;
  for (const s of carrier) { const a = Math.abs(s.a); if (a > peak) peak = a; }
  const scale = targetGal / peak;
  const series = carrier.map((s) => +(s.a * scale).toFixed(6));
  const structure = buildStructureLayer(series);
  return { seed, eps: +eps.toFixed(6), medianGal: +medianGal.toFixed(4),
    sigmaLog10: +sigmaLog10.toFixed(6), sigmaLn: +sigmaLn.toFixed(6),
    pgaTargetGal: +targetGal.toFixed(4), pgaCarrierGal: +(peak).toFixed(4), dt: 1 / config.sampleRate, series,
    structure };
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const physicsV = sha1_6(path.join('public', 'physics.js'));
  const sdofV = sha1_6(path.join('public', 'sdof.js'));
  const configSha = crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16);
  const appVersion = 'v' + require(path.join(ROOT, 'package.json')).version;
  const cells = [];
  let total = 0;
  for (const mag of config.mags) {
    for (const distKm of config.distsKm) {
      for (const vs30 of config.vs30s) {
        const samples = [];
        for (let k = 0; k < config.realizations; k++) samples.push(buildSample(mag, distKm, vs30, k));
        const cell = {
          schema: 'quake-sim-corpus-cell-v2',
          cell: { mag, distKm, vs30 },
          gmp: {
            model: config.gmpModel, medianGal: samples[0].medianGal,
            sigmaLog10: samples[0].sigmaLog10, sigmaLn: samples[0].sigmaLn,
            spectrum: buildGmpSpectrum(mag, distKm, vs30),
          },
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
    schema: 'quake-sim-corpus-v2',
    synthetic: true,
    layers: ['motion', 'structure'],
    engine: {
      appVersion,
      physics: physicsV,
      sdof: sdofV,
      gmpModel: config.gmpModel,
      structureModel: config.structure.model,
    },
    config: config,
    configSchemaInput: inputSchema,
    configSha256_16: configSha,
    cells: cells,
    totalSamples: total,
    repro: `node tools/build-synthetic-corpus.js --out <dir> --config <this config>`,
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`corpus: ${cells.length} cells, ${total} samples -> ${OUT} (physics ${physicsV}, sdof ${sdofV}, config ${configSha})`);
}
main();
