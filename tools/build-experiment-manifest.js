#!/usr/bin/env node
// v6.0 platform: machine-readable experiment manifest with immutable IDs.
// Every frozen report/experiment artifact under tools/data/ (and the
// benchmark inputs it depends on) gets a content-hash identity
// (sha256[:16] of the file bytes). Re-running with --write is idempotent
// while the artifacts are unchanged; tests/experiment-manifest.test.js
// gates freshness, so ANY experiment result change must re-freeze the
// manifest consciously.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tools/data');

// Human-facing classification of each frozen artifact (role in the
// verification architecture; the manifest itself stays mechanical).
const ROLES = {
  'a-ring-report.json': { kind: 'experiment', track: 'research P3 A-ring (imaging baselines)', gate: 'tests/a-ring-report.test.js' },
  'dynamic-rupture-report.json': { kind: 'experiment', track: 'R6', gate: 'tests/dynamic-rupture-report.test.js A10' },
  'strong-motion-report.json': { kind: 'scorecard', track: 'GMPE', gate: 'tests/scientific-tripwires.test.js' },
  'gmpe-fixtures-zhao2006.json': { kind: 'fixture', track: 'R0-3', gate: 'tests/gmpe-benchmarks.test.js' },
  'gmpe-fixtures-bssa14.json': { kind: 'fixture', track: 'v6.7 NGA-West2', gate: 'tests/gmpe-bssa14.test.js' },
  'gmpe-fixtures-cy14.json': { kind: 'fixture', track: 'v7.x NGA-West2 tree', gate: 'tests/gmpe-cy14.test.js' },
  'gmpe-fixtures-cb14.json': { kind: 'fixture', track: 'v7.x NGA-West2 tree', gate: 'tests/gmpe-cb14.test.js' },
  'gmpe-fixtures-ask14.json': { kind: 'fixture', track: 'v7.x NGA-West2 tree', gate: 'tests/gmpe-ask14.test.js' },
  'ucerf3-sections-california.json': { kind: 'fixture', track: 'UCERF3 batch A', gate: 'tests/ucerf3-sections.test.js' },
  'ucerf3-grid-mfd.json': { kind: 'fixture', track: 'UCERF3 batch A', gate: 'tests/ucerf3-sections.test.js' },
  'ucerf3-reconcile-report.json': { kind: 'experiment', track: 'UCERF3 batch B', gate: 'tests/psha-region.test.js' },
  'ucerf3-td-sections-california.json': { kind: 'fixture', track: 'UCERF3-TD batch A', gate: 'tests/ucerf3-td.test.js' },
  'region-obs-report.json': { kind: 'scorecard', track: 'v6.7 regional validation', gate: 'tests/region-obs.test.js' },
  'region-tsunami-scorecard-report.json': { kind: 'scorecard', track: 'v6.7 regional validation', gate: 'tests/region-tsunami-obs.test.js' },
  'region-tsunami-scorecard-predictions.json': { kind: 'scorecard', track: 'v6.7 regional validation', gate: null },
  'psha-source-model-report-california.json': { kind: 'source-model', track: 'v6.7 regional PSHA', gate: 'tests/psha-region.test.js' },
  'psha-source-model-report-italy.json': { kind: 'source-model', track: 'v6.7 regional PSHA', gate: 'tests/psha-region.test.js' },
  'psha-source-model-report-chile.json': { kind: 'source-model', track: 'v6.7 regional PSHA', gate: 'tests/psha-region.test.js' },
  'psha-source-model-report-taiwan.json': { kind: 'source-model', track: 'v6.7 regional PSHA', gate: 'tests/psha-region.test.js' },
  'psha-source-model-report-newzealand.json': { kind: 'source-model', track: 'v6.7 regional PSHA', gate: 'tests/psha-region.test.js' },
  'psha-source-model-report-ecuador.json': { kind: 'source-model', track: 'v6.7 regional PSHA (ecuador 2026-10-14)', gate: 'tests/psha-region.test.js' },
  'shake91-benchmark-case.json': { kind: 'fixture', track: 'v5.7 tail', gate: 'tests/shake91-benchmark.test.js' },
  'deepsoil-benchmark-case.json': { kind: 'fixture', track: 'R7', gate: 'tests/deepsoil-benchmark.test.js' },
  'travel-time-picks.json': { kind: 'observed-picks', track: 'R3-2', gate: 'tests/jivsm-columns.test.js' },
  'f0-jivsm-reeval.json': { kind: 'experiment', track: 'v5.7 tail', gate: null },
  'cs-pipeline-report.json': { kind: 'experiment', track: 'v6.2 CS pipeline', gate: 'tests/cs-pipeline.test.js' },
  'jshis-comparison-report.json': { kind: 'scorecard', track: 'R8 external gate', gate: 'tests/jshis-comparison.test.js' },
  'jshis-decompose-report.json': { kind: 'scorecard', track: 'R8 rectification (eqcode decomposition)', gate: 'tests/jshis-decompose.test.js' },
  'erc-scenario-rate-review.json': { kind: 'review', track: 'R8 rectification (ERC primary-source scenario-rate review)', gate: 'tests/jshis-decompose.test.js' },
  'jshis-capital-faults.json': { kind: 'fixture', track: 'R-A capital multigeo (J-SHIS fltinfo geometry freeze)', gate: 'tests/psha-capital-multigeo.test.js' },
  'psha-capital-multigeo-report.json': { kind: 'experiment', track: 'R-A capital multigeo (measured-not-adopted)', gate: 'tests/psha-capital-multigeo.test.js' },
  'exposure-california-nsi-v2.json': { kind: 'fixture', track: 'v7.2.1 C3 follow-up (5): complete NSI exposure of 58 counties', gate: 'tests/loss-exposure-v2.test.js' },
  'loss-california-exposure-v2-report.json': { kind: 'scorecard', track: 'v7.2.1 C3 follow-up (5): county portfolio loss under the wood rule', gate: 'tests/loss-exposure-v2.test.js' },
  'version-report.json': { kind: 'envelope', track: 'R7-5', gate: 'tuning-read audit' },
  'experiment-manifest.json': { kind: 'manifest', track: 'v6.0', gate: 'self' }
};

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
}

