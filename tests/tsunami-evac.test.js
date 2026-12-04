// ================================================================
//  tests/tsunami-evac.test.js — v7.2.1 batch C1: tsunami evacuation-time
//  analysis against Japan's FDMA municipal tsunami evacuation planning
//  guideline (市町村における津波避難計画策定指針 第2章 2.3.2):
//      避難可能距離 ＝ （歩行速度） × （津波到達時間 － 避難開始時間）
//  Locks: the guideline's own worked example and parameters (frozen from the
//  pinned PDF), profile table, boundary/unknown semantics, summary counting,
//  the pinned source identity, and the app wiring + 3-language i18n parity.
//  Run with:  node --test tests/tsunami-evac.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const Evac = require('../public/tsunami-evac.js');

const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

test('guideline worked example (verbatim): 10-min arrival, 1.0 m/s, start 2 min -> 480 m, start 5 min -> 300 m', () => {
  assert.equal(Evac.reachDistance(1.0, 10 * 60, 2), 480);
  assert.equal(Evac.reachDistance(1.0, 10 * 60, 5), 300);
});

test('profile table frozen to the guideline numbers', () => {
  const byId = {};
  for (const p of Evac.PROFILES) byId[p.id] = p;
  assert.deepEqual(Object.keys(byId), ['day', 'night', 'slow', 'observed']);
  assert.equal(byId.day.walkMps, 1.0);     // (1) 歩行速度は1.0ｍ／秒 ... を目安とする
  assert.equal(byId.day.startMin, 5);      // (3) 2-5 min upper end / 令和7年3月昼間 5 分後
  assert.equal(byId.night.walkMps, 0.8);   // 夜間は昼間の80％
  assert.equal(byId.night.startMin, 10);   // 深夜でも発災後10分で避難開始
  assert.equal(byId.slow.walkMps, 0.5);    // 歩行困難者等 (0.5ｍ／秒)
  assert.equal(byId.slow.startMin, 5);
  assert.equal(byId.observed.walkMps, 0.62);   // 東日本大震災 平均避難速度
  assert.equal(byId.observed.startMin, 18);    // 「津波が来ると思った」人の平均避難開始時間
  assert.equal(Evac.LIMIT_M, 500);             // (2) 避難できる限界の距離は最長でも500ｍ程度
});

test('boundaries: arrival at/before the start -> 0; unknown arrival -> honest null; bad speed -> 0', () => {
  assert.equal(Evac.reachDistance(1.0, 300, 5), 0);        // arrival exactly at start
  assert.equal(Evac.reachDistance(1.0, 120, 5), 0);        // arrival before start
  assert.equal(Evac.reachDistance(0, 1560, 5), 0);
  assert.equal(Evac.reachDistance(NaN, 1560, 5), 0);
  for (const bad of [null, undefined, NaN, -1, Infinity, 'abc']) {
    assert.equal(Evac.analyzeArea(bad), null, 'unknown arrival ' + String(bad));
  }
  assert.equal(Evac.analyzeArea(Infinity), null, 'Infinity is not an arrival time');
});

test('analyzeArea: every profile is speed x (arrival - start); night is exactly 80% of the daytime pace', () => {
  const a = Evac.analyzeArea(1560); // 26-min arrival (a Tohoku-like near-field arrival)
  assert.equal(a.arrivalSec, 1560);
  assert.equal(a.profiles.length, 4);
  const byId = {};
  for (const p of a.profiles) byId[p.id] = p;
  assert.equal(byId.day.reachM, 1.0 * (1560 - 300));      // 1260 m
  assert.equal(byId.night.reachM, 0.8 * (1560 - 600));    // 768 m
  assert.equal(byId.slow.reachM, 0.5 * (1560 - 300));     // 630 m
  assert.ok(near(byId.observed.reachM, 0.62 * (1560 - 1080))); // 297.6 m
  assert.equal(byId.day.belowLimit, false);
  assert.equal(byId.observed.belowLimit, true);           // under the 500 m ceiling
  // a 5-min arrival leaves no budget under any profile -> everything flagged
  const b = Evac.analyzeArea(300);
  assert.ok(b.profiles.every((p) => p.reachM === 0 && p.belowLimit === true));
});

