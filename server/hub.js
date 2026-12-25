#!/usr/bin/env node
'use strict';
// The bridge between Claude sessions and the Safari extension.
//
//   Claude session ── MCP server ──┐
//   Claude session ── MCP server ──┼─ unix socket ─► hub ◄─ WebSocket (127.0.0.1) ─ Safari extension
//
// One hub per user. MCP servers start it on demand; it exits by itself a while after
// the last one disconnects. The extension keeps trying to reach it and authenticates
// with a shared secret in both directions before any command is accepted.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { isMainThread, parentPort, Worker } = require('worker_threads');
const ws = require('./lib/ws.js');
const { VERSION, paths, ensureHome, readConfig, loadOrCreateConfig, hmac, safeEqual } = require('./lib/config.js');

const IDLE_EXIT_MS = Number(process.env.CIS_IDLE_EXIT_MS || 10 * 60 * 1000);
const EXTENSION_ORIGINS = /^(safari-web-extension|webkit-extension):\/\//;
const P = paths();

ensureHome();
const config = loadOrCreateConfig();

// Options the extension follows. The file is read again each time a Claude session connects,
// so an edit takes effect without restarting anything. Port and secret stay as loaded.
function currentSettings() {
  const fresh = readConfig() || config;
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length < 300).slice(0, 500) : []);
  // Just updated by itself: the extension says so once, in the pill.
  let updated = null;
  try { const j = require('./lib/updates.js').readState().justUpdated; if (j && j.to) updated = { to: String(j.to).slice(0, 20), safariOk: j.safariOk !== false }; } catch (e) { updated = null; }
  const settings = {
    keepAlive: fresh.keepAlive !== false,
    updated,
    keepWindows: !!fresh.keepWindows,
    // Sites Claude may act on without asking, and extra sites it may never open.
    // Real clicks through the Accessibility helper: off until the person switches them on.
    realClicks: fresh.realClicks === true,
    allowedSites: list(fresh.allowedSites),
    neverSites: list(fresh.neverSites),
  };
  if (Number.isFinite(fresh.approvalWaitMs)) settings.approvalWaitMs = fresh.approvalWaitMs;
  settings.heartbeatMs = heartbeatOf(fresh);
  // For the harness only: the extension answers the tab check as if Safari had hung.
  if (fresh.testStuckTabs === true) settings.testStuckTabs = true;
  return settings;
}

// How often an extension that pings does so (settable for tests). One silent for three rounds
// is closed, so it connects afresh: on 2026-11-28 a connection that had stalled looked open for
// four hours, and every call to Safari timed out until the bridge happened to restart.
function heartbeatOf(cfg) {
  const v = Number(cfg && cfg.heartbeatMs);
  return Number.isFinite(v) && v >= 100 && v <= 120000 ? v : 20000;
}

let logStream = null;
function log(...parts) {
  const line = new Date().toISOString() + ' ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n';
  try {
    if (!logStream) {
      try { if (fs.statSync(P.log).size > 1024 * 1024) fs.renameSync(P.log, P.log + '.1'); } catch (e) { /* no log yet */ }
      logStream = fs.createWriteStream(P.log, { flags: 'a', mode: 0o600 });
    }
    logStream.write(line);
  } catch (e) { /* logging must never take the hub down */ }
}

// ---------------------------------------------------------------- extension side

// Safari runs a separate copy of the extension in every profile where it is turned on, each
// with its own storage, windows and tab numbers. Every copy keeps one connection here, under
// a random name it keeps in its own storage. A copy that comes back under the same name
// (Safari reloaded it) replaces its earlier connection; copies with different names stay
// side by side. A copy from before 0.6 sends no name and counts as one old-style copy.
const copies = new Map(); // copy name -> { key, conn, origin, since, info }
// Which session has which Safari tabs, as last told by each copy. Kept only in memory and
// handed back when that same copy reconnects, so a reloaded extension can carry on. Never logged.
const records = new Map(); // copy name -> record
// A Claude session works in one copy for its whole life: its window is there, and its tab
// numbers mean something only in that copy. Another copy is another profile, with other
// sign-ins, so a session is moved only when its own copy is gone and it is told so.
const homes = new Map(); // Claude session id -> copy name
const HOME_WAIT_MS = 10000;
// Stop and Resume apply to every copy. The newest press wins, whichever profile it was in.
let stop = { on: false, at: 0 };
const STOP_FILE = path.join(P.home, 'quick-stop.json');
let nextRequest = 1;
const pending = new Map(); // hub request id -> { client, clientRequestId, timer, copy }
const copyWaiters = new Set();

const copyName = (v) => (typeof v === 'string' && /^[a-f0-9]{32}$/.test(v) ? v : 'legacy');

function liveCopies() {
  return Array.from(copies.values()).filter((c) => c.conn.open).sort((a, b) => a.since - b.since);
}

function extensionReady() { return liveCopies().length > 0; }

function isLive(key) { const c = copies.get(key); return !!(c && c.conn.open); }

// Resolves true as soon as test() holds, or false after ms.
function waitUntil(test, ms) {
  if (test()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const entry = { check: null };
    const timer = setTimeout(() => { copyWaiters.delete(entry); resolve(false); }, ms);
    entry.check = () => { if (!test()) return; clearTimeout(timer); copyWaiters.delete(entry); resolve(true); };
    copyWaiters.add(entry);
  });
}

function copiesChanged() {
  for (const w of [...copyWaiters]) w.check();
  sendProfileInfo();
}

// ---------------------------------------------------------------- the quick engine
//
// With CIS_QUICK=1 (Claufari's desktop extension sets it) Safari can be driven without the Safari
// extension: server/quick runs the same programs over Safari's remote control. To this bridge it
// is one more copy, named "quick". Safari's own extension goes first wherever there is one.
const QUICK = process.env.CIS_QUICK === '1';
const QUICK_KEY = 'quick';
const QUICK_ORIGIN = 'safari-web-extension://quick';
let quick = null; // its thread

function startQuick() {
  if (quick) return;
  lookForNewer().catch(() => {});
  if (!stop.on) { try { const kept = JSON.parse(fs.readFileSync(STOP_FILE, 'utf8')); if (kept.on === true && pressTime(kept.at) > stop.at) stop = { on: true, at: pressTime(kept.at) }; } catch (e) { /* none kept */ } }
  const thread = new Worker(path.join(__dirname, 'quick', 'engine.js'), { stdout: true, stderr: true });
  quick = thread;
  thread.on('message', (m) => {
    if (m && m.type === 'log') log('quick engine', m.text);
    if (m && m.type === 'refused') refused(m);
    if (m && m.type === 'missing') { if (m.what === '' && boxes) boxes.kill(); for (const done of asking.splice(0)) done(m.what); }
  });
  thread.on('error', (e) => log('quick engine failed', String(e && e.stack || e)));
  thread.on('exit', () => { if (quick === thread) { quick = null; if (boxes) boxes.kill(); for (const done of asking.splice(0)) done(null); } log('quick engine stopped'); });
  log('quick engine started');
}

