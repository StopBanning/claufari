#!/usr/bin/env node
'use strict';
// MCP server (stdio) for "Claufari". One process per Claude session.
// It owns no browser logic: it validates and forwards tool calls to the hub, which
// relays them to the Safari extension, and reads local files for uploads.

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const { VERSION, paths, ensureHome, readConfig } = require('./lib/config.js');
const os = require('os');
const { TOOLS, INSTRUCTIONS, CHROME_NAMES } = require('./lib/tools.js');
const untrusted = require('./lib/untrusted.js');
const pdf = require('./lib/pdf.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t) => ({ type: 'text', text: String(t) });
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const UPLOAD_PART_BYTES = 6 * 1024 * 1024; // a multiple of 3, so each piece's base64 stands alone
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const FROM_CHROME_NAME = Object.fromEntries(Object.entries(CHROME_NAMES).map(([ours, theirs]) => [theirs, ours]));
const USE_CHROME_NAMES = !!process.env.CIS_CHROME_NAMES;
// Tools that never change a page or the browser. Clients may use this to ask less often.
// Real clicks off for this session: CIS_NO_REAL_CLICKS=1, or a .claufari.json saying
// {"realClicks": false} in the folder the session runs in or any folder above it, so a project
// can keep them off without every command remembering the variable.
function noRealClicks() {
  if (process.env.CIS_NO_REAL_CLICKS) return process.env.CIS_NO_REAL_CLICKS !== '0';
  for (let dir = process.cwd(), i = 0; i < 30; i++) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.claufari.json'), 'utf8'));
      // Only an off switch counts: a file can keep real clicks off, never turn them back on
      // under a folder that switched them off.
      if (cfg && cfg.realClicks === false) return true;
    } catch (e) { /* none here, or not readable: look further up */ }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return false;
}

// tabs_context is not here: with createIfEmpty it opens a Safari window.
const ONLY_READS = new Set(['read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests', 'wait_for', 'safari_status', 'list_connected_browsers']);
const LISTED_TOOLS = USE_CHROME_NAMES ? TOOLS.map((t) => (CHROME_NAMES[t.name] ? { ...t, name: CHROME_NAMES[t.name] } : t)) : TOOLS;

// ---------------------------------------------------------------- hub connection

// The Claude app runs this server in its own Node, which cannot start another Node program
// (Electron's RunAsNode switch is off there), so the bridge has to run inside this process.
const BRIDGE_INSIDE = !!process.versions.electron || process.env.CIS_BRIDGE_INSIDE === '1';

class Hub {
  constructor() {
    this.socket = null;
    this.pending = new Map();
    this.nextId = 1;
    // The command-line client (server/cli.js) runs once per command, so it passes the same id
    // each time and asks the bridge to keep its Safari window for a while between commands.
    this.clientId = /^[\w.-]{1,80}$/.test(process.env.CIS_CLIENT_ID || '') ? process.env.CIS_CLIENT_ID : crypto.randomUUID();
    this.lingerMs = Math.min(Math.max(Number(process.env.CIS_LINGER_MS) || 0, 0), 60 * 60 * 1000);
    this.clientName = 'claude';
    this.connecting = null;
    this.spawned = false;
  }

  connect() {
    if (this.socket && !this.socket.destroyed) return Promise.resolve();
    if (!this.connecting) this.connecting = this._connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async _connect() {
    ensureHome();
    let lastError = null;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { await this._open(); return; } catch (e) { lastError = e; }
      if (attempt === 0 || attempt === 20) this._spawnHub();
      await sleep(120);
    }
    throw new Error('Could not start the Claufari bridge: ' + (lastError && lastError.message));
  }

  _spawnHub() {
    if (BRIDGE_INSIDE) { this._hubInside(); return; }
    const child = spawn(process.execPath, [path.join(__dirname, 'hub.js')], { detached: true, stdio: 'ignore', env: process.env });
    child.unref();
    this.spawned = true;
  }

  // The bridge on a thread of this process. It ends with this session; any other session then
  // finds it gone and starts the next one, as after a crash.
  _hubInside() {
    if (this.inside) return;
    const { Worker } = require('worker_threads');
    this.inside = new Worker(path.join(__dirname, 'hub.js'), { stdout: true, stderr: true });
    this.inside.on('error', () => { /* it writes its own log */ });
    this.inside.on('exit', () => { this.inside = null; });
    this.inside.unref();
    this.spawned = true;
  }

