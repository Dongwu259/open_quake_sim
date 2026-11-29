// ================================================================
//  tests/about-update.test.js — v7.2 update-surface contract tests.
//  Server: /api/version (deployed build identity, live from disk) through
//  the real HTTP server captured via the http.createServer patch (same
//  harness as tests/server.test.js / tests/doctor.test.js). Client:
//  About dialog markup + app.js wiring contracts + i18n key parity.
//  Run with:  node --test tests/about-update.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let _server = null;
const _origCreateServer = http.createServer;
http.createServer = function (...args) {
  _server = _origCreateServer.apply(this, args);
  return _server;
};
process.env.PORT = '0';
process.env.TTS_UPSTREAM_URL = 'http://127.0.0.1:1/tts';
delete require.cache[require.resolve('../server.js')];
require('../server.js');

function get(urlPath) {
  return new Promise((resolve, reject) => {
    const port = _server.address().port;
    http.get({ host: '127.0.0.1', port: port, path: urlPath }, (r) => {
      let d = '';
      r.on('data', (c) => (d += c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: d }));
    }).on('error', reject);
  });
}

test('GET /api/version — deployed build identity, live from disk', async () => {
  const r = await get('/api/version');
  assert.equal(r.status, 200);
  assert.match(r.headers['cache-control'], /no-cache/);
  const v = JSON.parse(r.body);
  assert.equal(v.ok, true);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(v.appVersion, pkg.version, 'appVersion mirrors package.json');
  const swSrc = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  const swVer = (swSrc.match(/CACHE_VERSION\s*=\s*['"]([^'"]+)['"]/) || [])[1];
  assert.ok(swVer, 'sw.js CACHE_VERSION parseable');
  assert.equal(v.sw, swVer, 'sw marker mirrors sw.js');
});

test('GET /api/v1/version — v1 alias rides the same handler', async () => {
  const r = await get('/api/v1/version');
  assert.equal(r.status, 200);
  const v = JSON.parse(r.body);
  assert.equal(v.ok, true);
  assert.ok(/^\d+\.\d+\.\d+$/.test(v.appVersion), 'semver-shaped appVersion');
});

test('About dialog markup + app.js wiring contract', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  for (const id of ['about-overlay', 'btn-about-open', 'about-version', 'about-sw', 'about-check',
    'about-reload', 'about-status', 'about-admin-pw', 'about-admin-check', 'about-admin-apply',
    'about-admin-rollback', 'about-admin-status', 'about-close']) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html has #' + id);
  }
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(app, /var APP_VERSION = 'v\d+\.\d+\.\d+';/, 'APP_VERSION constant declared');
  assert.ok(app.includes('appVersion:APP_VERSION'), 'scenario snapshot consumes the constant');
  assert.ok(!/appVersion:'v\d/.test(app), 'no stale appVersion literal left');
  assert.ok(app.includes("addEventListener('controllerchange'"), 'SW takeover banner wired');
  assert.ok(app.includes("showSwUpdateBanner()"), 'banner helper invoked');
  assert.ok(app.includes("fetch('/api/version'"), 'About check fetches /api/version');
  assert.ok(app.includes("'/api/admin/update/'"), 'admin actions target the A2 endpoints');
  assert.ok(app.includes('openAccessibleModal(\'about-overlay\''), 'accessible modal open wired');
  assert.ok(app.includes('trapAccessibleModalKey(e, ov, close)'), 'Escape/trap close chain wired');
});

test('about.* i18n keys present in all three languages (parity)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
  const keys = ['entry_title', 'entry_btn', 'entry_note', 'title', 'version_label', 'sw_label',
    'check_update', 'reload', 'check_note', 'links_title', 'repo_label', 'doi_label', 'checking',
    'up_to_date', 'new_version', 'newer_than_server', 'check_failed', 'sw_banner', 'admin_title',
    'admin_password', 'admin_check', 'admin_apply', 'admin_rollback', 'admin_hint', 'admin_need_pw',
    'admin_nochange', 'admin_confirm', 'admin_rollback_confirm', 'admin_working', 'admin_done',
    'admin_rollback_done', 'admin_error', 'admin_protected', 'close'];
  for (const lang of ['ja', 'en', 'zh']) {
    const m = src.match(new RegExp('^' + lang + ': (\\{.*\\}),?$', 'm'));
    const dict = JSON.parse(m[1]);
    for (const k of keys) assert.ok(dict['about.' + k] !== undefined, lang + ' has about.' + k);
  }
});

test('openapi + api.html register /api/version (docs gates hold)', () => {
  const openapi = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'openapi.json'), 'utf8'));
  assert.ok(openapi.paths['/api/version'] && openapi.paths['/api/version'].get, 'openapi path present');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'api.html'), 'utf8');
  assert.ok(html.includes('/api/version'), 'api.html mentions the path');
});

// teardown — the server keeps WS reconnect timers alive; force exit (same as
// tests/server.test.js)
test('teardown — close server', { concurrency: false }, async () => {
  if (_server && _server.listening) {
    _server.closeAllConnections ? _server.closeAllConnections() : null;
    _server.close();
  }
  http.createServer = _origCreateServer;
  setTimeout(() => process.exit(0), 500);
});