// What the Mac or Safari does not allow yet. The calls that wait end with the reason. For the two
// boxes in Safari's settings a small window shows the person what to tick; it goes by itself once
// that is done, and "Not now" keeps it away for the chats that were waiting.
let boxes = null; // the process showing that window
const asking = []; // who waits to hear what is missing
const notNow = new WeakSet(); // chats

function missing() {
  if (!quick) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 1500);
    asking.push((what) => { clearTimeout(timer); resolve(what); });
    quick.postMessage({ type: 'missing' });
  });
}

// `tab` is where it was refused (null: a window could not be opened): only calls about that tab end,
// and those that work in a page without naming one (with one tab open there is no need to). Closing
// a tab goes on: that needs nothing from its page.
const about = (p, tab) => tab == null || (!NO_PAGE.test(p.tool) && (p.tabId == null || Number(p.tabId) === tab));
const NO_PAGE = /^(tabs_|safari_status$|select_browser$|switch_browser$|list_connected_browsers$)/;
function refused({ what, text, tab }) {
  const chats = Array.from(pending.values()).filter((p) => p.copy === QUICK_KEY && about(p, tab)).map((p) => p.client);
  const show = what === 'javascript' && chats.some((c) => !notNow.has(c));
  failPending(text + (show || (boxes && what === 'javascript') ? ' A small window on their Mac says the same, and closes by itself once both are ticked.' : ''), QUICK_KEY, tab);
  if (!show || boxes) return;
  const [command, ...args] = promptCommand(QUICK_KEY);
  let output = '';
  const child = spawn(command, [...args, '--boxes'], { stdio: ['ignore', 'pipe', 'ignore'] });
  boxes = child;
  const looking = setInterval(() => { if (quick) quick.postMessage({ type: 'missing' }); }, 1000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { output += d; });
  const over = () => { clearInterval(looking); if (boxes === child) boxes = null; };
  child.on('error', (e) => { over(); log('the window about the two boxes could not be shown', String(e)); });
  child.on('exit', () => { over(); if (/not-now/.test(output)) for (const c of chats) notNow.add(c); });
}

// Resolves once it has closed Claude's windows (unless the person wants them kept) and ended, or
// after ms.
function stopQuick(ms) {
  const thread = quick;
  if (!thread) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { thread.terminate(); resolve(); }, ms);
    thread.once('exit', () => { clearTimeout(timer); resolve(); });
    thread.postMessage({ type: 'stop', keepWindows: !!(readConfig() || config).keepWindows });
  });
}

// Safari's extension is here: the engine goes, but not in the middle of a call.
function handOver() {
  if (!quick || !liveCopies().some((c) => c.key !== QUICK_KEY)) return;
  if (Array.from(pending.values()).some((p) => p.copy === QUICK_KEY)) return;
  for (const [id, key] of homes) if (key === QUICK_KEY) homes.delete(id);
  stopQuick(5000);
}

// Waits for a copy to work with; without one, starts the quick engine where that is allowed.
async function copyReady(ms) {
  if (!QUICK || extensionReady()) return waitUntil(extensionReady, ms);
  // Where the extension has been used before, it gets a moment to connect.
  if (!quick && Object.keys(profiles.numbers).length && await waitUntil(extensionReady, 3000)) return true;
  startQuick();
  return waitUntil(extensionReady, Math.max(ms, 8000));
}