  // This session is ending: a bridge inside it gets a moment to close what Claude has open.
  leave() {
    this.leaving = true;
    const inside = this.inside;
    if (!inside) return Promise.resolve();
    return new Promise((resolve) => {
      setTimeout(resolve, 1500);
      inside.once('exit', resolve);
      inside.postMessage({ type: 'leaving', clientId: this.clientId });
    });
  }

  _open() {
    return new Promise((resolve, reject) => {
      const socket = net.connect(paths().socket);
      let buffer = '';
      let ready = false;
      socket.setEncoding('utf8');
      socket.once('error', (e) => { if (!ready) reject(e); });
      socket.on('connect', () => {
        // `home` is the Safari profile this session works in, as the bridge last said: after a
        // bridge restart it brings the session back to the same profile.
        socket.write(JSON.stringify({ type: 'hello', clientId: this.clientId, name: this.clientName, pid: process.pid, lingerMs: this.lingerMs, noRealClicks: noRealClicks(), home: this.home || '' }) + '\n');
      });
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
          if (msg.type === 'hello-ok') { ready = true; this.socket = socket; resolve(); continue; }
          if (msg.type === 'home' && typeof msg.copy === 'string') { this.home = msg.copy.slice(0, 64); continue; }
          if (msg.type === 'result') {
            const p = this.pending.get(msg.id);
            if (p) { this.pending.delete(msg.id); p(msg); }
          }
        }
      });
      socket.on('close', () => {
        if (this.socket === socket) this.socket = null;
        for (const [id, p] of this.pending) {
          this.pending.delete(id);
          p({ ok: false, error: { code: 'hub-gone', message: 'The bridge process went away; retry the action.' } });
        }
        if (!ready) reject(new Error('bridge closed the connection'));
        // The bridge was restarted under a live session (an update, a crash). Reconnect now
        // rather than at the next tool call, so the extension is told this session still
        // exists and keeps its window.
        else if (!this.leaving) setTimeout(() => { if (!this.leaving) this.connect().catch(() => {}); }, 800);
      });
    });
  }

  async request(msg) {
    await this.connect();
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.socket.write(JSON.stringify({ ...msg, id }) + '\n');
    });
  }
}

const hub = new Hub();

// ---------------------------------------------------------------- helpers

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout || '') }));
  });
}

async function safariRunning() {
  const r = await run(process.env.CIS_PGREP || '/usr/bin/pgrep', ['-x', 'Safari']);
  return r.ok && r.stdout.trim().length > 0;
}

let launchedSafari = false;
async function startSafariInBackground() {
  if (process.env.CIS_NO_LAUNCH || launchedSafari) return false;
  if (await safariRunning()) return false;
  launchedSafari = true;
  await run('/usr/bin/open', ['-g', '-a', 'Safari']);
  return true;
}

async function notConnectedHelp() {
  const running = await safariRunning();
  const cfg = readConfig();
  if (process.env.CIS_QUICK === '1') return `Claufari could not start its connection to Safari, so nothing was done. Tell the user; quitting and reopening Claude usually helps. (Log: ${paths().log})`;
  return [
    'Safari\'s "Claufari" extension is not connected, so nothing was done.',
    running ? 'Safari is running.' : 'Safari is not running (and could not be started automatically).',
    'What the user should check, in order:',
    '1. Safari > Settings > Extensions: "Claufari" is ticked.',
    '2. In that same pane, under the extension\'s website access, the sites you need are allowed (or "Always Allow on Every Website").',
    '3. If it is ticked and still not connecting: untick and tick it again, or quit and reopen Safari.',
    `(Bridge port ${cfg ? cfg.port : '?'}; log: ${paths().log})`,
    'Tell the user this; do not keep retrying.',
  ].join('\n');
}

function toolTimeout(name, args) {
  if (name === 'navigate') return 75000;
  if (name === 'javascript_tool') return 90000; // 40 s for the script, then time to stop one that runs on
  if (name === 'file_upload' || name === 'upload_image') return 90000;
  if (name === 'save_download') return 120000; // up to 30 s for the page, then up to 50 MB in pieces
  if (name === 'gif_creator') return 180000;
  if (name === 'computer' && args && args.action === 'screenshot' && (args.full_page || args.ref || args.target)) return 120000;
  if (name === 'switch_browser') return 130000; // waits up to 2 minutes for the person
  if (name === 'wait_for') return Math.min(Math.max(Number(args && args.timeout) || 10, 0.5), 30) * 1000 + 20000;
  return 60000;
}

