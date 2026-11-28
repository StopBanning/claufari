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
  const settings = {
    keepAlive: fresh.keepAlive !== false,
    keepWindows: !!fresh.keepWindows,
    // Sites Claude may act on without asking, and extra sites it may never open.
    // Real clicks through the Accessibility helper: off until the person switches them on.
    realClicks: fresh.realClicks === true,
    allowedSites: list(fresh.allowedSites),
    neverSites: list(fresh.neverSites),
  };
  if (Number.isFinite(fresh.approvalWaitMs)) settings.approvalWaitMs = fresh.approvalWaitMs;
  return settings;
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

let extension = null; // { conn, info, since }
// Which session has which Safari tabs, as last told by the extension. Kept only in memory and
// handed back when the extension reconnects, so a reloaded extension can carry on. Never logged.
let openRecord = '';
let nextRequest = 1;
const pending = new Map(); // hub request id -> { client, clientRequestId, timer }
const extensionWaiters = new Set();

function extensionReady() { return !!(extension && extension.conn.open); }

function waitForExtension(ms) {
  if (extensionReady()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const entry = { resolve: null };
    const timer = setTimeout(() => { extensionWaiters.delete(entry); resolve(false); }, ms);
    entry.resolve = () => { clearTimeout(timer); extensionWaiters.delete(entry); resolve(true); };
    extensionWaiters.add(entry);
  });
}

function failPending(reason) {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    sendClient(p.client, { type: 'result', id: p.clientRequestId, ok: false, error: { code: 'disconnected', message: reason } });
    pending.delete(id);
  }
}

function onExtensionConnection(conn, req) {
  const origin = req.headers.origin || '';
  const nonce = crypto.randomBytes(16).toString('hex');
  let authed = false;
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
      conn.send(JSON.stringify({ type: 'welcome', proof: hmac(config.token, 'hub|' + msg.nonce), hubVersion: VERSION, settings: currentSettings(), open: openRecord }));
      if (extension && extension.conn !== conn) {
        log('a newer extension connection replaces the previous one');
        const old = extension.conn;
        extension = null;
        failPending('The Safari extension reconnected; retry the action.');
        old.close(4000, 'replaced');
      }
      extension = { conn, origin, since: Date.now(), info: { version: msg.version, userAgent: msg.userAgent, browser: msg.browser } };
      log('extension connected', extension.info);
      for (const w of [...extensionWaiters]) w.resolve();
      for (const c of clients) sendExtension({ type: 'client-here', client: c.id, name: c.name, noRealClicks: !!c.noRealClicks });
      for (const id of lingering.keys()) sendExtension({ type: 'client-here', client: id });
      return;
    }

    if (msg.type === 'response') {
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      sendClient(p.client, { type: 'result', id: p.clientRequestId, ok: !!msg.ok, result: msg.result, error: msg.error });
    } else if (msg.type === 'approval-ask') {
      // The extension wants the person asked about a site. Preferably in the app's floating
      // panel (visible on the display in use, above other apps); if that cannot be shown the
      // extension falls back to a window in Safari.
      const said = (body) => { try { conn.send(JSON.stringify(Object.assign({ id: msg.id }, body))); } catch (e) { /* gone */ } };
      const command = promptCommand();
      if (!command) { said({ type: 'approval-shown', ok: false }); return; }
      let child;
      try { child = spawn(command, ['--approve', String(msg.host || '').slice(0, 200)], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { said({ type: 'approval-shown', ok: false }); return; }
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
      axRequest({ op: 'act', action: msg.action, marker: msg.marker, bounds: msg.bounds, focus: typeof msg.focus === 'boolean' ? msg.focus : undefined, value: msg.value })
        .then(answer, (e) => answer({ ok: false, reason: (e && e.message) || 'helper-unavailable' }));
    } else if (msg.type === 'open-record') {
      openRecord = typeof msg.doc === 'string' && msg.doc.length < 200000 ? msg.doc : '';
    } else if (msg.type === 'event') {
      log('extension event', msg.name, msg.detail || '');
    } else if (msg.type === 'ping') {
      conn.send(JSON.stringify({ type: 'pong', t: msg.t }));
    }
  });

  conn.on('close', (code) => {
    clearTimeout(authTimer);
    if (extension && extension.conn === conn) {
      extension = null;
      log('extension disconnected', code);
      failPending('The Safari extension disconnected while the action was running.');
    }
  });
}

function sendExtension(msg) {
  if (!extensionReady()) return false;
  return extension.conn.send(JSON.stringify(msg));
}