// ---------------------------------------------------------------- choosing the profile
//
// Safari tells an extension nothing about its profile's name, so the person names each copy
// from that profile's toolbar button, and can mark the one Claude starts in. Until named, a
// copy is "Profile 1", "Profile 2"... in the order the bridge first met them. Kept in a file
// of its own that only the bridge writes, so it never races the settings file.
const PROFILES_FILE = path.join(P.home, 'profiles.json');
const NAME_RE = /^[a-f0-9]{32}$/;
const cleanLabel = (v) => String(v || '').replace(/[\u0000-\u001f\u007f<>"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

function loadProfiles() {
  const empty = { default: null, labels: {}, numbers: {} };
  try {
    const d = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
    const out = { default: NAME_RE.test(String(d.default || '')) ? d.default : null, labels: {}, numbers: {} };
    for (const [k, v] of Object.entries(d.labels || {})) if (NAME_RE.test(k) && cleanLabel(v)) out.labels[k] = cleanLabel(v);
    for (const [k, v] of Object.entries(d.numbers || {})) if (NAME_RE.test(k) && Number.isInteger(v) && v > 0) out.numbers[k] = v;
    return out;
  } catch (e) { return empty; }
}

let profiles = loadProfiles();

function saveProfiles() {
  try {
    fs.writeFileSync(PROFILES_FILE + '.tmp', JSON.stringify(profiles, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(PROFILES_FILE + '.tmp', PROFILES_FILE);
  } catch (e) { log('could not save profile names', String(e)); }
}

function numberFor(key) {
  if (!NAME_RE.test(key)) return 0;
  if (!profiles.numbers[key]) {
    profiles.numbers[key] = Math.max(0, ...Object.values(profiles.numbers)) + 1;
    saveProfiles();
  }
  return profiles.numbers[key];
}

function profileName(key) {
  if (!NAME_RE.test(String(key))) return 'Safari';
  return profiles.labels[key] || `Profile ${numberFor(key)}`;
}

// Where a session that has not used Safari yet will start.
function startingCopy(clientId) {
  const live = liveCopies();
  if (!live.length) return null;
  // Last, the lowest profile number. The numbers are kept in profiles.json, so the choice does
  // not depend on which copy happened to reconnect first after a bridge restart.
  const rank = (c) => numberFor(c.key) || Infinity;
  return live.find((c) => recordNames(records.get(c.key), clientId))
    || live.find((c) => c.key === profiles.default)
    || live.slice().sort((a, b) => rank(a) - rank(b))[0];
}

// Each session's own server remembers its profile and says so again after a bridge restart,
// so a restart cannot move a session silently.
function setHome(clientId, key) {
  homes.set(clientId, key);
  for (const c of clients) if (c.id === clientId) sendClient(c, { type: 'home', copy: key });
}

// Sessions waiting for the person to pick a profile (switch_browser): ask id -> entry.
const asks = new Map();

function sendProfileInfo() {
  const live = liveCopies();
  const asking = Array.from(asks.values()).map((a) => ({ id: a.id, session: a.sessionName }));
  for (const copy of live) {
    sendTo(copy, { type: 'profile-info', count: live.length, name: profileName(copy.key), label: profiles.labels[copy.key] || '', isDefault: profiles.default === copy.key, asks: asking });
  }
}

function settleAsk(id, key) {
  const ask = asks.get(id);
  if (!ask) return;
  asks.delete(id);
  clearTimeout(ask.timer);
  ask.resolve(key || null);
  sendProfileInfo();
}

function profileList(clientId) {
  const mine = homes.get(clientId);
  const start = mine ? null : startingCopy(clientId);
  return liveCopies().map((c) => ({
    deviceId: c.key,
    name: profileName(c.key),
    inUse: c.key === mine,
    ...(start && c.key === start.key ? { startsHere: true } : {}),
    claudeStartsHere: profiles.default === c.key,
  }));
}

const PROFILE_TOOLS = new Set(['list_connected_browsers', 'select_browser', 'switch_browser']);

async function profileTool(client, msg) {
  const done = (textOut, isError) => sendClient(client, { type: 'result', id: msg.id, ok: true, result: { content: [{ type: 'text', text: textOut }], isError: !!isError } });
  if (!(await copyReady(Math.min(Number(msg.waitMs) || 0, 30000)))) {
    sendClient(client, { type: 'result', id: msg.id, ok: false, error: { code: 'not-connected', message: 'The Safari extension is not connected to the bridge.' } });
    return;
  }
  const args = msg.args || {};
  const live = liveCopies();
  const mine = homes.get(client.id);
  const start = startingCopy(client.id) || live[0];
  const here = mine && copies.get(mine) ? `This session works in "${profileName(mine)}".` : `This session has not used Safari yet; it will start in "${profileName(start && start.key)}".`;

  if (msg.tool === 'list_connected_browsers') {
    const list = profileList(client.id);
    done(`Safari profiles where Claufari is turned on. Each has its own sign-ins, tabs and site permissions; names are the ones the user gave them from the toolbar button. ${here}\n`
      + JSON.stringify({ browsers: list }, null, 1)
      + (list.length > 1 ? '\nTo work in another profile, call select_browser with its deviceId; to let the user pick in Safari, call switch_browser.' : ''));
    return;
  }

  if (msg.tool === 'select_browser') {
    const want = String(args.deviceId || '').trim();
    const named = live.filter((c) => profileName(c.key).toLowerCase() === want.toLowerCase());
    if (!live.some((c) => c.key === want) && named.length > 1) {
      // Two profiles with the same name are two sets of accounts: never guess between them.
      done(`${named.length} connected Safari profiles are called "${profileName(named[0].key)}". Ask the user which one, then call select_browser with its deviceId: ${named.map((c) => c.key).join(', ')}.`, true);
      return;
    }
    const copy = live.find((c) => c.key === want) || named[0];
    if (!copy) {
      done(`No connected Safari profile has the deviceId "${want.slice(0, 80)}". Connected: ${live.map((c) => `"${profileName(c.key)}" (${c.key})`).join(', ')}.`, true);
      return;
    }
    if (copy.key === mine) { done(`This session already works in "${profileName(copy.key)}".`); return; }
    setHome(client.id, copy.key);
    log('a session chose another profile', { profiles: live.length });
    done(`This session now works in Safari profile "${profileName(copy.key)}", with that profile's sign-ins. Call tabs_context to get tabs there: tab ids from the other profile do not apply here.`);
    return;
  }

  // switch_browser: the person picks, with a real click in the profile's own toolbar popup.
  if (live.length === 1) { done(`Claufari is on in only one Safari profile ("${profileName(live[0].key)}"), so there is nothing to pick. ${here}`); return; }
  const id = crypto.randomUUID();
  const picked = await new Promise((resolve) => {
    const timer = setTimeout(() => settleAsk(id, null), 120000);
    asks.set(id, { id, clientId: client.id, sessionName: String(client.name || 'Claude').slice(0, 60), resolve, timer });
    sendProfileInfo();
  });
  if (!picked || !copies.get(picked)) {
    done(`The user did not pick a Safari profile within 2 minutes. ${mine && copies.get(mine) ? `This session still works in "${profileName(mine)}".` : here}`);
    return;
  }
  setHome(client.id, picked);
  log('the person picked a profile for a session', { profiles: liveCopies().length });
  done(`The user picked Safari profile "${profileName(picked)}"; this session now works there, with that profile's sign-ins. Call tabs_context to get tabs there.`);
}

// Fails the requests waiting on one copy (or on all of them, without a name).
function failPending(reason, key, tab) {
  for (const [id, p] of pending) {
    if (key !== undefined && p.copy !== key) continue;
    if (!about(p, tab)) continue;
    clearTimeout(p.timer);
    sendClient(p.client, { type: 'result', id: p.clientRequestId, ok: false, error: { code: 'disconnected', message: reason } });
    pending.delete(id);
  }
}

// Whether a copy's record of open windows lists this session.
function recordNames(doc, clientId) {
  if (!doc) return false;
  try { const data = JSON.parse(doc); return Array.isArray(data.clients) && data.clients.some((c) => c && String(c.id) === clientId); } catch (e) { return false; }
}

// A time a copy reports, trusted only if it is not in the future (all on this Mac's clock).
function pressTime(v) {
  const t = Number(v);
  return Number.isFinite(t) && t > 0 && t <= Date.now() + 5000 ? t : 0;
}

function onExtensionConnection(conn, req) {
  const origin = req.headers.origin || '';
  const nonce = crypto.randomBytes(16).toString('hex');
  let authed = false;
  let key = null;
  const authTimer = setTimeout(() => { if (!authed) conn.close(4001, 'handshake timeout'); }, 5000);

  conn.send(JSON.stringify({ type: 'challenge', nonce, hubVersion: VERSION }));

  conn.on('message', (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }

    if (!authed) {
      if (msg.type !== 'hello' || !safeEqual(msg.proof || '', hmac(config.token, 'ext|' + nonce)) || typeof msg.nonce !== 'string') {
        log('extension handshake refused from', origin);
        conn.close(4003, 'bad proof');
        return;
      }
      authed = true;
      clearTimeout(authTimer);
      key = QUICK && origin === QUICK_ORIGIN ? QUICK_KEY : copyName(msg.profile);
      // This copy may have seen a Stop or Resume the bridge has not (the bridge restarted).
      const pressed = pressTime(msg.stoppedAt);
      const newerStop = pressed > stop.at;
      if (newerStop) stop = { on: !!msg.stopped, at: pressed };
      const old = copies.get(key);
      conn.send(JSON.stringify({ type: 'welcome', proof: hmac(config.token, 'hub|' + msg.nonce), hubVersion: VERSION, settings: currentSettings(), open: records.get(key) || '', stop, profiles: liveCopies().filter((c) => c !== old).length + 1, ticks: true }));
      if (old && old.conn !== conn) {
        log('this profile\'s extension reconnected; the new connection replaces its old one');
        copies.delete(key);
        failPending('The Safari extension reconnected; retry the action.', key);
        old.conn.close(4000, 'replaced');
      }
      const info = { version: msg.version, userAgent: msg.userAgent, browser: msg.browser };
      // heard: when this copy last sent anything. pings: it says it pings, so silence means trouble.
      copies.set(key, { key, conn, origin, since: Date.now(), info, heard: Date.now(), pings: msg.heartbeat === true, probe: msg.probe === true });
      log('extension connected', Object.assign({ profile: key.slice(0, 6), profiles: liveCopies().length }, info));
      if (newerStop) sendAll({ type: 'stop', stop }, conn);
      if (newerStop && QUICK) stopChanged(false);
      // Every copy hears about every session, so each can tidy up when one ends.
      for (const c of clients) sendTo(copies.get(key), { type: 'client-here', client: c.id, name: c.name, noRealClicks: !!c.noRealClicks });
      for (const id of lingering.keys()) sendTo(copies.get(key), { type: 'client-here', client: id });
      copiesChanged();
      handOver();
      return;
    }

    const self = copies.get(key);
    if (self && self.conn === conn) self.heard = Date.now();

    if (msg.type === 'updated-shown') {
      pickUpUpdate();
      try { require('./lib/updates.js').writeState({ justUpdated: null }); } catch (e) { /* best effort */ }
      return;
    }
    if (msg.type === 'response') {
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      // The first answer after updating itself tells the agent why tabs may have reloaded.
      // A doctor's check (the updater runs one) leaves it for Claude's next call.
      const notice = p.check ? null : updateNotice;
      if (!p.check) updateNotice = null;
      sendClient(p.client, { type: 'result', id: p.clientRequestId, ok: !!msg.ok, result: msg.result, error: msg.error, notice: notice || undefined });
      handOver();
    } else if (msg.type === 'approval-ask') {
      // The extension wants the person asked about a site. Preferably in the app's floating
      // panel (visible on the display in use, above other apps); if that cannot be shown the
      // extension falls back to a window in Safari.
      const said = (body) => { try { conn.send(JSON.stringify(Object.assign({ id: msg.id }, body))); } catch (e) { /* gone */ } };
      const command = promptCommand(key);
      if (!command.length) { said({ type: 'approval-shown', ok: false }); return; }
      let child;
      try { child = spawn(command[0], [...command.slice(1), '--approve', String(msg.host || '').slice(0, 200)], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { said({ type: 'approval-shown', ok: false }); return; }
      let output = '';
      let announced = false;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => { output += d; });
      child.on('error', () => { if (!announced) { announced = true; said({ type: 'approval-shown', ok: false }); } prompts.delete(msg.id); });
      child.on('spawn', () => { announced = true; prompts.set(msg.id, child); said({ type: 'approval-shown', ok: true }); });
      child.on('exit', () => {
        prompts.delete(msg.id);
        const choice = output.trim().split('\n').pop() || '';
        said({ type: 'approval-answer', choice: ['once', 'always', 'keep'].includes(choice) ? choice : 'none' });
      });
    } else if (msg.type === 'approval-cancel') {
      const child = prompts.get(msg.id);
      if (child) { prompts.delete(msg.id); try { child.kill(); } catch (e) { /* gone */ } }
    } else if (msg.type === 'ax') {
      // The extension asks for a real press of the element it has just marked.
      const answer = (r) => { try { conn.send(JSON.stringify({ type: 'ax-result', id: msg.id, ok: !!(r && r.ok), reason: (r && r.reason) || '', role: (r && r.role) || '' })); } catch (e) { /* gone */ } };
      if (!(readConfig() || config).realClicks) { answer({ ok: false, reason: 'switched-off' }); return; }
      axRequest({ op: 'act', action: 'press', marker: msg.marker, bounds: msg.bounds })
        .then(answer, (e) => answer({ ok: false, reason: (e && e.message) || 'helper-unavailable' }));
    } else if (msg.type === 'open-record') {
      records.set(key, typeof msg.doc === 'string' && msg.doc.length < 200000 ? msg.doc : '');
    } else if (msg.type === 'stop') {
      // The person pressed Stop or Resume in this profile: every other profile follows.
      const at = pressTime(msg.at) || Date.now();
      if (at >= stop.at) {
        stop = { on: !!msg.on, at };
        log(stop.on ? 'stopped by the person' : 'resumed by the person', { profiles: liveCopies().length });
        sendAll({ type: 'stop', stop }, conn);
        if (QUICK) stopChanged(key === QUICK_KEY);
      }
    } else if (msg.type === 'stop-ask') {
      if (key === QUICK_KEY && stop.on) askToGoOn();
    } else if (msg.type === 'profile-label') {
      // The person named this profile from its toolbar button.
      const label = cleanLabel(msg.label);
      if (NAME_RE.test(key)) {
        if (label) profiles.labels[key] = label; else delete profiles.labels[key];
        saveProfiles();
        sendProfileInfo();
      }
    } else if (msg.type === 'profile-default') {
      // "Claude starts here", ticked or unticked in this profile's toolbar button.
      if (NAME_RE.test(key)) {
        if (msg.on) profiles.default = key; else if (profiles.default === key) profiles.default = null;
        saveProfiles();
        sendProfileInfo();
      }
    } else if (msg.type === 'picked') {
      // The person answered a session's switch_browser from this profile's toolbar button.
      if (typeof msg.ask === 'string') settleAsk(msg.ask, key);
    } else if (msg.type === 'close-all') {
      // "Close everything Claude has open", pressed in this profile, closes it in the others too.
      sendAll({ type: 'close-all' }, conn);
    } else if (msg.type === 'event') {
      log('extension event', msg.name, msg.detail || '');
    } else if (msg.type === 'probe-result') {
      const waiter = probes.get(msg.id);
      if (waiter) { probes.delete(msg.id); waiter(msg.tabs ? 'ok' : 'stuck'); }
    } else if (msg.type === 'ping') {
      conn.send(JSON.stringify({ type: 'pong', t: msg.t }));
    }
  });

  conn.on('close', (code) => {
    clearTimeout(authTimer);
    const copy = key && copies.get(key);
    if (copy && copy.conn === conn) {
      copies.delete(key);
      log('extension disconnected', code, { profile: key.slice(0, 6), profiles: liveCopies().length });
      failPending('The Safari extension disconnected while the action was running.', key);
      copiesChanged();
    }
  });
}

// The heartbeat as the settings file has it now, looked up at most every two seconds.
let heartbeatSeen = { at: 0, ms: 20000 };
function heartbeatNow() {
  if (Date.now() - heartbeatSeen.at > 2000) heartbeatSeen = { at: Date.now(), ms: heartbeatOf(readConfig() || config) };
  return heartbeatSeen.ms;
}

// A copy that pings but has been silent for three rounds is dropped, so it connects afresh.
const silenceCheck = setInterval(() => {
  const limit = 3 * heartbeatNow();
  for (const copy of Array.from(copies.values())) {
    if (!copy.pings || Date.now() - copy.heard <= limit) continue;
    log('this profile\'s extension stopped answering; closing the connection so it connects afresh', { profile: copy.key.slice(0, 6), silentMs: Date.now() - copy.heard });
    copy.conn.terminate();
  }
}, 250);
if (silenceCheck.unref) silenceCheck.unref();

const STALLED = 'Safari\'s Claufari extension stopped answering the bridge. The connection was closed so the extension can connect again, but it has not come back yet. Try once more in a few seconds; if it is still so, tell the person: quitting and reopening Safari brings the extension back.';

function sendTo(copy, msg) {
  if (!copy || !copy.conn.open) return false;
  return copy.conn.send(JSON.stringify(msg));
}

function sendAll(msg, exceptConn) {
  for (const copy of liveCopies()) if (copy.conn !== exceptConn) sendTo(copy, msg);
}

// ---------------------------------------------------------------- the approval panel
//
// The Claufari app can show a small floating panel that asks the person about a site. This
// finds the app; settings can switch the panel off ("approvalPrompt": "safari").

const prompts = new Map(); // ask id -> the process showing the panel

// The program to run for it, as a list; empty when there is none. The quick start has no extension
// that could show a window in Safari, and may have no app: it brings a window of its own.
const PANEL = ['/usr/bin/osascript', '-l', 'JavaScript', path.join(__dirname, 'quick', 'panel.js')];
function promptCommand(key) {
  const fresh = readConfig() || config;
  if (fresh.approvalPrompt === 'safari' && key !== QUICK_KEY) return [];
  if (typeof fresh.promptCommandForTests === 'string' && fresh.promptCommandForTests) return [fresh.promptCommandForTests];
  if (key === QUICK_KEY) return PANEL;
  const inside = path.resolve(__dirname, '..', '..', '..');
  const apps = [inside.endsWith('.app') ? inside : '', process.env.CIS_APP || path.join(os.homedir(), 'Applications', 'Claufari.app')];
  for (const app of apps) {
    const binary = app && path.join(app, 'Contents', 'MacOS', 'Claufari');
    if (binary && fs.existsSync(binary)) return [binary];
  }
  return [];
}

// Stop in the quick start. There is no toolbar button to resume from, so a window asks: once by
// itself, and again when safari_status is called. Only the person can answer it. A Stop is kept in
// a file, because the engine ends with this bridge, and a new one must not start as if nothing
// had happened.
let goOn = null; // the process showing that window

function stopChanged(ask) {
  try { if (stop.on) fs.writeFileSync(STOP_FILE, JSON.stringify(stop), { mode: 0o600 }); else fs.rmSync(STOP_FILE, { force: true }); } catch (e) { log('could not keep the Stop', String(e)); }
  if (stop.on && ask) askToGoOn();
  if (!stop.on && goOn) goOn.kill(); // resumed another way
}

function askToGoOn() {
  if (goOn) return;
  const [command, ...args] = promptCommand(QUICK_KEY);
  let output = '';
  const child = spawn(command, [...args, '--stopped'], { stdio: ['ignore', 'pipe', 'ignore'] });
  goOn = child;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { output += d; });
  child.on('error', (e) => { goOn = null; log('the window for a Stop could not be shown', String(e)); });
  child.on('exit', () => {
    goOn = null;
    const word = output.trim().split('\n').pop();
    if (!stop.on || !['resume', 'resume-ask'].includes(word)) return;
    stop = { on: false, at: Math.max(Date.now(), stop.at + 1) };
    log('resumed by the person');
    sendAll({ type: 'stop', stop: { ...stop, askAgain: word === 'resume-ask' } });
    stopChanged();
  });
}

// ---------------------------------------------------------------- the Accessibility helper
//
// Real clicks are made by a separate small app that holds the Accessibility permission. The
// bridge is its only client: it connects on demand, both sides prove they hold the secret,
// and requests are passed through for the extension.

const ax = { socket: null, opening: null, pending: new Map(), next: 1, allowed: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function axOpen() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(P.ax);
    const mine = crypto.randomBytes(16).toString('hex');
    let buffer = '';
    let settled = false;
    const fail = (why) => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error(why)); } socket.destroy(); };
    const timer = setTimeout(() => fail('helper-timeout'), 3000);
    socket.setEncoding('utf8');
    socket.on('error', () => fail('helper-unavailable'));
    socket.on('close', () => {
      if (ax.socket === socket) {
        ax.socket = null;
        for (const done of ax.pending.values()) done({ ok: false, reason: 'helper-gone' });
        ax.pending.clear();
      }
      fail('helper-unavailable');
    });
    socket.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (msg.type === 'challenge') {
          socket.write(JSON.stringify({ type: 'hello', proof: hmac(config.token, 'axc|' + msg.nonce), nonce: mine }) + '\n');
        } else if (msg.type === 'welcome') {
          if (!safeEqual(msg.proof || '', hmac(config.token, 'axh|' + mine))) { fail('helper-failed-its-proof'); return; }
          settled = true;
          clearTimeout(timer);
          ax.socket = socket;
          ax.allowed = !!msg.allowed;
          log('helper connected', { allowed: ax.allowed });
          resolve();
        } else if (msg.type === 'refused') {
          fail('helper-refused');
        } else if (msg.type === 'result') {
          const done = ax.pending.get(msg.id);
          if (done) { ax.pending.delete(msg.id); done(msg); }
        }
      }
    });
  });
}

