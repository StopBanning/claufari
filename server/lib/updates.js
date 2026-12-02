'use strict';
// Releases, the state of the folder Claufari was built from, and what the last update did.
// Used by `claufari update`, the updater (server/updater.js) and the bridge.
//
// Releases are git tags vX.Y.Z: they are cut only for published releases, so the tip of
// main (merged but not released) is never installed this way.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { VERSION, paths } = require('./config.js');

// The version this copy runs. CIS_VERSION_OVERRIDE is for tests only.
const installedVersion = () => process.env.CIS_VERSION_OVERRIDE || VERSION;

function git(src, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile('git', ['-C', src, ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}

const parse = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// The highest vX.Y.Z above `version`, or null.
function newestRelease(tags, version) {
  const now = parse(version);
  let best = null;
  for (const tag of tags) {
    const v = parse(tag);
    if (!v || !/^v/.test(tag) || (now && compare(v, now) <= 0)) continue;
    if (!best || compare(v, parse(best)) > 0) best = tag;
  }
  return best;
}

// Release tags on the folder's origin; null when it cannot be reached.
async function releaseTags(src) {
  const r = await git(src, ['ls-remote', '--tags', '--refs', 'origin'], 30000);
  if (r.code !== 0) return null;
  return r.out.split('\n').map((l) => (l.split('\trefs/tags/')[1] || '').trim()).filter((t) => parse(t) && t.startsWith('v'));
}

// Whether the folder may be moved to `tag`: a plain download on main with nothing of its own.
async function folderState(src, tag) {
  if ((await git(src, ['rev-parse', '--is-inside-work-tree'])).code !== 0) return { ok: false, reason: 'not a git download' };
  const branch = (await git(src, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  if (branch !== 'main') return { ok: false, reason: `on branch ${branch}` };
  if ((await git(src, ['status', '--porcelain'])).out.trim()) return { ok: false, reason: 'changes of its own' };
  // A shallow download (the one-line install used to clone with --depth 1) lacks the history
  // that tells "behind the release" from "ahead of it".
  if ((await git(src, ['rev-parse', '--is-shallow-repository'])).out.trim() === 'true') {
    if ((await git(src, ['fetch', '--quiet', '--unshallow', '--tags', 'origin'], 120000)).code !== 0) return { ok: false, reason: 'could not be reached' };
  } else if ((await git(src, ['fetch', '--quiet', '--tags', 'origin'], 120000)).code !== 0) {
    return { ok: false, reason: 'could not be reached' };
  }
  if ((await git(src, ['merge-base', '--is-ancestor', 'HEAD', tag])).code !== 0) return { ok: false, reason: 'ahead of the release' };
  // A release tagged without its version bump would install, still report the old version,
  // and be installed again every day.
  const said = await git(src, ['show', `${tag}:server/lib/config.js`]);
  if (said.code === 0) {
    const m = /const VERSION = '([^']+)'/.exec(said.out);
    if (m && m[1] !== tag.replace(/^v/, '')) return { ok: false, reason: `the release ${tag} says it is ${m[1]}` };
  }
  return { ok: true };
}

// Moves main forward to `tag`. Returns the commit it was on, to go back to if the build fails.
async function moveTo(src, tag) {
  const from = (await git(src, ['rev-parse', 'HEAD'])).out.trim();
  const r = await git(src, ['merge', '--ff-only', '--quiet', tag]);
  if (r.code !== 0) throw new Error(`could not move to ${tag}: ${r.err.trim().split('\n').pop() || 'git merge failed'}`);
  return { from };
}

const stateFile = () => path.join(paths().home, 'update.json');
function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch (e) { return {}; }
}
function writeState(patch) {
  const next = Object.assign(readState(), patch);
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  fs.writeFileSync(stateFile() + '.tmp', JSON.stringify(next, null, 2));
  fs.renameSync(stateFile() + '.tmp', stateFile());
  return next;
}

module.exports = { installedVersion, newestRelease, releaseTags, folderState, moveTo, readState, writeState, git };