function mimeFor(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.heic': 'image/heic', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
    '.html': 'text/html', '.xml': 'application/xml', '.zip': 'application/zip', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }[ext] || 'application/octet-stream';
}

// What file_upload was given, checked: inline data or files on this Mac. Only this process
// touches the disk. Each source is read in pieces later, so a big file is never held whole.
function uploadSources(args) {
  const sources = [];
  let total = 0;
  for (const f of Array.isArray(args.files) ? args.files : []) {
    if (!f || typeof f.data !== 'string' || typeof f.name !== 'string') throw new Error('Each entry in "files" needs "data" (base64) and "name".');
    const buf = Buffer.from(f.data, 'base64');
    total += buf.length;
    sources.push({ buf, size: buf.length, name: path.basename(f.name), mimeType: f.mimeType || mimeFor(f.name) });
  }
  for (const p of Array.isArray(args.paths) ? args.paths : []) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error(`"${p}" is not an absolute path.`);
    let stat;
    try { stat = fs.statSync(p); } catch (e) { throw new Error(`No such file: ${p}`); }
    if (!stat.isFile()) throw new Error(`Not a regular file: ${p}`);
    total += stat.size;
    sources.push({ path: p, size: stat.size, name: path.basename(p), mimeType: mimeFor(p) });
  }
  if (total > MAX_UPLOAD_BYTES) throw new Error(`These files come to ${(total / 1048576).toFixed(1)} MB, over the ${MAX_UPLOAD_BYTES / 1048576} MB upload limit.`);
  if (!sources.length) throw new Error('Give at least one file in "paths" (absolute paths) or "files".');
  return sources;
}

function readPiece(source, fd, offset) {
  const len = Math.min(UPLOAD_PART_BYTES, source.size - offset);
  if (source.buf) return source.buf.subarray(offset, offset + len);
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = fs.readSync(fd, buf, got, len - got, offset + got);
    if (!n) throw new Error(`${source.name} got shorter while it was being sent.`);
    got += n;
  }
  return buf;
}

// file_upload in steps, so no single message carries a whole big file: the extension finds
// the target, takes each file a few MB at a time, then hands the files to the page.
async function stagedUpload(args) {
  let sources;
  try { sources = uploadSources(args); } catch (e) { return { content: [text(e.message)], isError: true }; }
  const { paths: _p, files: _f, ...where } = args;
  const begin = await ask('file_upload', { ...where, staged: { step: 'begin' } });
  const token = begin.ok && begin.result && begin.result.upload && begin.result.upload.token;
  if (!token) return present('file_upload', where, begin);
  const ids = [];
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    const id = `u${Date.now().toString(36)}_${i}`;
    ids.push(id);
    let fd = null;
    try {
      if (source.path) fd = fs.openSync(source.path, 'r');
      for (let offset = 0; offset < source.size || offset === 0; offset += UPLOAD_PART_BYTES) {
        const data = source.size ? readPiece(source, fd, offset).toString('base64') : '';
        const r = await ask('file_upload', { tabId: args.tabId, staged: { step: 'part', token, id, name: source.name, mimeType: source.mimeType, data } });
        if (!r.ok || (r.result && r.result.isError)) return present('file_upload', where, r);
        if (!source.size) break;
      }
    } catch (e) {
      return { content: [text(`Could not read ${source.name}: ${e.message}`)], isError: true };
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch (e) { /* already closed */ }
    }
  }
  return present('file_upload', where, await ask('file_upload', { tabId: args.tabId, staged: { step: 'commit', token, ids } }));
}

// ---------------------------------------------------------------- tools

async function forward(name, args) {
  return present(name, args, await ask(name, args));
}

// Calls that change nothing, so asking again after a dropped connection is harmless.
// tabs_context too: asked again, it finds the window the first call opened and opens none.
const safeToRepeat = (name, args) => ONLY_READS.has(name) || name === 'tabs_context' || (name === 'computer' && ['screenshot', 'zoom', 'wait'].includes(String((args && args.action) || '')));