// Where the helper app is: inside the app this bridge runs from, else the installed app.
function helperApp() {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'Helpers', 'Claufari Helper.app'),
    path.join(process.env.CIS_APP || path.join(os.homedir(), 'Applications', 'Claufari.app'), 'Contents', 'Helpers', 'Claufari Helper.app'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function startHelper() {
  // Tests start a bare helper binary themselves or name one here.
  if (process.env.CIS_AX_HELPER) { spawn(process.env.CIS_AX_HELPER, [], { detached: true, stdio: 'ignore', env: process.env }).unref(); return true; }
  const app = helperApp();
  if (!app) return false;
  // Launched through macOS, not as a child of this process, so that the Accessibility
  // permission belongs to "Claufari Helper" and not to whatever started the bridge.
  execFile('/usr/bin/open', ['-g', '-j', '-a', app], () => {});
  return true;
}

async function axEnsure() {
  if (ax.socket) return;
  if (!ax.opening) {
    ax.opening = (async () => {
      try { await axOpen(); return; } catch (e) { /* not running yet */ }
      if (!startHelper()) throw new Error('helper-not-installed');
      for (let i = 0; i < 25; i++) {
        await sleep(160);
        try { await axOpen(); return; } catch (e) { /* still starting */ }
      }
      throw new Error('helper-unavailable');
    })().finally(() => { ax.opening = null; });
  }
  await ax.opening;
}

async function axRequest(body) {
  await axEnsure();
  return new Promise((resolve) => {
    const id = ax.next++;
    const timer = setTimeout(() => { ax.pending.delete(id); resolve({ ok: false, reason: 'helper-timeout' }); }, 6000);
    ax.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    ax.socket.write(JSON.stringify(Object.assign({}, body, { id })) + '\n');
  });
}

// ---------------------------------------------------------------- MCP client side

const clients = new Set();
// Sessions that asked to be kept for a while after disconnecting (the command-line client
// connects once per command): client id -> timer that finally reports them gone.
const lingering = new Map();
let idleTimer = null;

function armIdleExit() {
  clearTimeout(idleTimer);
  if (clients.size === 0 && lingering.size === 0) {
    idleTimer = setTimeout(() => { log('idle, exiting'); stopQuick(5000).then(() => shutdown(0)); }, IDLE_EXIT_MS);
    if (idleTimer.unref) idleTimer.unref();
  }
}

function sendClient(client, msg) {
  if (client.socket.destroyed) return;
  client.socket.write(JSON.stringify(msg) + '\n');
}

function statusSnapshot(client) {
  const live = liveCopies();
  const home = client && homes.has(client.id) ? copies.get(homes.get(client.id)) : null;
  const shown = home && home.conn.open ? home : live[0];
  return {
    hubVersion: VERSION,
    port: config.port,
    extensionConnected: live.length > 0,
    // No Safari extension: the quick engine does the work.
    quick: live.length > 0 && live.every((c) => c.key === QUICK_KEY),
    extension: shown ? { ...shown.info, origin: shown.origin.replace(/\/\/.*/, '://…'), connectedForMs: Date.now() - shown.since } : null,
    // How many Safari profiles have Claufari turned on and connected right now, by name.
    profiles: live.length,
    profileNames: live.map((c) => profileName(c.key) + (profiles.default === c.key ? ' (Claude starts here)' : '')),
    home: home && home.conn.open ? profileName(home.key) : '',
    clients: clients.size,
    pid: process.pid,
  };
}

const PROFILE_GONE = 'The Safari profile this session was working in is no longer connected to Claufari. '
  + 'This session now works in another Safari profile, which has its own sign-ins and its own tabs: '
  + 'tell the user, then call tabs_context to start again there.';

async function onClientMessage(client, msg) {
  if (msg.type === 'hello') {
    client.id = String(msg.clientId || client.id);
    client.name = String(msg.name || 'client');
    client.lingerMs = Math.min(Math.max(Number(msg.lingerMs) || 0, 0), 60 * 60 * 1000);
    client.noRealClicks = !!msg.noRealClicks;
    if (lingering.has(client.id)) { clearTimeout(lingering.get(client.id)); lingering.delete(client.id); }
    // The session's own server remembers the profile it works in, so after a bridge restart
    // it comes back to that profile instead of wherever a new session would start.
    const home = String(msg.home || '');
    if (!homes.has(client.id) && (NAME_RE.test(home) || home === 'legacy')) homes.set(client.id, home);
    sendClient(client, { type: 'hello-ok', status: statusSnapshot(client) });
    sendAll({ type: 'settings', settings: currentSettings() });
    sendAll({ type: 'client-here', client: client.id, name: client.name, noRealClicks: client.noRealClicks });
    return;
  }
  if (msg.type === 'status') {
    if (msg.waitMs) await copyReady(Math.min(Number(msg.waitMs) || 0, 30000));
    const snapshot = statusSnapshot(client);
    if (msg.probe && snapshot.extensionConnected) {
      const home = homes.get(client.id);
      const copy = (home && copies.get(home)) || startingCopy(client.id);
      snapshot.tabsAnswer = await probeCopy(copy);
      if (snapshot.tabsAnswer === 'stuck') snapshot.stuckHelp = stuckHelp(copy.key);
      if (snapshot.quick) { snapshot.missing = await missing(); snapshot.newer = newer; }
    }
    sendClient(client, { type: 'result', id: msg.id, ok: true, result: snapshot });
    return;
  }
  if (msg.type === 'call' && !msg.check) lastCommandAt = Date.now();
  if (msg.type === 'call' && PROFILE_TOOLS.has(msg.tool)) { await profileTool(client, msg); return; }
  if (msg.type === 'call') {
    const waitMs = Math.min(Number(msg.waitMs) || 0, 30000);
    const answer = (error) => sendClient(client, { type: 'result', id: msg.id, ok: false, error });
    const notConnected = () => answer({ code: 'not-connected', message: 'The Safari extension is not connected to the bridge.' });
    let key = homes.get(client.id);
    if ((key === 'legacy' || key === QUICK_KEY) && !isLive(key)) {
      // A copy from before profiles had names (0.5) comes back under its new name once Safari
      // loads the update. That is the same profile, not another one, so the session follows it
      // without waiting for a copy that will not return and without being told it moved. The
      // same goes for the quick engine, which is started again if there is still no extension.
      if (!(await copyReady(waitMs))) { notConnected(); return; }
      if (!isLive(key)) { key = startingCopy(client.id).key; setHome(client.id, key); }
    } else if (key && !isLive(key)) {
      // This session's copy is away; Safari reloading the extension takes a few seconds. When
      // another profile is connected, wait longer before giving up on this one.
      const back = await waitUntil(() => isLive(key), liveCopies().length ? Math.max(waitMs, HOME_WAIT_MS) : waitMs);
      if (!back) {
        const other = startingCopy(client.id);
        if (!other) { notConnected(); return; }
        setHome(client.id, other.key);
        log('a session moved to another profile; its own is gone');
        answer({ code: 'profile-gone', message: PROFILE_GONE });
        return;
      }
    } else if (!key) {
      if (!(await copyReady(waitMs))) { notConnected(); return; }
      // A session the bridge does not know yet works in the copy whose record says it has a
      // window there (the bridge restarted under it), otherwise in the profile the person
      // marked "Claude starts here", otherwise in the lowest-numbered one ("Profile 1").
      key = startingCopy(client.id).key;
      setHome(client.id, key);
    }
    // A copy that has gone quiet (a stalled connection) would leave this call waiting for
    // nothing: drop it now, and give the extension a moment to connect afresh.
    const quiet = copies.get(key);
    if (quiet && quiet.pings && Date.now() - quiet.heard > 2 * heartbeatNow()) {
      log('a call found this profile\'s extension silent; closing the connection so it connects afresh', { profile: key.slice(0, 6) });
      quiet.conn.terminate();
      const fresh = () => { const c = copies.get(key); return !!(c && c.conn !== quiet.conn && c.conn.open); };
      if (!(await waitUntil(fresh, Math.min(8000, Math.max(1500, 2 * heartbeatNow()))))) { answer({ code: 'stalled', message: STALLED }); return; }
    }
    const id = nextRequest++;
    const timeoutMs = Math.min(Math.max(Number(msg.timeoutMs) || 60000, 1000), 10 * 60 * 1000);
    const timer = setTimeout(async () => {
      pending.delete(id);
      // Say why, and whether to retry: ask the extension whether Safari still answers at all.
      const health = await probeCopy(copies.get(key));
      sendClient(client, { type: 'result', id: msg.id, ok: false, error: { code: 'timeout', cause: health, message: timeoutMessage(Math.round(timeoutMs / 1000), health, key) } });
    }, timeoutMs);
    pending.set(id, { tool: String(msg.tool), tabId: msg.args && msg.args.tabId, client, clientRequestId: msg.id, timer, copy: key, check: !!msg.check });
    sendTo(copies.get(key), { type: 'request', id, client: client.id, tool: msg.tool, args: msg.args || {} });
  }
}

// Asks one profile's extension whether Safari still answers its tab and window requests.
// 'ok', 'stuck' (the extension answers, Safari's tab requests hang) or 'silent' (no answer).
const probes = new Map();
let nextProbe = 1;
function probeCopy(copy, waitMs = 4500) {
  if (!copy || !copy.conn || !copy.conn.open) return Promise.resolve('silent');
  // An extension from before 0.8.1 does not know the check: do not wait for an answer that
  // will never come, and say so instead of blaming Safari.
  if (!knowsProbe(copy)) return Promise.resolve('old');
  const id = nextProbe++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { probes.delete(id); resolve('silent'); }, waitMs);
    probes.set(id, (v) => { clearTimeout(timer); resolve(v); });
    try { copy.conn.send(JSON.stringify({ type: 'probe', id })); } catch (e) { clearTimeout(timer); probes.delete(id); resolve('silent'); }
  });
}

