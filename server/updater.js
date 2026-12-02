#!/usr/bin/env node
'use strict';
// One update to the newest release, run on its own: the bridge starts it at a quiet moment
// (docs/design/auto-update.md). It moves the source folder to the release, builds and installs
// it, and records what happened in update.json. A failed or hung build changes nothing that
// works: install.sh replaces the app only after its build succeeds, and the folder goes back.
//
//   CIS_UPDATE_BUILD_MS     how long the build may take (default 10 minutes)
//   CIS_UPDATE_NO_VERIFY=1  skip the check that Safari answers afterwards (tests)

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { paths } = require('./lib/config.js');
const U = require('./lib/updates.js');

const BUILD_MS = Number(process.env.CIS_UPDATE_BUILD_MS) || 10 * 60 * 1000;
const LOCK_STALE_MS = 30 * 60 * 1000;
const home = paths().home;
const lockFile = path.join(home, 'update.lock');
const logFile = path.join(home, 'update.log');

function log(line) {
  try {
    const old = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean) : [];
    const next = old.concat(String(line).split('\n').filter(Boolean).map((l) => `${new Date().toISOString()} ${l}`)).slice(-200);
    fs.writeFileSync(logFile, next.join('\n') + '\n');
  } catch (e) { /* the log is best effort */ }
}

// The bridge takes the lock before starting this; run by hand, take it here. A lock left by
// a crashed run is taken over after half an hour.
function takeLock() {
  try {
    const held = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (held.pid !== process.ppid && held.pid !== process.pid && Date.now() - held.at < LOCK_STALE_MS) {
      try { process.kill(held.pid, 0); return false; } catch (e) { /* its owner is gone */ }
    }
  } catch (e) { /* no lock */ }
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
  return true;
}
const dropLock = () => { try { fs.unlinkSync(lockFile); } catch (e) { /* gone */ } };

// install.sh with no terminal, stopped (with everything it started) at the limit.
function build(src) {
  return new Promise((resolve) => {
    // A bridge started by the Claude desktop app has a bare PATH; install.sh runs `node` by name.
    const PATH = [path.dirname(process.execPath), process.env.PATH || '', '/usr/bin:/bin:/usr/sbin:/sbin'].filter(Boolean).join(':');
    const child = spawn(path.join(src, 'scripts', 'install.sh'), [], { cwd: src, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH, CLAUFARI_FROM_GET: '1' } });
    let out = '';
    const keep = (d) => { out = (out + d).slice(-20000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let late = false;
    const timer = setTimeout(() => { late = true; try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ } }, BUILD_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: String(e.message), late }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ ok: code === 0 && !late, out, late }); });
  });
}

// Safari answers the new copy: the same checks as `claufari doctor`, for up to two minutes.
async function safariAnswers() {
  if (process.env.CIS_UPDATE_NO_VERIFY === '1') return true;
  const doctor = require('./doctor.js');
  for (let t0 = Date.now(); Date.now() - t0 < 120000; await new Promise((r) => setTimeout(r, 10000))) {
    try { if (!(await doctor.diagnose()).some((c) => c.ok === false)) return true; } catch (e) { /* try again */ }
  }
  return false;
}

async function main() {
  if (!takeLock()) { log('another update is running'); return; }
  try {
    let src = '';
    try { src = fs.readFileSync(path.join(home, 'source'), 'utf8').trim(); } catch (e) { src = ''; }
    if (!src || !fs.existsSync(path.join(src, 'scripts', 'install.sh'))) { U.writeState({ skipped: 'source folder unknown' }); return; }
    if (!U.toolsReady()) { U.writeState({ checkedAt: Date.now(), skipped: U.NO_TOOLS }); log(U.NO_TOOLS); return; }
    if (!U.signedWithCertificate()) { U.writeState({ checkedAt: Date.now(), skipped: U.UNSIGNED }); log(U.UNSIGNED); return; }
    const tags = await U.releaseTags(src);
    if (!tags) { log('GitHub could not be reached'); return; }
    const tag = U.newestRelease(tags, U.installedVersion());
    U.writeState({ checkedAt: Date.now(), target: tag });
    if (!tag) { U.writeState({ skipped: null }); return; }
    const state = await U.folderState(src, tag);
    if (!state.ok) { U.writeState({ skipped: state.reason }); log(`left alone: ${state.reason}`); return; }
    const { from } = await U.moveTo(src, tag);
    log(`building ${tag}`);
    const built = await build(src);
    log(built.out);
    if (!built.ok) {
      await U.git(src, ['reset', '--quiet', '--keep', from]);
      const last = built.out.trim().split('\n').filter(Boolean).pop() || '';
      const message = built.late ? `the build of ${tag} took too long and was stopped` : `the build of ${tag} failed: ${last}`;
      U.writeState({ skipped: null, lastError: { at: Date.now(), message } });
      log(message);
      return;
    }
    const to = tag.replace(/^v/, '');
    U.writeState({ skipped: null, lastError: null, justUpdated: { from: U.installedVersion(), to, at: Date.now(), safariOk: true } });
    log(`installed ${to}`);
    const ok = await safariAnswers();
    if (!ok) { U.writeState({ justUpdated: Object.assign(U.readState().justUpdated || {}, { safariOk: false }) }); log('Safari did not answer after the update'); }
  } catch (e) {
    U.writeState({ lastError: { at: Date.now(), message: String((e && e.message) || e).slice(0, 300) } });
    log(String((e && e.stack) || e));
  } finally {
    dropLock();
  }
}

main().then(() => process.exit(0), () => process.exit(0));