// Sends one tool call to the extension, starting Safari if it is not running.
async function ask(name, args) {
  const msg = { type: 'call', tool: name, args, waitMs: 3500, timeoutMs: toolTimeout(name, args) };
  // `claufari doctor` (also run by the updater) is a check, not Claude at work.
  if (process.env.CIS_CHECK === '1') msg.check = true;
  let res = await hub.request(msg);
  if (!res.ok && res.error && res.error.code === 'not-connected') {
    const started = await startSafariInBackground();
    res = await hub.request({ ...msg, waitMs: started ? 25000 : 6000 });
  }
  if (!res.ok && res.error && res.error.code === 'hub-gone') {
    // A call that only reads is asked again. An action is not: the extension may have done it
    // before the bridge went away, and doing it twice could send or buy something twice.
    if (!safeToRepeat(name, args)) {
      return { ok: false, error: { code: 'hub-gone', message: 'The bridge restarted while this action was under way, so it may already have happened. Read the page to see whether it did before trying it again.' } };
    }
    res = await hub.request(msg);
  }
  return res;
}

// Turns the extension's answer into what the MCP client gets.
async function present(name, args, res) {
  if (!res.ok) {
    const code = res.error && res.error.code;
    const message = code === 'not-connected' ? await notConnectedHelp() : (res.error && res.error.message) || 'Safari reported an error.';
    // An error that quotes the page (names on it, what it announced, what a script threw) is page text too.
    const fromPage = !!(res.error && res.error.fromPage) && !untrusted.PLAIN_TOOLS.has(name);
    return { content: [text(fromPage ? untrusted.wrap(message) : message)], isError: true };
  }
  const result = res.result || {};
  let content = Array.isArray(result.content) && result.content.length ? result.content.slice() : [text('Done.')];
  // What a page says is data, and is labelled so.
  if (!result.isError && !untrusted.PLAIN_TOOLS.has(name)) {
    content = content.map((c) => (c && c.type === 'text' ? text(untrusted.wrap(c.text)) : c));
  }
  if (result.pdf && !result.isError) {
    const read = await readPdf(result.pdf, args);
    content = [text(untrusted.wrap(String(result.pdf.head || '') + '\n' + read.text))];
    if (read.isError) return { content, isError: true };
  }
  if (res.notice) content.unshift(text(String(res.notice).slice(0, 200)));
  // Files the extension produced (a recording, for instance) are written here, on the Mac.
  for (const file of Array.isArray(result.files) ? result.files : []) {
    try {
      content.push(text('Saved to ' + saveFile(file, args.path)));
    } catch (e) {
      return { content: content.concat([text('Could not save the file: ' + e.message)]), isError: true };
    }
  }
  return { content, isError: !!result.isError };
}

// A PDF the extension fetched from a page (get_page_text): read on the Mac, laid out by page.
async function readPdf(file, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claufari-pdf-'));
  const target = path.join(dir, 'document.pdf');
  try {
    fs.writeFileSync(target, Buffer.from(String(file.data || ''), 'base64'), { mode: 0o600 });
    const { pages } = await pdf.extractPdf(target);
    const r = pdf.formatPages(pages, { maxChars: args.max_chars, from: args.from, offset: args.offset });
    const about = `PDF: ${file.src} (${pages.length} page${pages.length === 1 ? '' : 's'}, read on this Mac)`;
    const own = file.pageText ? `\nThe page around it says: ${file.pageText}` : '';
    if (r.notFound) return { text: `${about}${own}\n\n"${r.notFound}" is not in the PDF's text (${r.total} characters). Try a shorter phrase.` };
    const where = r.start > 0 ? `From character ${r.start} of ${r.total}\n` : '';
    const cut = r.truncated ? `\n\n[cut at the character limit, at character ${r.end} of ${r.total}: continue with offset ${r.end}, raise max_chars, or start elsewhere with from]` : '';
    return { text: `${about}${own}\n${where}\n${r.text}${cut}` };
  } catch (e) {
    return { text: `This page shows a PDF (${file.src}), but its text could not be read: ${e.message} Take a screenshot to see it.`, isError: true };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function saveFile(file, folder) {
  // A picture made for Claude to look at goes to a private temporary folder unless a folder was given.
  if (file.temp && !(typeof folder === 'string' && folder.trim())) {
    const dir = path.join(os.tmpdir(), 'claufari');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, path.basename(String(file.name || 'file')));
    fs.writeFileSync(target, Buffer.from(String(file.data || ''), 'base64'), { mode: 0o600 });
    return target;
  }
  let dir = typeof folder === 'string' && folder.trim() ? folder.trim() : path.join(os.homedir(), 'Downloads');
  if (dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(2));
  if (!path.isAbsolute(dir)) throw new Error(`"${folder}" is not an absolute folder path.`);
  fs.mkdirSync(dir, { recursive: true });
  // A name from a page (save_download) is the page's choice: no folders, hidden names or control characters.
  const base = path.basename(String(file.name || 'file')).replace(/[\u0000-\u001f\u007f:]/g, '').replace(/^[.\s]+/, '').trim() || 'file';
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let target = path.join(dir, base);
  for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${stem}-${n}${ext}`);
  fs.writeFileSync(target, Buffer.from(String(file.data || ''), 'base64'), { flag: 'wx' });
  if (file.download) quarantine(target);
  return target;
}

// A file from the web is marked as Safari marks its downloads, so macOS asks before it opens
// anything that runs (an app, a script, an installer).
function quarantine(target) {
  const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};Claufari;`;
  try {
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, target], { stdio: 'ignore' });
  } catch (e) { /* the file is saved; macOS just will not ask first */ }
}