// An extension from before 0.8.1 does not answer the check; it says so when it connects.
function knowsProbe(copy) { return copy.probe === true; }

const STUCK_TABS = 'Claufari\'s extension is connected, but Safari is not answering its tab and window requests (checked just now). This happens when Safari itself hangs; retrying will not help. Ask the person to quit and reopen Safari, then try again.';
// The quick start shares Safari with its own dialogs: while one is open, Safari answers nobody.
const STUCK_QUICK = 'Safari is not answering its tab and window requests (checked just now). Most likely it is showing a question the person has to answer first, for example whether they are sure, or for their password, after ticking a box in its settings. Tell the person to look at Safari and answer it, then try again. Only if there is none has Safari itself hung: then ask them to quit and reopen Safari.';
const stuckHelp = (key) => (key === QUICK_KEY ? STUCK_QUICK : STUCK_TABS);
function timeoutMessage(seconds, health, key) {
  const head = `Safari did not answer within ${seconds} s.`;
  if (health === 'stuck') return `${head} ${stuckHelp(key)} The action may or may not have happened: check before repeating it.`;
  if (health === 'ok') return `${head} Safari still answers other requests, so this page or action was just slow. It may still finish: read the page before repeating the action.`;
  if (health === 'old') return `${head} Safari is still running an older Claufari extension, which cannot say why. Quit and reopen Safari to load the new one; until then, read the page before repeating the action.`;
  return `${head} The extension did not answer a quick check either: Safari may be busy (heavy pages, little free memory) or hung. Wait a little and try once more; if it fails again, run claufari doctor.`;
}