test('analyze: rows keep order, unknown leads are absent not counted, summary counts per profile, inputs untouched', () => {
  const rows = [
    { name: 'A', level: 'major', lead: 1560 },
    { name: 'B', level: 'warn', lead: 300 },
    { name: 'C', level: 'adv', lead: null },
    { name: 'D', level: 'major' },
  ];
  const before = JSON.stringify(rows);
  const res = Evac.analyze(rows);
  assert.equal(JSON.stringify(rows), before, 'pure: input rows not mutated');
  assert.deepEqual(res.rows.map((r) => r.name), ['A', 'B', 'C', 'D']);
  assert.equal(res.rows[2].evac, null);
  assert.equal(res.rows[3].evac, null);
  assert.equal(res.summary.n, 2, 'only rows with a usable lead are counted');
  assert.equal(res.summary.minLeadSec, 300);
  assert.equal(res.summary.limitM, 500);
  // A: only observed below; B: all four below
  assert.deepEqual(res.summary.belowLimit, { day: 1, night: 1, slow: 1, observed: 2 });
  assert.equal(Evac.analyze([]).summary.n, 0);
  assert.equal(Evac.analyze(null).summary.n, 0, 'null rows tolerated');
  assert.equal(Evac.analyze([{ lead: 1200 }]).summary.minLeadSec, 1200);
});

test('formatting: m:ss clock, honest dash for unknown, 10 m rounding', () => {
  assert.equal(Evac.formatClock(1560), '26:00');
  assert.equal(Evac.formatClock(61.4), '1:01');
  assert.equal(Evac.formatClock(null), '—');
  assert.equal(Evac.formatClock(NaN), '—');
  assert.equal(Evac.formatMetres(297.6), '300 m');
  assert.equal(Evac.formatMetres(1260), '1260 m');
  assert.equal(Evac.formatMetres(0), '0 m');
  assert.equal(Evac.formatMetres(-5), '0 m');
});

test('source pin: FDMA guideline identity is frozen (url / sha256 / size / pages)', () => {
  assert.equal(Evac.SOURCE.url, 'https://www.fdma.go.jp/singi_kento/kento/2026/09/01/items/kento106_01_2syou2.pdf');
  assert.match(Evac.SOURCE.sha256, /^[0-9a-f]{64}$/);
  assert.equal(Evac.SOURCE.sha256, '924d7ba7a27a4b4d65e93e6d8e50cd37744378c274c5fa8c57101c964e49a48d');
  assert.equal(Evac.SOURCE.bytes, 733884);
  assert.equal(Evac.SOURCE.pages, 54);
  assert.equal(Evac.SOURCE.printedPages, '24-26 (PDF pages 13-15)');
  // the module header carries the formula and the worked example verbatim
  const src = fs.readFileSync(path.join(ROOT, 'public', 'tsunami-evac.js'), 'utf8');
  assert.ok(src.includes('避難可能距離 ＝ （歩行速度） × （津波到達時間 － 避難開始時間）'));
  assert.ok(src.includes('避難できる限界の距離は最長でも500ｍ程度を目安とする'));
  assert.ok(src.includes(Evac.SOURCE.sha256));
});

