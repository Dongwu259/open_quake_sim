// ================================================================
//  tests/admin-update.test.js — v7.2 server self-update (A2) hermetic tests.
//  Pure functions of server-update.js + a full check→apply→rollback cycle
//  through an injectable fetcher against a temp deployment root. No network.
//  Run with:  node --test tests/admin-update.test.js
// ================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SU = require('../server-update.js');

// ---- pure functions -----------------------------------------------------

test('gitBlobSha1 matches git hash-object (frozen anchors)', () => {
  assert.equal(SU.gitBlobSha1(Buffer.from('hello')), 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');
  assert.equal(SU.gitBlobSha1(Buffer.from('v1 content\n')), '17f1424ae8b978f9446e3ce61dddb63de4016c3c');
});

test('isProtectedPath: server-owned files, dir prefixes, secret/log suffixes', () => {
  for (const p of ['settings.json', 'admin_password.txt', 'api_keys.json', 'users.json',
    'data/settings.json', 'recordings/a.jsonl', '.cache/x/y', '.browser-test/z',
    'tools/data/gsi-tiles/a.json', 'cert.pem', 'server.key', 'server.log', 'tools/x.pyc']) {
    assert.ok(SU.isProtectedPath(p), p + ' protected');
  }
  for (const p of ['public/app.js', 'README.md', 'tools/build-hazard-map.js', 'settings.example.json', 'public/settings.js']) {
    assert.ok(!SU.isProtectedPath(p), p + ' NOT protected');
  }
});

test('protected list stays in sync with sync-client.py server-owned names', () => {
  const sc = fs.readFileSync(path.join(__dirname, '..', 'sync-client.py'), 'utf8');
  // every server-owned runtime state name in DEFAULT_EXCLUDE must be protected
  for (const name of ['admin_password.txt', 'api_keys.json', 'counter.json', 'daily_visits.json',
    'expiry.json', 'ratelimit.json', 'settings.json', 'traffic.json', 'users.json',
    'webhooks.json', 'errors.json', 'iplogs.json']) {
    assert.ok(sc.includes("'" + name + "'"), 'sync-client carries ' + name);
    assert.ok(SU.PROTECTED_FILES.includes(name), 'PROTECTED_FILES carries ' + name);
  }
});

test('diffTree: added/modified/unchanged/deleted/protected classification', () => {
  const remote = [
    { path: 'public/app.js', sha: 'AAA' },
    { path: 'README.md', sha: 'SAME' },
    { path: 'tools/new.js', sha: 'NEW' },
    { path: 'settings.json', sha: 'SHOULD-BE-SKIPPED' },
    { path: 'recordings/x.jsonl', sha: 'ALSO-SKIPPED' },
  ];
  const local = new Map([['public/app.js', 'BBB'], ['README.md', 'SAME'], ['settings.json', 'LOCAL']]);
  const state = new Map([['public/app.js', 'BBB'], ['README.md', 'SAME'], ['old.js', 'GONE'], ['settings.json', 'LOCAL']]);
  const d = SU.diffTree(remote, local, state);
  assert.deepEqual(d.added, ['tools/new.js']);
  assert.deepEqual(d.modified, ['public/app.js']);
  assert.equal(d.unchanged, 1);
  assert.deepEqual(d.protected, ['recordings/x.jsonl', 'settings.json'], 'protected sorted, never planned');
  // first run (empty state): no deleted detection — honest absence
  const d2 = SU.diffTree(remote, local, new Map());
  assert.deepEqual(d2.deleted, []);
  assert.deepEqual(d.deleted, ['old.js'], 'state-based deleted detection');
});

test('verifyStaged: missing download and sha mismatch both caught', () => {
  const expected = new Map([['a.js', 'X1'], ['b.js', 'X2']]);
  const downloaded = new Map([['a.js', Buffer.from('aaa')]]);
  const v = SU.verifyStaged(downloaded, expected);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.path === 'b.js' && e.reason === 'missing download'));
  const v2 = SU.verifyStaged(new Map([['a.js', Buffer.from('wrong')], ['b.js', Buffer.from('x')]]),
    new Map([['a.js', SU.gitBlobSha1(Buffer.from('right'))], ['b.js', SU.gitBlobSha1(Buffer.from('x'))]]));
  assert.equal(v2.ok, false);
  assert.ok(v2.errors.some((e) => e.path === 'a.js' && e.reason === 'sha mismatch'));
  const v3 = SU.verifyStaged(new Map([['a.js', Buffer.from('right')], ['b.js', Buffer.from('x')]]),
    new Map([['a.js', SU.gitBlobSha1(Buffer.from('right'))], ['b.js', SU.gitBlobSha1(Buffer.from('x'))]]));
  assert.equal(v3.ok, true);
});