function onClientConnection(socket) {
  const client = { socket, id: crypto.randomUUID(), name: 'client' };
  clients.add(client);
  armIdleExit();
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    if (!chunk.includes('\n')) return; // only a new piece can end a line: a big file is thousands of pieces
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      onClientMessage(client, msg).catch((e) => log('client message failed', String(e)));
    }
  });
  const gone = () => {
    if (!clients.delete(client)) return;
    for (const [id, p] of pending) if (p.client === client) { clearTimeout(p.timer); pending.delete(id); }
    // Another connection of the same session may still be open (two commands at once).
    const stillHere = Array.from(clients).some((c) => c.id === client.id);
    if (stillHere) { armIdleExit(); return; }
    if (client.lingerMs > 0) {
      clearTimeout(lingering.get(client.id));
      const timer = setTimeout(() => {
        lingering.delete(client.id);
        if (!Array.from(clients).some((c) => c.id === client.id)) { sendAll({ type: 'client-gone', client: client.id }); homes.delete(client.id); }
        armIdleExit();
      }, client.lingerMs);
      lingering.set(client.id, timer);
      return;
    }
    sendAll({ type: 'client-gone', client: client.id });
    homes.delete(client.id);
    for (const ask of Array.from(asks.values())) if (ask.clientId === client.id) settleAsk(ask.id, null);
    armIdleExit();
  };
  socket.on('close', gone);
  socket.on('error', gone);
}