test('wiring: page block, boot script before app.js, offline precache, ETA rows carry lead, renderer call', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const etaBlockAt = html.indexOf('id="tsunami-eta-block"');
  const evacAt = html.indexOf('<details id="tsunami-evac" class="tsunami-evac">');
  assert.ok(etaBlockAt > 0 && evacAt > etaBlockAt && evacAt < etaBlockAt + 900, 'evac details live inside the ETA block');
  assert.ok(html.indexOf('id="tsunami-evac-summary"') > evacAt);
  assert.ok(html.indexOf('id="tsunami-evac-body"') > evacAt);
  assert.ok(/data-i18n="tsunami\.evac\.title"/.test(html) && /data-i18n="tsunami\.evac\.note"/.test(html));
  const scriptEvac = html.indexOf('<script src="tsunami-evac.js?v=');
  const scriptApp = html.indexOf('<script src="app.js?v=');
  assert.ok(scriptEvac > 0 && scriptEvac < scriptApp, 'tsunami-evac.js loads before app.js');
  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.ok(/PRECACHE_URLS = \[[\s\S]*?'tsunami-evac\.js'[\s\S]*?\];/.test(sw), 'precached for offline');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const rowsFn = app.slice(app.indexOf('function _tsuEtaRows()'), app.indexOf('function _updateTsunamiEtaPanel()'));
  assert.ok(/lead: bestOrigin != null \? bestEta - bestOrigin : null/.test(rowsFn), 'ETA rows carry the origin-relative lead');
  const panelFn = app.slice(app.indexOf('function _updateTsunamiEtaPanel()'), app.indexOf('function _renderTsunamiEvac(rows)'));
  assert.ok(/_tsuLastEtaRows = rows;\s*_renderTsunamiEvac\(rows\);/.test(panelFn), 'panel renders the evacuation table');
  assert.ok(/_renderTsunamiEvac\(_tsuLastEtaRows\)/.test(app.slice(app.indexOf('function refreshDynamicUI()'), app.indexOf('function _tsuEvacHidden()'))),
    'language switch forces the rebuild');
  assert.ok(/TsunamiEvac\.analyze\(rows\)/.test(app), 'renderer consumes the UMD module');
  // two-line rows: per-area head + one chip per profile (wraps in a narrow panel)
  assert.ok(/class="evac-chip' \+ \(pr\.belowLimit \? ' evac-below' : ''\) \+ ' evac-' \+ pr\.id/.test(app), 'profile chips carry the below-limit class');
  assert.ok(!/<table>/.test(app.slice(app.indexOf('function _renderTsunamiEvac(rows)'), app.indexOf('function activateTsunamiWarnings()'))),
    'no wide table (a 6-column table needed horizontal scrolling in the sidebar)');
  // legend-aware height cap: the floating panel must stay below the map legend
  // (measured 1440x900 before the fix: 12 of 28 chips reachable)
  const fitFn = app.slice(app.indexOf('function _tsuFitLayerControl(force)'), app.indexOf('function _updateTsunamiEtaPanel()'));
  assert.ok(/if \(lr\.width > 0 && lr\.x < cr\.right && lr\.right > cr\.x && lr\.bottom < cr\.bottom - 160\) topLimit = lr\.bottom \+ 8;/.test(fitFn),
    'cap applies only to a horizontally overlapping legend');
  assert.ok(/control\.style\.maxHeight = h \+ 'px'/.test(fitFn), 'cap is written as an inline max-height');
  assert.ok(/_tsuFitLayerControl\(false\);\s*$/.test(panelFn.slice(0, panelFn.indexOf('var html') )) || /_tsuFitLayerControl\(false\);/.test(panelFn), 'panel update re-fits');
  assert.ok(/window\.addEventListener\('resize', function \(\) \{ _tsuFitLayerControl\(true\); \}\);/.test(app), 'resize refits immediately');
  assert.ok(/if \(ctl\) ctl\.style\.maxHeight = ''; \/\/ back to the stylesheet cap/.test(panelFn), 'hidden panel drops the cap');
  assert.ok(/if \(evacDetails\.open\) evacDetails\.scrollIntoView\(\{ block: 'start', behavior: 'smooth' \}\);/.test(app), 'opening the analysis scrolls it into view');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  assert.ok(/\.tsunami-evac\{/.test(css) && /\.evac-chip\.evac-below\{/.test(css) && /\.evac-chips\{display:flex;flex-wrap:wrap/.test(css),
    'two-line chip layout (wraps, no horizontal scroll) with the below-limit style');
});

test('i18n: tsunami.evac.* keys at 3-language parity with identical placeholders', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
  const blocks = {};
  for (const lang of ['ja', 'en', 'zh']) {
    const line = src.split(/\r?\n/).find((l) => new RegExp('^' + lang + ':\\s*\\{').test(l));
    assert.ok(line, lang + ' block line');
    blocks[lang] = JSON.parse(line.replace(new RegExp('^' + lang + ':\\s*'), '').replace(/,?\s*$/, ''));
  }
  const keys = Object.keys(blocks.zh).filter((k) => k.startsWith('tsunami.evac.'));
  assert.equal(keys.length, 9);
  const ph = (s) => (s.match(/\{[a-z]+\}/g) || []).sort().join(',');
  for (const k of keys) {
    for (const lang of ['ja', 'en', 'zh']) {
      assert.equal(typeof blocks[lang][k], 'string', k + ' present in ' + lang);
      assert.ok(blocks[lang][k].length > 0, k + ' non-empty in ' + lang);
    }
    assert.equal(ph(blocks.ja[k]), ph(blocks.en[k]), k + ' placeholders ja/en');
    assert.equal(ph(blocks.en[k]), ph(blocks.zh[k]), k + ' placeholders en/zh');
  }
  assert.deepEqual(ph(blocks.zh['tsunami.evac.summary']).split(','),
    ['{day}', '{min}', '{m}', '{night}', '{n}', '{observed}', '{slow}']);
  assert.deepEqual(ph(blocks.zh['tsunami.evac.below_limit']).split(','), ['{m}']);
});