// ---------------------------------------------------------------- the approval panel
//
// The Claufari app can show a small floating panel that asks the person about a site. This
// finds the app; settings can switch the panel off ("approvalPrompt": "safari").

const prompts = new Map(); // ask id -> the process showing the panel

function promptCommand() {
  const fresh = readConfig() || config;
  if (fresh.approvalPrompt === 'safari') return '';
  if (typeof fresh.promptCommandForTests === 'string' && fresh.promptCommandForTests) return fresh.promptCommandForTests;
  const inside = path.resolve(__dirname, '..', '..', '..');
  const apps = [inside.endsWith('.app') ? inside : '', process.env.CIS_APP || path.join(os.homedir(), 'Applications', 'Claufari.app')];
  for (const app of apps) {
    const binary = app && path.join(app, 'Contents', 'MacOS', 'Claufari');
    if (binary && fs.existsSync(binary)) return binary;
  }
  return '';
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
    idleTimer = setTimeout(() => { log('idle, exiting'); shutdown(0); }, IDLE_EXIT_MS);
    if (idleTimer.unref) idleTimer.unref();
  }
}

function sendClient(client, msg) {
  if (client.socket.destroyed) return;
  client.socket.write(JSON.stringify(msg) + '\n');
}

function statusSnapshot() {
  return {
    hubVersion: VERSION,
    port: config.port,
    extensionConnected: extensionReady(),
    extension: extension ? { ...extension.info, origin: extension.origin.replace(/\/\/.*/, '://…'), connectedForMs: Date.now() - extension.since } : null,
    clients: clients.size,
    pid: process.pid,
  };
}

async function onClientMessage(client, msg) {
  if (msg.type === 'hello') {
    client.id = String(msg.clientId || client.id);
    client.name = String(msg.name || 'client');
    client.lingerMs = Math.min(Math.max(Number(msg.lingerMs) || 0, 0), 60 * 60 * 1000);
    client.noRealClicks = !!msg.noRealClicks;
    if (lingering.has(client.id)) { clearTimeout(lingering.get(client.id)); lingering.delete(client.id); }
    sendClient(client, { type: 'hello-ok', status: statusSnapshot() });
    sendExtension({ type: 'settings', settings: currentSettings() });
    sendExtension({ type: 'client-here', client: client.id, name: client.name, noRealClicks: client.noRealClicks });
    return;
  }
  if (msg.type === 'status') {
    if (msg.waitMs) await waitForExtension(Math.min(Number(msg.waitMs) || 0, 30000));
    sendClient(client, { type: 'result', id: msg.id, ok: true, result: statusSnapshot() });
    return;
  }
  if (msg.type === 'call') {
    const ready = await waitForExtension(Math.min(Number(msg.waitMs) || 0, 30000));
    if (!ready) {
      sendClient(client, { type: 'result', id: msg.id, ok: false, error: { code: 'not-connected', message: 'The Safari extension is not connected to the bridge.' } });
      return;
    }
    const id = nextRequest++;
    const timeoutMs = Math.min(Math.max(Number(msg.timeoutMs) || 60000, 1000), 10 * 60 * 1000);
    const timer = setTimeout(() => {
      pending.delete(id);
      sendClient(client, { type: 'result', id: msg.id, ok: false, error: { code: 'timeout', message: `Safari did not answer within ${Math.round(timeoutMs / 1000)} s.` } });
    }, timeoutMs);
    pending.set(id, { client, clientRequestId: msg.id, timer });
    sendExtension({ type: 'request', id, client: client.id, tool: msg.tool, args: msg.args || {} });
  }
}

function onClientConnection(socket) {
  const client = { socket, id: crypto.randomUUID(), name: 'client' };
  clients.add(client);
  armIdleExit();
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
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
        if (!Array.from(clients).some((c) => c.id === client.id)) sendExtension({ type: 'client-gone', client: client.id });
        armIdleExit();
      }, client.lingerMs);
      lingering.set(client.id, timer);
      return;
    }
    sendExtension({ type: 'client-gone', client: client.id });
    armIdleExit();
  };
  socket.on('close', gone);
  socket.on('error', gone);
}

// ---------------------------------------------------------------- startup

// True once this process holds the port, and with it the socket and pid files.
let owner = false;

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
  const httpServer = http.createServer((req, res) => {
    // Nothing is served over plain HTTP; a web page probing the port learns nothing.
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
    });
  });
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (e) => { log('uncaught', String(e && e.stack || e)); });

start();
