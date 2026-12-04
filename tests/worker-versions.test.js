// ================================================================
//  tests/worker-versions.test.js — the four manually declared worker
//  version constants are content hashes of the worker file they version
//  (first 6 hex of SHA-1 over LF-normalised bytes — the same value on a
//  CRLF Windows checkout and on an LF one).
//
//  Why it matters: each worker URL is `<file>.js?v=<CONST>`; JS is served
//  immutable for one year and the service worker caches it first, so a
//  stale constant pins returning users to old worker bytes. Manual
//  tracking already drifted once — TSUNAMI_WORKER_V kept the v5.5 value
//  after tsunami-worker.js changed in v5.6 (2026-08-25; only the header
//  banner changed, so no functional harm was done) until this lock landed
//  on 2026-12-05.
//  Run with:  node --test tests/worker-versions.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PUBLIC = path.join(__dirname, '..', 'public');

const TRACKED = [
  { constant: 'TSUNAMI_WORKER_V', host: 'tsunami-solver-host.js', worker: 'tsunami-worker.js' },
  { constant: 'ENSEMBLE_WORKER_V', host: 'ensemble-solver-host.js', worker: 'ensemble-worker.js' },
  { constant: 'PSHA_WORKER_V', host: 'psha-solver-host.js', worker: 'psha-worker.js' },
  { constant: 'KMONI_WORKER_V', host: 'rt-kmoni.js', worker: 'rt-kmoni-worker.js' }
];

function contentHash(buf) {
  return crypto.createHash('sha1').update(Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')).digest('hex').slice(0, 6);
}

test('every worker version constant equals the content hash of its worker file', () => {
  for (const t of TRACKED) {
    const src = fs.readFileSync(path.join(PUBLIC, t.host), 'utf8');
    const m = new RegExp("(?:var|const|let)\\s+" + t.constant + "\\s*=\\s*'([0-9a-f]{6})'").exec(src);
    assert.ok(m, t.constant + ' is declared as a 6-hex literal in ' + t.host);
    const actual = contentHash(fs.readFileSync(path.join(PUBLIC, t.worker)));
    assert.equal(m[1], actual, t.constant + ' is stale for ' + t.worker + ' — returning users would keep the old worker');
  }
});

// A host versions its worker either inline — new Worker('x-worker.js?v=' + V)
// — or through a URL constant — var U = 'x-worker.js?v='; new Worker(U + V).
function urlTokens() {
  const out = new Set();
  for (const t of TRACKED) {
    const src = fs.readFileSync(path.join(PUBLIC, t.host), 'utf8');
    assert.ok(src.includes("'" + t.worker + "?v='"), t.host + ' versions ' + t.worker + ' with a ?v= URL');
    const inline = new RegExp("'" + t.worker + "\\?v=' \\+ " + t.constant + "\\b").test(src);
    const viaConst = new RegExp("(?:var|const|let)\\s+(\\w+)\\s*=\\s*'" + t.worker + "\\?v='[\\s\\S]{0,4000}new Worker\\(\\1 \\+ " + t.constant + "\\)").test(src);
    assert.ok(inline || viaConst, t.host + ' builds the worker URL from ' + t.constant);
    out.add(t.worker + '|' + t.constant);
  }
  return out;
}

test('every constant is the cache-busting token of its own worker URL', () => {
  assert.equal(urlTokens().size, TRACKED.length);
});

test('the content hash is line-ending independent (CRLF checkout == LF checkout)', () => {
  const lf = fs.readFileSync(path.join(PUBLIC, 'ensemble-worker.js'));
  const crlf = Buffer.from(lf.toString('latin1').replace(/\n/g, '\r\n'), 'latin1');
  assert.ok(crlf.length > lf.length);
  assert.equal(contentHash(lf), contentHash(crlf));
  assert.equal(contentHash(Buffer.from('a\r\nb\n', 'latin1')), contentHash(Buffer.from('a\nb\n', 'latin1')));
});

test('no versioned worker URL escapes this lock (a new worker must be added to TRACKED)', () => {
  const trackedPairs = urlTokens();
  const versioned = new Set();
  for (const fn of fs.readdirSync(PUBLIC)) {
    if (!fn.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(PUBLIC, fn), 'utf8');
    const re = /'([a-z0-9-]+-worker\.js)\?v='/g;
    let m;
    while ((m = re.exec(src))) versioned.add(fn + ' -> ' + m[1]);
  }
  const trackedFiles = new Set(TRACKED.map((t) => t.worker));
  for (const v of versioned) assert.ok(trackedFiles.has(v.split(' -> ')[1]), 'untracked versioned worker: ' + v);
  assert.equal(versioned.size, TRACKED.length, [...versioned].join('; '));
});
