'use strict';
// =====================================================================
//  server-update.js — v7.2 server self-update core (About 界面 A2).
//
//  Plans and applies a self-update from the public GitHub mirror at its
//  latest tag: diff the tag's git tree against the local deployment (git
//  blob sha1 per file — full-tree integrity without shipping a new
//  manifest), stage + verify every file, back up what gets replaced, then
//  atomically rename into place. Server-owned runtime state (settings /
//  users / keys / logs / recordings) is NEVER touched — the protected
//  list mirrors sync-client.py's DEFAULT_EXCLUDE server-owned subset, and
//  tests/admin-update.test.js asserts the two lists stay in sync.
//
//  Pure functions are exported for hermetic tests; the transport takes an
//  injectable fetcher (opts.fetcher) so tests run without network.
//
//  Server-side boundaries (documented, not accidental):
//    - apply never runs a partial update: EVERY file in the plan is
//      downloaded and hash-verified before the first rename happens;
//    - the first apply on a sync-client-deployed server has no
//      .update-state.json — the diff then reports added/modified only
//      (no deleted detection without a previous state), which is honest;
//    - server.js changes need a process restart to take effect (the
//      response says so) — the updater cannot restart itself safely.
// =====================================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UPDATE_REPO = process.env.UPDATE_GITHUB_REPO || 'Dongwu259/open_quake_sim';
const GH_API_HOST = 'api.github.com';
const GH_RAW_HOST = 'raw.githubusercontent.com';
// Optional pin (the dev machine needs it; a HK cloud server resolves GitHub
// cleanly — set GH_API_IP only when the DNS is poisoned).
const GH_API_IP = process.env.GH_API_IP || null;

// Server-owned runtime state + secrets — never overwritten, never deleted
// (paths are repo-relative, '/'; basename rules apply to any depth).
const PROTECTED_FILES = [
  'admin_password.txt', 'api_keys.json', 'counter.json', 'daily_visits.json',
  'expiry.json', 'ratelimit.json', 'settings.json', 'traffic.json',
  'users.json', 'webhooks.json', 'errors.json', 'iplogs.json',
  '.env', '.env.local',
];
// Deploy-model exclusions + local-only trees + updater bookkeeping: never
// synced even though the git tree carries them (tests/ ships in git but the
// deploy model never uploads it — same for .github workflows and the GSI
// build intermediates).
const PROTECTED_DIRS = [
  'recordings/', '.cache/', '.browser-test/', 'tests/', '.github/',
  'public/geojson/gsi/', 'tools/data/gsi-tiles/', '.update-backup/', '.update-staging/',
];
const PROTECTED_SUFFIX = ['.pem', '.key', '.log', '.pyc'];

function isProtectedPath(p) {
  const norm = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
  const base = norm.split('/').pop();
  if (PROTECTED_FILES.indexOf(norm) !== -1 || PROTECTED_FILES.indexOf(base) !== -1) return true;
  for (const d of PROTECTED_DIRS) if (norm.indexOf(d) === 0 || norm === d.replace(/\/$/, '')) return true;
  for (const s of PROTECTED_SUFFIX) if (base.endsWith(s)) return true;
  return false;
}

/** Git blob sha1 — the value the trees API reports for each entry. */
function gitBlobSha1(buf) {
  const header = Buffer.from('blob ' + buf.length + '\0');
  return crypto.createHash('sha1').update(Buffer.concat([header, buf])).digest('hex');
}

/**
 * Diff a remote tag tree against local + previous-state maps.
 *  remoteBlobs : [{path, sha}] from the trees API (type blob entries only)
 *  localMap    : Map path → git blob sha | null (null = absent locally)
 *  stateMap    : Map path → sha from .update-state.json (empty on first run)
 * Protected paths land in `protected` (reported, never planned).
 */
function diffTree(remoteBlobs, localMap, stateMap) {
  const out = { added: [], modified: [], deleted: [], protected: [], unchanged: 0 };
  const remoteSet = new Set();
  for (const e of remoteBlobs) {
    remoteSet.add(e.path);
    if (isProtectedPath(e.path)) { out.protected.push(e.path); continue; }
    const local = localMap.has(e.path) ? localMap.get(e.path) : null;
    if (local == null) out.added.push(e.path);
    else if (local !== e.sha) out.modified.push(e.path);
    else out.unchanged++;
  }
  if (stateMap && stateMap.size) {
    for (const p of stateMap.keys()) {
      if (!remoteSet.has(p) && !isProtectedPath(p)) out.deleted.push(p);
    }
  }
  out.added.sort(); out.modified.sort(); out.deleted.sort(); out.protected.sort();
  return out;
}