async function status() {
  let res = await hub.request({ type: 'status', waitMs: 2500 });
  let snapshot = res.result || {};
  if (!snapshot.extensionConnected) {
    const started = await startSafariInBackground();
    // With Safari open, the extension tries to reconnect every 4 seconds at most, so a bridge that
    // has only just started may still be without it. Wait as long as any other tool would.
    const waitMs = started ? 25000 : (await safariRunning()) ? 7000 : 0;
    if (waitMs) { res = await hub.request({ type: 'status', waitMs }); snapshot = res.result || {}; }
  }
  if (!snapshot.extensionConnected) return { content: [text(await notConnectedHelp())], isError: true };
  // Ask first whether Safari answers the extension's tab requests at all, so a hung Safari is
  // named in seconds instead of after a minute of waiting.
  const checked = (await hub.request({ type: 'status', probe: true })).result || {};
  const stuck = checked.tabsAnswer === 'stuck' ? checked.stuckHelp : '';
  const probe = stuck ? { content: [text(stuck)], isError: true } : await forward('safari_status', {});
  const head = snapshot.quick
    ? `Connected through the quick start (Claufari ${snapshot.hubVersion}, without Safari's extension). ${snapshot.clients} Claude session(s) attached.`
      + (checked.missing === 'javascript' ? '\nNOT READY: two boxes in Safari\'s settings (Command-comma) are not both ticked: Advanced > "Show features for web developers", then Developer > "Allow JavaScript from Apple Events". Safari then asks whether they are sure, and for their password or Touch ID. Tell the person.'
        : checked.missing === 'automation' ? '\nNOT READY: macOS does not let Claude control Safari: System Settings > Privacy & Security > Automation, click the small arrow beside the app Claude runs in, and turn on Safari. Tell the person.' : '')
      + (checked.newer ? `\nA newer Claufari (${checked.newer}) is out. The quick start does not update itself; mention it once: https://github.com/StopBanning/claufari/releases/latest` : '')
    : `Connected. Bridge ${snapshot.hubVersion} on 127.0.0.1:${snapshot.port}; extension ${snapshot.extension && snapshot.extension.version}; ${snapshot.clients} Claude session(s) attached.`
    + (snapshot.profiles > 1 ? ` Claufari is on in ${snapshot.profiles} Safari profiles: ${(snapshot.profileNames || []).join(', ')}. ${snapshot.home ? `This session works in "${snapshot.home}"` : 'This session has not used Safari yet'}; each profile has its own sign-ins and tabs (list_connected_browsers, select_browser).` : '');
  return { content: [text(head), ...probe.content], isError: probe.isError };
}

// Options a tool does not have were ignored without a word, so a result looked as if they had
// worked ("fullPage": true gave a plain screenshot). Say so; a typo shows up the same way.
// action_summary is Claude in Chrome's own field and harmless here.
const TOLERATED = new Set(['action_summary']);
function unknownOptions(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  const known = tool && tool.inputSchema && tool.inputSchema.properties;
  if (!known) return '';
  const extra = Object.keys(args).filter((k) => !(k in known) && !TOLERATED.has(k));
  return extra.length ? `Not understood and ignored: ${extra.map((k) => JSON.stringify(k)).join(', ')}. ${name} takes ${Object.keys(known).join(', ')}.` : '';
}