function build() {
  const entries = [];
  for (const name of fs.readdirSync(DATA).sort()) {
    if (!name.endsWith('.json') || name === 'experiment-manifest.json') continue;
    const file = path.join(DATA, name);
    const stat = fs.statSync(file);
    if (stat.size > 12e6) continue;              // huge prediction dumps stay unlisted
    const role = ROLES[name] || { kind: 'report', track: null, gate: null };
    entries.push({
      id: 'qsx1-' + sha(file),                   // immutable content identity
      name, bytes: stat.size,
      kind: role.kind, track: role.track, gate: role.gate,
      mtime: stat.mtime.toISOString()
    });
  }
  return {
    schema: 'quake-sim-experiment-manifest-v1',
    generated: new Date().toISOString(),
    identityRule: 'qsx1-<sha256[:16] of file bytes>; manifest excluded from its own listing',
    entries
  };
}

function main() {
  const args = process.argv.slice(2);
  const out = path.join(DATA, 'experiment-manifest.json');
  const manifest = build();
  if (args.includes('--write')) {
    fs.writeFileSync(out, JSON.stringify(manifest, null, 1) + '\n');
    console.log('experiment-manifest.json written:', manifest.entries.length, 'entries');
  } else if (args.includes('--check')) {
    const stored = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
    if (!stored) { console.error('no manifest — run --write'); process.exit(1); }
    const key = e => e.name + ':' + e.id;
    const a = new Set(stored.entries.map(key));
    const b = new Set(manifest.entries.map(key));
    const stale = [...a].filter(x => !b.has(x)).concat([...b].filter(x => !a.has(x)));
    if (stale.length) {
      console.error('STALE manifest (changed/new/removed artifacts):');
      for (const s of stale) console.error('  ' + s);
      process.exit(1);
    }
    console.log('manifest fresh:', manifest.entries.length, 'entries');
  } else {
    console.log(JSON.stringify(manifest, null, 1));
  }
}

if (require.main === module) main();
module.exports = { build };
