// ================================================================
//  tests/loss-card.test.js — v7.2.1 C3 follow-up (4): the info-page
//  building-loss card. Locks the wiring: the card markup and its three
//  selects, loss-estimation.js promoted to a page script (UMD browser
//  global) and precached, the app-side recipe (frozen scorecard hazard
//  levels, PSHA gating, run-key cache, debounce), the info-panel redraw
//  hook, the 18 i18n keys at 3-language parity, and the engine identity
//  the card computes with (one frozen Los Angeles figure end to end).
//  Run with:  node --test tests/loss-card.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const i18n = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
const infoPanel = fs.readFileSync(path.join(ROOT, 'public', 'info-panel.js'), 'utf8');
const engine = fs.readFileSync(path.join(ROOT, 'public', 'loss-estimation.js'), 'utf8');
const i18nLines = i18n.split('\n');

test('markup: the card, its three selects and the promoted engine script', () => {
  assert.match(index, /<details class="info-card" id="loss-card">/);
  assert.match(index, /<summary><span data-i18n="info\.loss">/);
  for (const id of ['loss-type-select', 'loss-level-select', 'loss-occ-select']) {
    assert.match(index, new RegExp('<select id="' + id + '"'), id);
  }
  // info.loss / info.loss_type / info.loss_note carry text; the level and occupancy
  // selects are labelled through data-i18n-aria
  for (const key of ['info.loss', 'info.loss_type', 'info.loss_note']) {
    assert.match(index, new RegExp('data-i18n="' + key + '"'), key);
  }
  for (const key of ['info.loss_level', 'info.loss_occ']) {
    assert.match(index, new RegExp('data-i18n-aria="' + key + '"'), key);
  }
  // loss-estimation.js is loaded by the page (UMD -> window.LossEstimation) right after physics.js
  const order = index.indexOf('<script src="physics.js?v=');
  const loss = index.indexOf('<script src="loss-estimation.js?v=');
  assert.ok(order > 0 && loss > order, 'loss-estimation.js after physics.js, versioned');
  // and precached by the service worker
  assert.match(sw, /PRECACHE_URLS = \[[\s\S]*?'loss-estimation\.js'/);
});

test('engine contract: the UMD factory installs window.LossEstimation with the card needs', () => {
  assert.match(engine, /else root\.LossEstimation = factory\(\);/);
  for (const name of ['logGrid', 'durationClass', 'capacityCurve', 'analyzeBuilding']) {
    assert.match(engine, new RegExp('\\b' + name + ': ' + name + '\\b'), name + ' exported');
  }
  const Loss = require(path.join(ROOT, 'public', 'loss-estimation.js'));
  assert.equal(typeof Loss.logGrid, 'function');
  assert.equal(typeof Loss.analyzeBuilding, 'function');
});

test('app wiring: the frozen hazard recipe, gating, run-key cache and debounce', () => {
  // the hazard recipe mirrors the frozen California scorecards
  assert.match(app, /LossEstimation\.logGrid\(0\.5, 60000, 200\)/);
  assert.match(app, /hazardCurve\(model, site, 'sa:0\.30'/);
  assert.match(app, /hazardCurve\(model, site, 'sa:1\.00'/);
  assert.match(app, /function _lossInvertRate\(grid, rates, rate\)/);
  // the same source model and honest-absence gate as the PSHA card
  assert.match(app, /function _loadLossTables\(\)/);
  assert.match(app, /fetch\('geojson\/hazus-csm\.json'\)/);
  assert.match(app, /fetch\('geojson\/hazus-fragility\.json'\)/);
  assert.match(app, /if \(_pshaRegionGated\(\)\) return null;/);
  // run-key guarded result with the scope + site + typology in the key
  assert.match(app, /_lossResult && _lossResult\.key === key/);
  assert.match(app, /\|' \+ typeSel\.value \+ '\|' \+ document\.getElementById\('loss-level-select'\)\.value/);
  // debounced (350 ms, like the PSHA card), latest key wins
  assert.match(app, /_lossTimer = setTimeout\(function \(\) \{[\s\S]*?\}, 350\);/);
  assert.match(app, /if \(_lossLatestKey === key\) _renderLossCard\(\);/);
  // exposed for the info-panel redraw hook; a region switch drops the result
  assert.match(app, /window\._renderLossCard = _renderLossCard;/);
  assert.match(app, /_lossResult = null;[\s\S]{0,80}loss card/);
  // the three selects re-render on change
  assert.match(app, /for \(var lossSelId of \['loss-type-select', 'loss-level-select', 'loss-occ-select'\]\)/);
  assert.match(app, /if \(lossSel\) lossSel\.addEventListener\('change'/);
  // the RP475 SA1 anchor inverts the 1-s hazard CURVE itself, never the already-inverted
  // spectrum (the browser probe caught exactly that bug: SA1 printed the grid top)
  assert.match(app, /annualRates: h30, h1Rates: h1/);
  assert.match(app, /at475sa1 = _lossInvertRate\(res\.levels\.gridGal, res\.levels\.h1Rates, 1 \/ 475\)/);
  // gal values go to the display as gal (the grid unit), no second 980.665
  assert.match(app, /var gal = function \(v\) \{ return Math\.round\(v\) \+ ' gal'; \};/);
});

test('info-panel: the redraw hook calls the card', () => {
  assert.match(infoPanel, /if \(typeof window\._renderLossCard === 'function'\) window\._renderLossCard\(\);/);
});

test('i18n: the 18 card keys exist in all three language blocks', () => {
  const keys = ['info.loss', 'info.loss_type', 'info.loss_level', 'info.loss_occ', 'info.loss_waiting',
    'info.loss_region_note', 'info.loss_hazard', 'info.loss_eal_hdr', 'info.loss_eal_struct', 'info.loss_eal_drift',
    'info.loss_eal_accel', 'info.loss_eal_building', 'info.loss_prob_hdr', 'info.loss_ds_slight', 'info.loss_ds_moderate',
    'info.loss_ds_extensive', 'info.loss_ds_complete', 'info.loss_note'];
  for (const lang of ['ja', 'en', 'zh']) {
    const line = i18nLines.find((l) => new RegExp('^' + lang + ': \\{').test(l));
    assert.ok(line, lang + ' block');
    const obj = JSON.parse(line.replace(new RegExp('^' + lang + ': '), '').replace(/,\s*$/, ''));
    for (const k of keys) assert.ok(typeof obj[k] === 'string' && obj[k].length > 0, lang + ' ' + k);
  }
});

test('end-to-end identity: the card recipe reproduces the frozen nonstructural follow-up figure', () => {
  // the card = _lossHazardLevels (0.3 s grid + equal-rate 1 s inversion) + LossEstimation.analyzeBuilding.
  // Node drives the same composition directly and compares against the frozen W1-HC RES1 Los Angeles
  // building EAL of tools/data/loss-california-ns-report.json (3.0614042e-3 per year).
  const Loss = require(path.join(ROOT, 'public', 'loss-estimation.js'));
  const Physics = require(path.join(ROOT, 'public', 'physics.js'));
  const CSM = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-csm.json'), 'utf8'));
  const HAZUS = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'hazus-fragility.json'), 'utf8'));
  const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'geojson', 'psha-source-model-california.json'), 'utf8'));
  const REPORT = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'data', 'loss-california-ns-report.json'), 'utf8'));
  const site = { lat: 34.0522, lng: -118.2437, vs30: 600 };
  const grid = Loss.logGrid(0.5, 60000, 200);
  const h30 = Physics.hazardCurve(MODEL, site, 'sa:0.30', { years: 50, imLevels: grid }).meanRate;
  const h1 = Physics.hazardCurve(MODEL, site, 'sa:1.00', { years: 50, imLevels: grid }).meanRate;
  const invert = (rates, rate) => {
    if (!(rate > 0)) return grid[grid.length - 1];
    if (rate >= rates[0]) return grid[0];
    for (let i = 0; i < grid.length - 1; i++) if (rates[i] >= rate && rate > rates[i + 1]) {
      const f = (Math.log(rates[i]) - Math.log(rate)) / (Math.log(rates[i]) - Math.log(rates[i + 1]));
      return grid[i] * Math.pow(grid[i + 1] / grid[i], f);
    }
    return grid[grid.length - 1];
  };
  const levels = { gridGal: grid, sasG: [], sa1G: [], annualRates: h30 };
  for (let j = 0; j < grid.length; j++) { levels.sasG.push(grid[j] / 980.665); levels.sa1G.push(invert(h1, h30[j]) / 980.665); }
  const res = Loss.analyzeBuilding(Loss.capacityCurve(CSM.capacity.HC.W1), levels, {
    structural: HAZUS.structural.HC.W1, nonstructuralDrift: CSM.nonstructuralDrift.HC.W1, nonstructuralAccel: CSM.nonstructuralAccel.HC.W1
  }, { structural: CSM.repairCostRatioPct.structural.RES1, acceleration: CSM.repairCostRatioPct.acceleration.RES1, drift: CSM.repairCostRatioPct.drift.RES1 },
  { kFor: (rp) => CSM.degradationK.W1.HC[{ short: 0, moderate: 1, long: 2 }[Loss.durationClass(rp)]], years: 50 });
  const frozen = REPORT.results.losangeles.typologies['W1-HC-RES1'].ealRatio;
  // the frozen figures are precision-rounded (toPrecision(8)) in the report
  assert.ok(Math.abs(res.loss.buildingEalRatio / frozen.building - 1) < 1e-7, res.loss.buildingEalRatio + ' vs ' + frozen.building);
  assert.ok(Math.abs(res.loss.ealRatio.structural / frozen.structural - 1) < 1e-7);
  assert.ok(Math.abs(res.loss.ealRatio.nonstructuralDrift / frozen.nonstructuralDrift - 1) < 1e-7);
  assert.ok(Math.abs(res.loss.ealRatio.nonstructuralAccel / frozen.nonstructuralAccel - 1) < 1e-7);
});