test('planRollback: replaced/deleted restore, added remove', () => {
  const actions = SU.planRollback({ replaced: { 'a.js': 'a.js' }, deleted: { 'd.js': 'd.js' }, added: ['n.js'] });
  assert.deepEqual(actions, [
    { op: 'restore', path: 'a.js', backupRel: 'a.js' },
    { op: 'restore', path: 'd.js', backupRel: 'd.js' },
    { op: 'remove', path: 'n.js' },
  ]);
});

// ---- orchestration cycle (injectable fetcher, temp root) -----------------

class FakeFetcher {
  constructor(tree) {
    this.tree = tree; // { commitSha, tag, tagSha, blobs: {path: {sha, content}} }
    this.calls = [];
  }
  request(opts, cb) {
    this.calls.push(opts.path);
    const r = this._respond(opts.path);
    cb(r);
    return { on: (ev, fn) => { if (ev === 'error') { /* noop */ } if (ev === 'timeout') { /* noop */ } }, end: () => {}, destroy: () => {} };
  }
  get(url, opts, cb) {
    this.calls.push(url);
    const r = this._respond('RAW::' + url);
    cb(r);
    return { on: (ev, fn) => {} };
  }
  _respond(pathOrUrl) {
    const body = this._body(pathOrUrl);
    return { statusCode: 200, headers: {}, on: (ev, fn) => { if (ev === 'data') fn(Buffer.from(body)); if (ev === 'end') fn(); }, resume: () => {} };
  }
  _body(key) {
    if (key.startsWith('RAW::')) {
      const url = key.slice(5);
      const m = url.match(/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/([^/]+)\/(.+)$/);
      const blob = this.tree.blobs[m[2]];
      return blob.content;
    }
    // raw path form (ghRequest dials raw.githubusercontent.com with the
    // path /<repo>/<tag>/<file> — no scheme prefix)
    const raw = key.match(/^\/Dongwu259\/open_quake_sim\/([^/]+)\/(.+)$/);
    if (raw && !key.includes('/repos/') && !key.includes('/git/')) {
      const blob = this.tree.blobs[raw[2]];
      if (!blob) throw new Error('no such blob: ' + raw[2]);
      return blob.content;
    }
    if (key.includes('/tags?per_page=')) return JSON.stringify([{ name: this.tree.tag, commit: { sha: this.tree.tagSha } }]);
    if (key.includes('/git/tags/')) return JSON.stringify({ object: { type: 'commit', sha: this.tree.commitSha } });
    if (key.includes('/git/trees/')) return JSON.stringify({
      tree: Object.entries(this.tree.blobs).map(([p, b]) => ({ path: p, type: 'blob', sha: b.sha }))
    });
    throw new Error('unexpected fetch: ' + key);
  }
}

function makeRoot(blobs, statePaths) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-upd-'));
  for (const [p, b] of Object.entries(blobs)) {
    fs.mkdirSync(path.join(root, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), b.localContent != null ? b.localContent : b.content);
  }
  if (statePaths && statePaths.length) fs.writeFileSync(path.join(root, '.update-state.json'), JSON.stringify({ paths: Object.fromEntries(statePaths.map((p) => [p, 1])) }));
  return root;
}

const FAKE = {
  tag: 'v9.9.9', tagSha: 'tagsha123', commitSha: 'commitsha456',
  blobs: {
    'public/app.js': { sha: SU.gitBlobSha1(Buffer.from('v2 content')), content: 'v2 content' },
    'README.md': { sha: SU.gitBlobSha1(Buffer.from('v1 content\n')), content: 'v1 content\n' },
    'tools/new.js': { sha: SU.gitBlobSha1(Buffer.from('brand new\n')), content: 'brand new\n' },
    'settings.json': { sha: SU.gitBlobSha1(Buffer.from('remote secret')), content: 'remote secret' },
    // old.js deliberately ABSENT from the remote tree — the state file lists
    // it as previously synced, so the diff must report it as deleted
  },
};