// ---------------------------------------------------------------- startup

// True once this process holds the port, and with it the socket and pid files.
let owner = false;

// ---------------------------------------------------------------- updating by itself
// docs/design/auto-update.md: once a day, look for a newer release; when there is one and no
// command has come for a while, start the updater (server/updater.js) and step aside. The
// installer stops this bridge once the new files are in place.
const UPDATE_EVERY_MS = process.env.CIS_UPDATE_EVERY_MS != null ? Number(process.env.CIS_UPDATE_EVERY_MS) : 24 * 60 * 60 * 1000;
// Thirty minutes (decided 2 Dec 2026): five could fall inside a task while Claude waits for an answer.
const UPDATE_QUIET_MS = Number(process.env.CIS_UPDATE_QUIET_MS) || 30 * 60 * 1000;
const LOCK_STALE_MS = 30 * 60 * 1000;
let lastCommandAt = Date.now();
// The line for the agent's next result. The installer restarts the bridge before the updater
// records the update, so update.json is watched as well as read at start; each update once.
let updateNotice = null;
let noticeFor = null;
function pickUpUpdate() {
  let j = null;
  try { j = require('./lib/updates.js').readState().justUpdated; } catch (e) { j = null; }
  if (!j || !j.to || j.at === noticeFor) return false;
  noticeFor = j.at;
  updateNotice = `Claufari was updated to ${String(j.to).slice(0, 20)}.`;
  return true;
}
pickUpUpdate();
let updateTarget = null;
let updateBusy = false;
// After a check that found no network, the next try waits this long (git ls-remote can take 30 s).
const OFFLINE_RETRY_MS = 30 * 60 * 1000;
let offlineUntil = 0;

function updateLockHeld() {
  try {
    const held = JSON.parse(fs.readFileSync(path.join(P.home, 'update.lock'), 'utf8'));
    if (Date.now() - held.at >= LOCK_STALE_MS) return false;
    process.kill(held.pid, 0);
    return true;
  } catch (e) { return false; }
}

