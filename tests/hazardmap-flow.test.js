// ================================================================
//  tests/hazardmap-flow.test.js — v7.2 visualization batch contracts.
//  Engine: NLSWE snapshot cells carry instantaneous u,v (flow-field data).
//  Wiring: hazard-map layer (app.js loader/toggle, renderer choropleth,
//  index.html checkbox) + tsunami flow mode (select option, nonlinear gate).
//  i18n: hazardmap.*/adv.opt.flow ×3 parity.
//  Run with:  node --test tests/hazardmap-flow.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Physics = require('../public/physics.js');

const ROOT = path.join(__dirname, '..');

test('engine — NLSWE snapshot cells carry instantaneous u,v for wet cells', () => {
  const nx = 61, ny = 7, data = [];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) data.push(y === 0 || y === ny - 1 ? 3 : -4 + 7 * x / (nx - 1));
  const grid = { origin: [0, 0], res: 0.001, nx, ny, data, meta: { quality: 'verification' } };
  const solver = Physics.createNonlinearTsunamiSolver(grid, null, { initialState: (cell) => ({ eta: cell.x < 25 ? 2 : 0 }), manning: 0.025, coriolis: false });
  solver.advanceTo(500);
  const snap = solver.getSnapshot(1);
  const flowing = snap.cells.filter((c) => c.maxVelocity > 0.05);
  assert.ok(flowing.length > 0, 'no flowing cells in the snapshot');
  for (const c of flowing) {
    assert.ok(Number.isFinite(c.u) && Number.isFinite(c.v), 'flowing cell u/v finite at ' + c.x + ',' + c.y);
    const spd = Math.sqrt(c.u * c.u + c.v * c.v);
    assert.ok(Math.abs(spd - c.maxVelocity) <= c.maxVelocity * 1.5 + 0.05,
      'instantaneous speed sane vs the tracked max at ' + c.x + ',' + c.y + ': ' + spd + ' vs ' + c.maxVelocity);
  }
  // dry/remembered cells (if any) carry u=v=0, never NaN
  for (const c of snap.cells) {
    if (c.maxVelocity <= 0.03) {
      assert.ok(c.u === 0 && c.v === 0, 'non-flowing cell u/v are exactly 0');
    }
  }
});

test('wiring — hazard-map layer (app.js loader/toggle + renderer + index.html)', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(app, /var _hazardMapShow = false;/, 'toggle flag declared');
  assert.ok(app.includes("document.getElementById('hazardmap-enable')"), 'checkbox wired');
  assert.ok(app.includes('function _regionLoadHazardMap(pack)'), 'region loader present');
  assert.ok(app.includes("_regionLoadHazardMap(pack);"), 'loader hooked at region activation');
  assert.ok(app.includes('REGION_STATE.hazardMap = null;'), 'deactivate clears the pack');
  assert.ok(app.includes("mode === 'flow'"), 'flow mode in the nonlinear-solver gate');
  const r = fs.readFileSync(path.join(ROOT, 'public', 'renderer.js'), 'utf8');
  assert.ok(r.includes('Renderer.drawHazardMap'), 'choropleth renderer present');
  assert.ok(r.includes('function hazardColor'), 'color ramp present');
  assert.ok(r.includes('safeDraw(Renderer.drawHazardMap)'), 'hooked into drawFrame');
  assert.ok(r.includes("mode==='flow'"), 'flow arrow branch present');
  assert.ok(r.includes('hazardmap.legend'), 'legend label i18n');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('id="hazardmap-row"') && html.includes('id="hazardmap-enable"'), 'checkbox markup present');
  assert.ok(html.includes('value="flow"'), 'flow mode option present');
});

test('i18n — hazardmap.*/adv.opt.flow present in all three languages', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
  for (const lang of ['ja', 'en', 'zh']) {
    const m = src.match(new RegExp('^' + lang + ': (\\{.*\\}),?$', 'm'));
    const dict = JSON.parse(m[1]);
    for (const k of ['hazardmap.show', 'hazardmap.legend', 'adv.opt.flow']) {
      assert.ok(dict[k] !== undefined, lang + ' has ' + k);
    }
  }
});
