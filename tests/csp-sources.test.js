// ================================================================
//  tests/csp-sources.test.js — the Content-Security-Policy of server.js
//  must admit every origin the page really loads from. The policy was
//  written for a page that fetched images from the GSI alone; the online
//  basemaps added since (OSM, Carto, Esri in global mode, OpenTopoMap) and
//  the direct NIED strong-motion images were outside img-src and were being
//  blocked — the layers failed silently and fell back (found 2026-12-13 by
//  a headless run under the strict policy). The lists are read from the
//  page sources, so a new origin fails here until the policy follows.
//  Run with:  node --test tests/csp-sources.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function policy() {
  const m = /'Content-Security-Policy': "([^"]+)"/.exec(read('server.js'));
  assert.ok(m, 'the header is defined');
  const out = {};
  for (const directive of m[1].split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) out[name] = sources;
  }
  return out;
}
const admitted = (sources, url) => {
  const host = new URL(url.replace('{s}', 'a')).hostname;
  return sources.some((s) => s === '*' || s === 'https://' + host || (s.startsWith('https://*.') && host.endsWith(s.slice('https://*'.length))));
};

test('every tile template and image host the page uses is admitted by img-src', () => {
  const P = policy();
  const urls = new Set();
  for (const file of ['public/app.js', 'public/rt-kmoni.js']) {
    const s = read(file);
    // tile templates ({z}/{x}/{y}) and the literal URLs of the global basemap source list
    for (const m of s.matchAll(/https?:\/\/[^'"\s]+/g)) {
      const url = m[0];
      if (/\{z\}|\{x\}/.test(url) || /RealTimeImg|\.png$/.test(url)) urls.add(url);
    }
  }
  assert.ok(urls.size >= 6, 'the tile and image URLs were found: ' + [...urls].join(' '));
  for (const url of urls) assert.ok(admitted(P['img-src'], url), 'img-src does not admit ' + url);
  // the origins the page connects to (not same-origin) are admitted by connect-src
  const app = read('public/app.js') + read('public/rt-data.js');
  for (const m of app.matchAll(/https?:\/\/earthquake\.usgs\.gov|wss:\/\/api\.p2pquake\.net|https:\/\/weather-kyoshin\.east\.edge\.storage-yahoo\.jp/g)) {
    assert.ok(admitted(P['connect-src'], m[0]), 'connect-src does not admit ' + m[0]);
  }
});

test('the policy stays strict where it can: no wildcards across schemes, no eval, plugins and framing locked', () => {
  const P = policy();
  assert.deepEqual(P['default-src'], ["'self'"]);
  assert.ok(!P['script-src'].includes("'unsafe-eval'"));
  assert.deepEqual(P['object-src'], ["'none'"]);
  assert.deepEqual(P['base-uri'], ["'self'"]);
  for (const directive of Object.keys(P)) for (const s of P[directive]) assert.ok(!/^https?:\/\*$/.test(s) && s !== 'data:' || directive === 'img-src', directive + ' carries a blanket source: ' + s);
  // every external source names https
  for (const directive of Object.keys(P)) for (const s of P[directive]) if (/^https?:/.test(s)) assert.ok(s.startsWith('https://'), directive + ' admits a plain-http origin: ' + s);
});