/** Every planned file must be present in `downloaded` with the tree sha. */
function verifyStaged(downloaded, expected) {
  // downloaded: Map path → Buffer; expected: Map path → sha
  const errors = [];
  for (const [p, sha] of expected.entries()) {
    const buf = downloaded.get(p);
    if (buf == null) { errors.push({ path: p, reason: 'missing download' }); continue; }
    if (gitBlobSha1(buf) !== sha) errors.push({ path: p, reason: 'sha mismatch' });
  }
  return { ok: errors.length === 0, errors: errors };
}

/**
 * Rollback plan from a backup manifest (see apply's manifest.json).
 *  manifest: { id, tag, replaced: {path: backupRel}, added: [path], deleted: {path: backupRel} }
 * Returns the restore actions: replaced/deleted write their stored content
 * back, added files get removed.
 */
function planRollback(manifest) {
  const actions = [];
  for (const [p, rel] of Object.entries(manifest.replaced || {})) actions.push({ op: 'restore', path: p, backupRel: rel });
  for (const [p, rel] of Object.entries(manifest.deleted || {})) actions.push({ op: 'restore', path: p, backupRel: rel });
  for (const p of manifest.added || []) actions.push({ op: 'remove', path: p });
  return actions;
}

// ---------------------------------------------------------------------
//  Transport (injectable for tests)
// ---------------------------------------------------------------------
function ghRequest(host, apiPath, opts) {
  const f = (opts && opts.fetcher) || require('https');
  return new Promise((resolve, reject) => {
    const req = f.request({
      host: (host === GH_API_HOST && GH_API_IP) ? GH_API_IP : host,
      servername: host,
      path: apiPath,
      method: 'GET',
      headers: { 'User-Agent': 'quake-sim-server-update', 'Accept': 'application/vnd.github+json', 'Host': host },
      timeout: 30000
    }, function (r) {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        ghRequestRedirect(r.headers.location, opts).then(resolve, reject);
        return;
      }
      let chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => {
        const body = Buffer.concat(chunks);
        if (r.statusCode !== 200) { reject(new Error('HTTP ' + r.statusCode + ' for ' + apiPath)); return; }
        resolve(body);
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.end();
  });
}
function ghRequestRedirect(url, opts) {
  const f = (opts && opts.fetcher) || require('https');
  return new Promise((resolve, reject) => {
    f.get(url, { headers: { 'User-Agent': 'quake-sim-server-update' }, timeout: 60000 }, function (r) {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        ghRequestRedirect(r.headers.location, opts).then(resolve, reject);
        return;
      }
      let chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => {
        const body = Buffer.concat(chunks);
        if (r.statusCode !== 200) { reject(new Error('HTTP ' + r.statusCode + ' for redirect target')); return; }
        resolve(body);
      });
    }).on('error', reject);
  });
}

async function fetchLatestTag(opts) {
  const tags = JSON.parse((await ghRequest(GH_API_HOST, '/repos/' + UPDATE_REPO + '/tags?per_page=10', opts)).toString('utf8'));
  if (!Array.isArray(tags) || !tags.length) throw new Error('no tags on the mirror');
  return { tag: tags[0].name, tagSha: tags[0].commit.sha };
}
async function fetchCommitShaForTag(tag, tagSha, opts) {
  // annotated tags need one dereference; lightweight tags report the commit
  const obj = JSON.parse((await ghRequest(GH_API_HOST, '/repos/' + UPDATE_REPO + '/git/tags/' + tagSha, opts)).toString('utf8'));
  if (obj && obj.object && obj.object.type === 'commit') return obj.object.sha;
  return tagSha;
}
async function fetchTree(commitSha, opts) {
  const tree = JSON.parse((await ghRequest(GH_API_HOST, '/repos/' + UPDATE_REPO + '/git/trees/' + commitSha + '?recursive=1', opts)).toString('utf8'));
  if (!tree || !Array.isArray(tree.tree)) throw new Error('bad tree payload');
  return tree.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, sha: e.sha }));
}
async function downloadRaw(tag, filePath, opts) {
  return ghRequest(GH_RAW_HOST, '/' + UPDATE_REPO + '/' + tag + '/' + filePath, opts);
}

// ---------------------------------------------------------------------
//  Orchestration (root = deployment root; opts.fetcher injectable)
// ---------------------------------------------------------------------
const STATE_FILE = '.update-state.json';

function readState(root) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8'));
    return new Map(Object.entries(j.paths || {}));
  } catch (_) { return new Map(); }
}

function writeState(root, tag, commitSha, paths) {
  const obj = { tag: tag, commitSha: commitSha, paths: {} };
  for (const p of paths) obj.paths[p] = 1;
  fs.writeFileSync(path.join(root, STATE_FILE), JSON.stringify(obj));
}

async function localBlobMap(root, blobs) {
  const localMap = new Map();
  for (const b of blobs) {
    try { localMap.set(b.path, gitBlobSha1(fs.readFileSync(path.join(root, b.path)))); }
    catch (_) { localMap.set(b.path, null); }
  }
  return localMap;
}