async function callTool(name, rawArgs, depth = 0) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  if (FROM_CHROME_NAME[name]) name = FROM_CHROME_NAME[name];
  if (!TOOL_NAMES.has(name)) return { content: [text(`Unknown tool "${name}". Available: ${[...TOOL_NAMES].join(', ')}.`)], isError: true };
  const ignored = name === 'browser_batch' ? '' : unknownOptions(name, args);
  if (ignored) {
    const r = await runTool(name, args, depth);
    return Object.assign({}, r, { content: (r.content || []).concat([text(ignored)]) });
  }
  return runTool(name, args, depth);
}

async function runTool(name, args, depth) {

  if (name === 'safari_status') return args.trace ? forward('safari_status', { trace: true }) : status();

  if (name === 'browser_batch') {
    if (depth > 0) return { content: [text('browser_batch cannot be nested.')], isError: true };
    const actions = Array.isArray(args.actions) ? args.actions : [];
    if (!actions.length) return { content: [text('browser_batch needs a non-empty "actions" list.')], isError: true };
    const content = [];
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i] || {};
      const label = `[${i + 1}/${actions.length}] ${a.name}${a.input && a.input.action ? ' ' + a.input.action : ''}`;
      const r = await callTool(String(a.name), a.input, depth + 1);
      content.push(text(label + (r.isError ? ' — failed:' : ':')), ...r.content);
      if (r.isError) {
        if (i < actions.length - 1) content.push(text(`Stopped: ${actions.length - 1 - i} later action(s) were not run.`));
        return { content, isError: true };
      }
    }
    return { content };
  }

  if (name === 'computer' && args.action === 'wait') {
    // 0 means no wait; only a missing or unreadable duration means the default second.
    const asked = Number(args.duration);
    const seconds = Math.min(Math.max(Number.isFinite(asked) && args.duration !== '' && args.duration !== null ? asked : 1, 0), 10);
    await sleep(seconds * 1000);
    return { content: [text(`Waited ${seconds} s.`)] };
  }

  if (name === 'file_upload') return stagedUpload(args);

  return forward(name, args);
}

// ---------------------------------------------------------------- MCP over stdio

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

// Tool calls run one at a time: actions on a page are order-sensitive.
let queue = Promise.resolve();

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  const reply = (result) => { if (isRequest) send({ jsonrpc: '2.0', id, result }); };
  const fail = (code, message) => { if (isRequest) send({ jsonrpc: '2.0', id, error: { code, message } }); };

  switch (method) {
    case 'initialize': {
      // A version from the oldest this server speaks on is agreed to as asked (newer ones are
      // compatible for what it uses); anything else gets the version this server is written for.
      const asked = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const requested = /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked >= '2024-11-05' ? asked : '2025-06-18';
      if (params && params.clientInfo && params.clientInfo.name) hub.clientName = String(params.clientInfo.name).slice(0, 60);
      reply({
        protocolVersion: requested,
        capabilities: { tools: {} },
        serverInfo: { name: 'claufari', title: 'Claufari', version: VERSION },
        instructions: INSTRUCTIONS,
      });
      // Warm the bridge up so the extension is usually connected before the first tool call.
      hub.connect().catch(() => {});
      return;
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: LISTED_TOOLS.map((t) => ({ ...t, annotations: { readOnlyHint: ONLY_READS.has(FROM_CHROME_NAME[t.name] || t.name) } })) });
    case 'tools/call': {
      const name = params && params.name;
      const args = params && params.arguments;
      queue = queue.then(async () => {
        try {
          reply(await callTool(String(name), args));
        } catch (e) {
          reply({ content: [text('Claufari failed: ' + (e && e.message ? e.message : String(e)))], isError: true });
        }
      });
      return;
    }
    default:
      if (isRequest) fail(-32601, `Method not found: ${method}`);
  }
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  if (!chunk.includes('\n')) return; // only a new piece can end a line
  let nl;
  while ((nl = input.indexOf('\n')) >= 0) {
    const line = input.slice(0, nl).trim();
    input = input.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg).catch((e) => { process.stderr.write('claufari: ' + String(e && e.stack || e) + '\n'); });
  }
});
process.stdin.on('end', () => { hub.leaving = true; queue.then(() => hub.leave()).then(() => process.exit(0)); });
process.on('SIGTERM', () => { hub.leave().then(() => process.exit(0)); });
process.on('SIGINT', () => { hub.leave().then(() => process.exit(0)); });
