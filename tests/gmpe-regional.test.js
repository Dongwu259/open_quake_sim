// ================================================================
//  tests/gmpe-regional.test.js — v7.2.1 B3: the regional GMPE tables
//  (five NGA-West2/NGA-Sub families — 19 tables including CB2014_DC20 and
//  the Parker M_b blocks) moved out of physics.js into gmpe-regional.js.
//  The split is a pure data move: every reader goes through the late-bound
//  `Physics.X`, physics.js's function bodies did not change, and the frozen
//  fixture tests (gmpe-bssa14/cy14/cb14/ask14/ngasub, tens of thousands of
//  transcription points) exercise the very same literals through the node
//  require bridge. This file locks the three load modes and the wiring:
//  node merges the tables at require time, the browser installs them onto
//  the global when the lazy module runs, and nothing loads the file on the
//  Japan path (the manifest lists it, the precache does not, the one gate
//  sits at region activation, the solver workers importScripts it).
//  Run with:  node --test tests/gmpe-regional.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const TABLES = ['BSSA2014_CONSTS', 'BSSA2014_SA_KEYS', 'BSSA2014_PAPER', 'BSSA2014_DC3',
  'PARKER2022_CONSTS', 'PARKER2022_MB_INTERFACE', 'PARKER2022_MB_SLAB', 'PARKER2022_PAPER', 'PARKER2022_SA_KEYS',
  'CY2014_CONSTS', 'CY2014_PAPER', 'CY2014_SA_KEYS',
  'CB2014_CONSTS', 'CB2014_DC20', 'CB2014_PAPER', 'CB2014_SA_KEYS',
  'ASK2014_CONSTS', 'ASK2014_PAPER', 'ASK2014_SA_KEYS'];

test('node: physics.js merges the regional tables back in at require time', () => {
  const Physics = require('../public/physics.js');
  for (const n of TABLES) assert.ok(Physics[n] !== undefined, n + ' must be exposed');
  // frozen literal spots (the transcription fixtures freeze the behavior)
  assert.equal(Physics.BSSA2014_PAPER.pga.e0, 0.4473);
  assert.equal(Physics.PARKER2022_PAPER.pga.c0, 4.082);
  assert.equal(Physics.BSSA2014_SA_KEYS.length, 105);
  assert.equal(Physics.PARKER2022_SA_KEYS.length, 24);
});

test('node: gmpe-regional.js exports exactly those tables, deep-equal', () => {
  const tables = require('../public/gmpe-regional.js');
  assert.deepEqual(Object.keys(tables).sort(), TABLES.slice().sort());
  const Physics = require('../public/physics.js');
  for (const n of TABLES) assert.deepEqual(tables[n], Physics[n], n);
});

test('browser: physics.js alone carries no tables; the lazy module installs them on the global', () => {
  const sb = {}; vm.createContext(sb);
  vm.runInContext(read('public/physics.js'), sb, { filename: 'physics.js' });
  assert.ok(sb.Physics, 'Physics exists in the browser branch');
  assert.equal(sb.Physics.BSSA2014_PAPER, undefined, 'the tables are not in physics.js');
  assert.equal(typeof sb.require, 'undefined', 'the browser branch must not require anything');
  vm.runInContext(read('public/gmpe-regional.js'), sb, { filename: 'gmpe-regional.js' });
  assert.equal(sb.GMPE_REGIONAL, true, "the GMPE_REGIONAL marker _ensureScript keys on");
  assert.equal(JSON.stringify(sb.Physics.BSSA2014_PAPER), JSON.stringify(require('../public/gmpe-regional.js').BSSA2014_PAPER));
  assert.equal(typeof sb.Physics.pgaBssa2014, 'function');
  assert.ok(sb.Physics.pgaBssa2014(5.5, 10, 760, 0, 60, 0) > 0, 'a regional GMPE computes after install');
  // node side of the same file, without a Physics global: exports the tables
  const M = { exports: {} };
  new Function('module', 'exports', read('public/gmpe-regional.js'))(M, M.exports);
  assert.equal(Object.keys(M.exports).length, TABLES.length);
});

test('wiring: the manifest lists the module, the precache does not, one gate loads it, the workers import it', () => {
  const html = read('public/index.html');
  const manifest = /window\.LAZY_SCRIPTS = \{([\s\S]*?)\};/.exec(html);
  assert.ok(manifest, 'the lazy manifest exists');
  assert.match(manifest[1], /'gmpeRegional': 'gmpe-regional\.js\?v=[0-9a-f]{6}'/, 'manifest entry (bump-versions hashes it)');
  const precache = /PRECACHE_URLS = \[([\s\S]*?)\];/.exec(read('public/sw.js'))[1];
  assert.ok(!precache.includes('gmpe-regional.js'), 'lazy: not precached (runtime-cached on first use)');
  const app = read('public/app.js');
  assert.match(app, /function _ensureRegionalGmpe\(\) \{/);
  assert.equal(app.split('_ensureRegionalGmpe(').length - 1, 2, 'defined once, gated at one call site');
  assert.match(app, /_ensureRegionalGmpe\(\)\.then\(function \(ok\) \{\n    if \(!ok\) throw new Error\('regional GMPE tables failed to load'\);/);
  // the Japan path must not reference the module anywhere else (only the helper)
  assert.equal(app.split('gmpeRegional').length - 1, 1, 'only the helper references the manifest key');
  for (const host of ['public/psha-solver-host.js', 'public/ensemble-solver-host.js']) {
    assert.match(read(host), /window\.LAZY_SCRIPTS && window\.LAZY_SCRIPTS\.gmpeRegional/, host + ' passes the manifest URL');
  }
  for (const worker of ['public/psha-worker.js', 'public/ensemble-worker.js']) {
    // the worker boots with qs.match(/[?&]gmpe=.../) — match the literal source text
    assert.match(read(worker), /\[?&\]gmpe=/, worker + ' imports the tables');
  }
});