async function updateCheck(opts) {
  const root = opts.root;
  const { tag, tagSha } = await fetchLatestTag(opts);
  const commitSha = await fetchCommitShaForTag(tag, tagSha, opts);
  const blobs = await fetchTree(commitSha, opts);
  const localMap = await localBlobMap(root, blobs);
  const diff = diffTree(blobs, localMap, readState(root));
  return {
    ok: true, repo: UPDATE_REPO, tag: tag, commitSha: commitSha,
    changes: { added: diff.added, modified: diff.modified, deleted: diff.deleted, protected: diff.protected },
    unchanged: diff.unchanged
  };
}

function mkdirRec(dir) { fs.mkdirSync(dir, { recursive: true }); }

async function updateApply(opts) {
  const root = opts.root;
  const { tag, tagSha } = await fetchLatestTag(opts);
  const commitSha = await fetchCommitShaForTag(tag, tagSha, opts);
  const blobs = await fetchTree(commitSha, opts);
  const shaByPath = new Map(blobs.map((b) => [b.path, b.sha]));
  const localMap = await localBlobMap(root, blobs);
  const diff = diffTree(blobs, localMap, readState(root));
  const plan = diff.added.concat(diff.modified);
  if (!plan.length && !diff.deleted.length) {
    return { ok: true, nochange: true, applied: [], deleted: [], tag: tag };
  }
  // 1. download + verify EVERYTHING before the first touch (all-or-nothing)
  const downloaded = new Map();
  for (const p of plan) downloaded.set(p, await downloadRaw(tag, p, opts));
  const expected = new Map();
  for (const p of plan) expected.set(p, shaByPath.get(p));
  const v = verifyStaged(downloaded, expected);
  if (!v.ok) return { ok: false, error: 'sha verification failed — nothing written', errors: v.errors };
  // 2. backup what gets replaced/removed
  const id = 'update-' + Date.now();
  const backupDir = path.join(root, '.update-backup', id);
  const manifest = { id: id, tag: tag, replaced: {}, added: diff.added.slice(), deleted: {} };
  for (const p of diff.modified.concat(diff.deleted)) {
    try {
      const old = fs.readFileSync(path.join(root, p));
      mkdirRec(path.dirname(path.join(backupDir, p)));
      fs.writeFileSync(path.join(backupDir, p), old);
      manifest.replaced[p] = p;
    } catch (_) { /* absent already — nothing to back up */ }
  }
  mkdirRec(backupDir);
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  // 3. atomic per-file swap (temp write + rename)
  for (const p of plan) {
    const fp = path.join(root, p);
    mkdirRec(path.dirname(fp));
    const tmp = fp + '.update-tmp';
    fs.writeFileSync(tmp, downloaded.get(p));
    fs.renameSync(tmp, fp);
  }
  for (const p of diff.deleted) {
    try { fs.rmSync(path.join(root, p)); } catch (_) {}
  }
  // 4. record the synced state (full tag tree → future deleted detection)
  writeState(root, tag, commitSha, blobs.map((b) => b.path));
  return {
    ok: true, applied: plan, deleted: diff.deleted,
    backupDir: '.update-backup/' + id, tag: tag,
    note: 'server.js changes need a process restart to take effect'
  };
}

async function updateRollback(opts) {
  const root = opts.root;
  const bd = path.join(root, '.update-backup');
  let ids = [];
  try { ids = fs.readdirSync(bd).filter((d) => fs.existsSync(path.join(bd, d, 'manifest.json'))).sort(); } catch (_) {}
  if (!ids.length) return { ok: false, error: 'no backup to roll back to' };
  const latest = ids[ids.length - 1];
  const manifest = JSON.parse(fs.readFileSync(path.join(bd, latest, 'manifest.json'), 'utf8'));
  const restored = [];
  for (const a of planRollback(manifest)) {
    if (a.op === 'restore') {
      const src = path.join(bd, latest, a.backupRel);
      const dst = path.join(root, a.path);
      mkdirRec(path.dirname(dst));
      fs.copyFileSync(src, dst);
      restored.push(a.path);
    } else if (a.op === 'remove') {
      try { fs.rmSync(path.join(root, a.path)); restored.push(a.path); } catch (_) {}
    }
  }
  return { ok: true, restored: restored, from: '.update-backup/' + latest };
}

module.exports = {
  UPDATE_REPO: UPDATE_REPO,
  PROTECTED_FILES: PROTECTED_FILES,
  PROTECTED_DIRS: PROTECTED_DIRS,
  isProtectedPath: isProtectedPath,
  gitBlobSha1: gitBlobSha1,
  diffTree: diffTree,
  verifyStaged: verifyStaged,
  planRollback: planRollback,
  fetchLatestTag: fetchLatestTag,
  fetchCommitShaForTag: fetchCommitShaForTag,
  fetchTree: fetchTree,
  downloadRaw: downloadRaw,
  updateCheck: updateCheck,
  updateApply: updateApply,
  updateRollback: updateRollback,
};