test('orchestration — check reports the diff, apply is all-or-nothing, protected untouched', async () => {
  const root = makeRoot({
    'public/app.js': { localContent: 'v1 content' },
    'README.md': { localContent: 'v1 content\n' },
    'settings.json': { localContent: '{"server":"owned"}' },
    'old.js': { localContent: 'old body' },
  }, ['old.js', 'public/app.js', 'README.md', 'settings.json']);
  const fetcher = new FakeFetcher(FAKE);
  const opts = { root: root, fetcher: fetcher };

  const chk = await SU.updateCheck(opts);
  assert.equal(chk.ok, true);
  assert.equal(chk.tag, 'v9.9.9');
  assert.deepEqual(chk.changes.added, ['tools/new.js']);
  assert.deepEqual(chk.changes.modified, ['public/app.js']);
  assert.deepEqual(chk.changes.deleted, ['old.js']);
  assert.deepEqual(chk.changes.protected, ['settings.json'], 'protected never planned');

  const app = await SU.updateApply(opts);
  assert.equal(app.ok, true);
  assert.deepEqual(app.applied, ['tools/new.js', 'public/app.js'], 'plan = sorted(added) then sorted(modified)');
  assert.deepEqual(app.deleted, ['old.js']);
  // server-owned byte-unchanged
  assert.equal(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'), '{"server":"owned"}');
  // content swapped, deleted gone
  assert.equal(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), 'v2 content');
  assert.equal(fs.readFileSync(path.join(root, 'tools', 'new.js'), 'utf8'), 'brand new\n');
  assert.ok(!fs.existsSync(path.join(root, 'old.js')));
  // backup manifest + backup content
  const man = JSON.parse(fs.readFileSync(path.join(root, app.backupDir, 'manifest.json'), 'utf8'));
  assert.equal(man.replaced['public/app.js'], 'public/app.js');
  assert.equal(fs.readFileSync(path.join(root, app.backupDir, 'public', 'app.js'), 'utf8'), 'v1 content');
  // state file now carries the full tree — second check is a no-op
  const chk2 = await SU.updateCheck(opts);
  assert.equal(chk2.changes.added.length + chk2.changes.modified.length, 0);
  assert.deepEqual(chk2.changes.deleted, []);
});

test('orchestration — a corrupted download aborts before anything is written', async () => {
  const root = makeRoot({ 'public/app.js': { localContent: 'v1 content' } }, []);
  const corrupt = JSON.parse(JSON.stringify(FAKE));
  const origRespond = FakeFetcher.prototype._body;
  FakeFetcher.prototype._body = function (key) {
    const b = origRespond.call(this, key);
    return !key.startsWith('RAW::') && key.includes('public/app.js') ? b.slice(0, -2) : b; // corrupt (raw path form)
  };
  try {
    const app = await SU.updateApply({ root: root, fetcher: new FakeFetcher(corrupt) });
    assert.equal(app.ok, false);
    assert.match(app.error, /sha verification failed/);
    assert.equal(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), 'v1 content', 'nothing written');
    assert.ok(!fs.existsSync(path.join(root, '.update-state.json')), 'state not written');
  } finally {
    FakeFetcher.prototype._body = origRespond;
  }
});

test('orchestration — rollback restores replaced/deleted and removes added', async () => {
  const root = makeRoot({
    'public/app.js': { localContent: 'v1 content' },
    'old.js': { localContent: 'old body' },
  }, ['old.js', 'public/app.js']);
  const app = await SU.updateApply({ root: root, fetcher: new FakeFetcher(FAKE) });
  assert.equal(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), 'v2 content');
  const rb = await SU.updateRollback({ root: root });
  assert.equal(rb.ok, true);
  assert.ok(rb.restored.includes('public/app.js'));
  assert.ok(rb.restored.includes('old.js'));
  assert.ok(rb.restored.includes('tools/new.js'), 'added file removed on rollback');
  assert.equal(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), 'v1 content');
  assert.equal(fs.readFileSync(path.join(root, 'old.js'), 'utf8'), 'old body');
  assert.ok(!fs.existsSync(path.join(root, 'tools', 'new.js')));
});

test('orchestration — rollback with no backups fails honestly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-upd-'));
  const rb = await SU.updateRollback({ root: root });
  assert.equal(rb.ok, false);
  assert.match(rb.error, /no backup/);
});