// The quick start does not update itself; safari_status names a newer release. Asked once a day.
let newer = '';
async function lookForNewer() {
  const U = require('./lib/updates.js');
  const known = U.readState();
  if ((readConfig() || config).autoUpdate === false) return;
  let tag = known.newest || '';
  if (!known.newestAt || Date.now() - known.newestAt >= UPDATE_EVERY_MS) {
    tag = await U.latestRelease();
    U.writeState({ newest: tag, newestAt: Date.now() });
  }
  newer = (U.newestRelease([tag], VERSION) || '').replace(/^v/, '');
}

async function maybeUpdate() {
  if (updateBusy || !owner) return;
  // Inside a session's own process there is no Node to start the updater with, and the
  // installer could not stop this bridge without stopping that session.
  if (!isMainThread) return;
  updateBusy = true;
  try {
    const U = require('./lib/updates.js');
    if (readConfig() && readConfig().autoUpdate === false) { U.writeState({ skipped: 'turned off' }); updateTarget = null; return; }
    if (!updateTarget) {
      if (updateLockHeld()) return; // an updater is working: look again once it is done
      const state = U.readState();
      if (state.checkedAt && Date.now() - state.checkedAt < UPDATE_EVERY_MS) return;
      let src = '';
      try { src = fs.readFileSync(path.join(P.home, 'source'), 'utf8').trim(); } catch (e) { src = ''; }
      if (!src) return;
      if (!U.toolsReady()) { U.writeState({ checkedAt: Date.now(), target: null, skipped: U.NO_TOOLS }); return; }
      if (Date.now() < offlineUntil) return;
      const tags = await U.releaseTags(src);
      // No network: not counted as a check, so it runs again within the hour, not every minute.
      if (!tags) { offlineUntil = Date.now() + OFFLINE_RETRY_MS; return; }
      const tag = U.newestRelease(tags, U.installedVersion());
      // Already installed by an earlier run (the new version takes over when this bridge stops).
      if (!tag || (state.justUpdated && 'v' + state.justUpdated.to === tag)) { U.writeState({ checkedAt: Date.now(), target: tag, skipped: null }); return; }
      const folder = await U.folderState(src, tag);
      if (!folder.ok) { U.writeState({ checkedAt: Date.now(), target: tag, skipped: folder.reason }); return; }
      updateTarget = tag;
      log('a newer release is out; updating once Claude is quiet', { tag, quietMinutes: Math.round(UPDATE_QUIET_MS / 60000) });
    }
    if (pending.size || Date.now() - lastCommandAt < UPDATE_QUIET_MS || updateLockHeld()) return;
    // A look that fell while an updater was working can have picked the release it was
    // installing: once that updater has recorded it, there is nothing left to do.
    const done = U.readState().justUpdated;
    if (done && 'v' + done.to === updateTarget) { updateTarget = null; return; }
    fs.writeFileSync(path.join(P.home, 'update.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    const child = spawn(process.execPath, [path.join(__dirname, 'updater.js')], { detached: true, stdio: 'ignore', env: process.env });
    child.unref();
    log('updater started', { tag: updateTarget, pid: child.pid });
    updateTarget = null;
  } catch (e) {
    log('update check failed', String(e && e.message || e));
  } finally {
    updateBusy = false;
  }
}

function shutdown(code) {
  // Only the bridge that owns these files may remove them. A second bridge that lost the
  // race at startup used to delete the running one's socket on its way out.
  if (owner) {
    try { fs.unlinkSync(P.socket); } catch (e) { /* already gone */ }
    try { fs.unlinkSync(P.pid); } catch (e) { /* already gone */ }
  }
  process.exit(code);
}

function start() {
  const tickKey = hmac(config.token, 'tick');
  const httpServer = http.createServer((req, res) => {
    // The extension's short waits (shortWait in background.js) end on this answer, sent when
    // the bridge's own timer says so. Safari sends the extension's requests without an Origin,
    // like a page's blind request, so the request carries a key made from the shared secret;
    // anything without it gets the same empty 404 as every other address.
    const tick = /^\/tick\?ms=(\d{1,4})&k=([a-f0-9]{64})$/.exec(req.url || '');
    if (tick && req.method === 'GET' && safeEqual(tick[2], tickKey)) {
      setTimeout(() => { res.writeHead(204, { 'cache-control': 'no-store' }); res.end(); }, Math.min(Number(tick[1]), 2000));
      return;
    }
    // Nothing else is served over plain HTTP; a web page probing the port learns nothing.
    res.writeHead(404, { 'content-length': 0 });
    res.end();
  });
  ws.attach(httpServer, {
    // Browsers always send Origin on WebSocket handshakes and pages cannot forge it, so
    // this keeps ordinary websites out before the secret is even checked.
    verify: (req) => req.url === '/bridge' && EXTENSION_ORIGINS.test(req.headers.origin || ''),
    onConnection: onExtensionConnection,
  });

  const unixServer = net.createServer(onClientConnection);
  unixServer.on('error', (e) => { log('unix socket error', String(e)); shutdown(1); });

  // Several sessions may start a bridge at the same instant. The port is the lock: only one
  // process can bind it, and only that one touches the socket file. The others leave quietly
  // and their sessions connect to the winner.
  httpServer.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && !owner) { process.exit(0); }
    log('cannot listen on port', config.port, String(e));
    console.error(`claufari hub: cannot listen on 127.0.0.1:${config.port}: ${e.message}`);
    shutdown(1);
  });
  httpServer.listen(config.port, '127.0.0.1', () => {
    owner = true;
    try { fs.unlinkSync(P.socket); } catch (e) { /* no stale socket */ }
    unixServer.listen(P.socket, () => {
      try { fs.chmodSync(P.socket, 0o600); } catch (e) { /* best effort */ }
      fs.writeFileSync(P.pid, String(process.pid));
      log('hub started', { pid: process.pid, port: config.port, version: VERSION });
      armIdleExit();
      maybeUpdate();
      setInterval(maybeUpdate, Math.min(60 * 1000, UPDATE_QUIET_MS));
      fs.watchFile(path.join(P.home, 'update.json'), { interval: 1000 }, () => {
        if (pickUpUpdate()) sendAll({ type: 'settings', settings: currentSettings() });
      });
    });
  });
}

// The bridge runs inside a session that is ending. If that was the only one, Claude's windows go
// too; otherwise another session starts the next bridge, which finds them again.
if (parentPort) {
  parentPort.on('message', async (msg) => {
    if (!msg || msg.type !== 'leaving') return;
    if (owner && !Array.from(clients).some((c) => c.id !== msg.clientId) && !lingering.size) await stopQuick(1200);
    shutdown(0);
  });
  parentPort.unref();
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (e) => { log('uncaught', String(e && e.stack || e)); });

start();
