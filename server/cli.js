#!/usr/bin/env node
'use strict';
// claufari: the same Safari tools as the MCP server, as a shell command.
//
// A Claude session only gets MCP tools that were registered before it started. This command
// needs no registration: any session that can run a shell command can drive Safari with it,
// including one that was already open when Claufari was installed.
//
//   claufari help                         what this is and the rules for using it
//   claufari tools [name]                 list the tools, or show one tool's arguments
//   claufari <tool> [key=value ...]       call a tool
//   claufari <tool> '<json arguments>'    call a tool with JSON arguments
//   claufari --session NAME <tool> ...    use a separate Safari window (default: one per caller)
//   claufari done                         finished: close this session's Safari window now
//   claufari setup                        first-time setup: a few questions, asked once
//   claufari doctor                       check the whole setup and say how to fix what is wrong
//   claufari update                       get the newest release, build it and install it
//   claufari real-clicks on|off|status    real clicks through the Accessibility helper
//
// Each command is a separate process, so the bridge keeps the session's Safari window for 30
// minutes after the last command. Screenshots are saved to a file and the path is printed.

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TOOLS, INSTRUCTIONS } = require('./lib/tools.js');

const LINGER_MS = 30 * 60 * 1000;
const SERVER = path.join(__dirname, 'mcp-server.js');

function usage() {
  return [
    'claufari: drive the real Safari on this Mac (unofficial; the same tools as the Claufari MCP server).',
    '',
    'Usage:',
    '  claufari <tool> [key=value ...]      for example: claufari navigate url=https://example.com',
    '  claufari <tool> \'<json>\'             for example: claufari computer \'{"action":"left_click","ref":"ref_3"}\'',
    '  claufari tools [name]                list the tools, or show one tool\'s arguments',
    '  claufari --session NAME <tool> ...   a separate Safari window for another task (each chat already',
    '                                       gets its own; CLAUFARI_SESSION=NAME names it too)',
    '  claufari --value <tool> ...          print only the result itself (for shell scripts)',
    '  claufari done                        finished: close this session\'s Safari window now',
    '  claufari setup                       first-time setup: a few questions, asked once',
    '  claufari doctor                      check the whole setup and say how to fix what is wrong',
    '  claufari update                      get the newest release, build it and install it',
    '  claufari real-clicks on|off|status   real clicks that sites trust (needs a macOS permission)',
    '',
    'Start with:  claufari tabs_context createIfEmpty=true',
    'Then:        claufari navigate url=...   claufari read_page   claufari find query="search box"',
    '             claufari computer action=screenshot      (prints the path of the saved image)',
    'With one tab open, tabId can be left out.',
    '',
    'Tools: ' + TOOLS.map((t) => t.name).join(', '),
    '',
    'How to use it:',
    INSTRUCTIONS,
  ].join('\n');
}

function parseValue(raw) {
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

// Arguments are either one JSON object or key=value pairs (values are read as JSON when
// they parse as JSON, otherwise as plain text). A value the tool takes as text stays text,
// so text=2024 types "2024" and query=true finds "true".
function parseArgs(rest, toolName) {
  const tool = toolName ? TOOLS.find((t) => t.name === toolName) : null;
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  if (rest.length === 1 && /^\s*\{/.test(rest[0])) {
    let parsed;
    try { parsed = JSON.parse(rest[0]); } catch (e) { throw new Error('The arguments look like JSON but do not parse: ' + e.message); }
    return parsed;
  }
  const out = {};
  for (const item of rest) {
    const at = item.indexOf('=');
    if (at <= 0) throw new Error(`"${item}" is not key=value. Run: claufari tools <tool>`);
    const key = item.slice(0, at), raw = item.slice(at + 1);
    out[key] = props[key] && props[key].type === 'string' ? raw : parseValue(raw);
  }
  return out;
}

function describe(name) {
  if (!name) return TOOLS.map((t) => `${t.name}\n    ${String(t.description).split('\n')[0]}`).join('\n');
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return `No tool named "${name}". Tools: ${TOOLS.map((t) => t.name).join(', ')}`;
  const props = (tool.inputSchema && tool.inputSchema.properties) || {};
  const required = new Set((tool.inputSchema && tool.inputSchema.required) || []);
  const lines = [tool.name, '  ' + tool.description, '', 'Arguments:'];
  for (const [key, spec] of Object.entries(props)) {
    const kind = spec.enum ? spec.enum.join(' | ') : spec.type || 'any';
    lines.push(`  ${key}${required.has(key) ? ' (required)' : ''}: ${kind}${spec.description ? ' - ' + spec.description : ''}`);
  }
  if (!Object.keys(props).length) lines.push('  (none)');
  return lines.join('\n');
}

// Screenshots older than a day are removed, so the folder does not grow for ever.
function pruneImages() {
  const dir = path.join(os.tmpdir(), 'claufari');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const name of names) {
    const file = path.join(dir, name);
    try { if (/^shot-/.test(name) && Date.now() - fs.statSync(file).mtimeMs > 24 * 3600 * 1000) fs.rmSync(file, { force: true }); } catch (e) { /* in use or gone */ }
  }
}

function call(session, name, args, lingerMs) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, CIS_CLIENT_ID: 'cli-' + session, CIS_LINGER_MS: String(lingerMs === undefined ? LINGER_MS : lingerMs) };
    const proc = spawn(process.execPath, [SERVER], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    const pending = new Map();
    let nextId = 1;
    let buffer = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        const waiter = pending.get(msg.id);
        if (waiter) { pending.delete(msg.id); waiter(msg); }
      }
    });
    proc.on('error', reject);
    proc.on('exit', () => { for (const waiter of pending.values()) waiter({ error: { message: 'The Claufari server stopped unexpectedly.' } }); });
    const rpc = (method, params) => new Promise((res) => {
      const id = nextId++;
      pending.set(id, res);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    (async () => {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claufari command (' + session + ')', version: '1' } });
      const answer = await rpc('tools/call', { name, arguments: args });
      proc.kill();
      resolve(answer.result || { content: [{ type: 'text', text: (answer.error && answer.error.message) || 'No answer.' }], isError: true });
    })().catch(reject);
  });
}

function saveImage(item) {
  const dir = path.join(os.tmpdir(), 'claufari');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = item.mimeType === 'image/png' ? 'png' : item.mimeType === 'image/gif' ? 'gif' : 'jpg';
  const file = path.join(dir, `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
  fs.writeFileSync(file, Buffer.from(String(item.data || ''), 'base64'), { mode: 0o600 });
  return file;
}

function sh(cmd, args, options) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, options);
    let out = '';
    if (proc.stdout) proc.stdout.on('data', (d) => { out += d; });
    proc.on('error', () => resolve({ code: 127, out }));
    proc.on('exit', (code) => resolve({ code: code === null ? 1 : code, out }));
  });
}

// claufari update: move the folder this copy was built from to the newest release, then
// build and install it. A folder someone is working in (changes of its own, another branch,
// or commits that are not in the release) is left alone.
// One update at a time: the bridge's automatic update and this one share update.lock.
async function update() {
  const { paths: where } = require('./lib/config.js');
  const lockFile = path.join(where().home, 'update.lock');
  try {
    const held = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (held.pid !== process.pid && Date.now() - held.at < 30 * 60 * 1000) {
      let alive = true;
      try { process.kill(held.pid, 0); } catch (e) { alive = false; }
      if (alive) { console.log('An update is already running (Claufari started it by itself). Try again in a few minutes.'); return 1; }
    }
  } catch (e) { /* no lock */ }
  try { fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() })); } catch (e) { /* settings folder missing: updateNow says so */ }
  try {
    const code = await updateNow();
    // Installed (or already current) by hand: an earlier automatic failure no longer applies.
    if (code === 0) { try { require('./lib/updates.js').writeState({ lastError: null }); } catch (e) { /* best effort */ } }
    return code;
  } finally {
    try { if (JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid === process.pid) fs.unlinkSync(lockFile); } catch (e) { /* gone */ }
  }
}

async function updateNow() {
  const { paths: where } = require('./lib/config.js');
  let src = '';
  try { src = fs.readFileSync(path.join(where().home, 'source'), 'utf8').trim(); } catch (e) { src = ''; }
  const installer = path.join(src, 'scripts', 'install.sh');
  if (!src || !fs.existsSync(installer)) {
    console.log('This copy does not know where its source is' + (src ? ` (${src} is gone).` : '.'));
    console.log('Install again with the line in the README; after that, claufari update works.');
    return 1;
  }
  const U = require('./lib/updates.js');
  if (!U.toolsReady()) {
    console.log(`${U.NO_TOOLS}, so nothing was changed. Get them with: xcode-select --install`);
    return 1;
  }
  if ((await U.git(src, ['rev-parse', '--is-inside-work-tree'])).code !== 0) {
    console.log(`${src} is not a git download, so it cannot be updated from here. Install again with the line in the README.`);
    return 1;
  }
  // Only published releases (tags vX.Y.Z), never what was merged since.
  const tags = await U.releaseTags(src);
  if (!tags) { console.log('GitHub could not be reached, so nothing was changed. Check the network and try again.'); return 1; }
  const tag = U.newestRelease(tags, U.installedVersion());
  if (!tag && !process.env.CLAUFARI_UPDATE_ANYWAY) { console.log('Already the newest version.'); return 0; }
  if (tag) {
    const state = await U.folderState(src, tag);
    if (!state.ok && state.reason === 'could not be reached') { console.log('GitHub could not be reached, so nothing was changed. Check the network and try again.'); return 1; }
    if (!state.ok) {
      console.log(`${src} is being worked in (${state.reason}), so it was left alone.`);
      console.log('To install what is there now, run its scripts/install.sh.');
      return 1;
    }
    try { await U.moveTo(src, tag); } catch (e) { console.log(String(e.message || e)); return 1; }
    console.log(`Moving to ${tag}.`);
  }
  console.log('Building and installing (under a minute)');
  const built = await sh(installer, [], { stdio: 'inherit' });
  if (built.code !== 0) { console.log('The build did not finish. Nothing else was changed; the lines above say why.'); return 1; }
  console.log('\nUpdated. If Safari is open, the extension reloads by itself; run claufari doctor to check.');
  return 0;
}

// Each caller gets its own Safari window, so one chat never sees, uses or closes another's tabs:
// a Claude Code chat by its session id, anything else by the program that runs its shell (a
// terminal tab, another agent). CLAUFARI_SESSION names one outright; --session wins over all.
function defaultSession(env) {
  const named = env.CLAUFARI_SESSION || '';
  if (named) {
    if (!/^[\w.-]{1,60}$/.test(named)) throw new Error('CLAUFARI_SESSION needs a short name made of letters, digits, dot, dash or underscore.');
    return named;
  }
  const id = String(env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || '').replace(/[^\w.-]/g, '');
  if (id) return 'chat-' + id.slice(0, 40);
  const pid = callerPid();
  // Without ps there is no telling callers apart: one shared window, as before 0.8.3, beats a new
  // window for every command.
  return pid ? 'proc-' + pid : 'default';
}

// The first program above this one that is not a shell: an agent starts a new shell for every
// command, while the program behind those shells stays the same.
function callerPid() {
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    let out = '';
    try { out = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return 0; }
    const m = /^(\d+)\s+(.*)$/.exec(out);
    if (!m) return 0;
    if (!/^-?(sh|bash|zsh|fish|dash|ksh|tcsh|csh|env|timeout|xargs|nohup|sudo)$/.test(path.basename(m[2]))) return pid;
    pid = Number(m[1]);
  }
  return 0;
}

async function main(argv) {
  let session = null;
  let valueOnly = false;
  const args = argv.slice();
  while (args[0] === '--session' || (args[0] || '').startsWith('--session=') || args[0] === '--value') {
    if (args[0] === '--value') { args.shift(); valueOnly = true; continue; }
    const value = args[0].includes('=') ? args.shift().split('=').slice(1).join('=') : (args.shift(), args.shift());
    if (!/^[\w.-]{1,60}$/.test(value || '')) throw new Error('--session needs a short name made of letters, digits, dot, dash or underscore.');
    session = value;
  }
  const name = args.shift();
  if (!name || name === 'help' || name === '--help' || name === '-h') { console.log(usage()); return 0; }
  if (name === 'tools') { console.log(describe(args[0])); return 0; }
  if (name === 'setup') return require('./setup.js').main();
  if (name === 'update') return update();
  if (name === 'real-clicks') {
    const fsx = require('fs');
    const { paths: where, readConfig: current } = require('./lib/config.js');
    const helper = require('./lib/axclient.js');
    const mode = args[0] || 'status';
    const config = current();
    if (!config) { console.log('Claufari is not set up yet. Run scripts/install.sh first.'); return 1; }
    const save = (on) => { config.realClicks = on; fsx.writeFileSync(where().config, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 }); };
    if (mode === 'off') {
      save(false);
      console.log('Real clicks are off. Clicks are simulated inside the page, as before.');
      return 0;
    }
    if (mode !== 'on' && mode !== 'status') { console.log('Usage: claufari real-clicks on|off|status'); return 2; }
    if (mode === 'on') save(true);
    let allowed = false;
    try {
      // "ask" makes macOS show its own dialog when the permission has not been given yet.
      allowed = !!(await helper.askStarting(mode === 'on' ? 'ask' : 'status')).allowed;
    } catch (e) {
      console.log(`Real clicks are switched ${config.realClicks ? 'on' : 'off'}, but the helper could not be reached (${e.message}).`);
      console.log(e.message === 'helper-not-installed' ? 'Run scripts/install.sh: it builds the helper into the app.' : 'Run: claufari doctor');
      return 1;
    }
    if (!config.realClicks) { console.log(`Real clicks are off. (The helper ${allowed ? 'is' : 'is not yet'} allowed to use Accessibility.)  Switch on with: claufari real-clicks on`); return 0; }
    if (allowed) { console.log('Real clicks are on, and the helper is allowed. New clicks on links, buttons and fields are real ones.'); return 0; }
    console.log('Real clicks are switched on, but macOS has not allowed the helper yet.');
    console.log('  1. Open System Settings > Privacy & Security > Accessibility.');
    console.log('  2. Switch on "Claufari Helper". (macOS may have just shown a dialog that leads there.)');
    console.log('  3. Run: claufari real-clicks status');
    console.log('Until then clicks stay simulated, exactly as before.');
    return 0;
  }
  if (name === 'doctor') {
    const doctor = require('./doctor.js');
    const report = doctor.format(await doctor.diagnose());
    console.log(report.text);
    return report.failed ? 1 : 0;
  }
  pruneImages();
  if (!session) session = defaultSession(process.env); // only for commands that open a window
  if (name === 'done') {
    // Connecting once more without asking to be kept tells the bridge this session is over:
    // its Safari window is closed a few seconds later.
    const last = await call(session, 'tabs_context', {}, 0);
    console.log(last.isError ? 'Could not reach Safari, so there was nothing to close.' : `Done: the Safari window of session "${session}" is being closed.`);
    return 0;
  }
  const result = await call(session, name, parseArgs(args, name));
  // --value: only what came back, unwrapped and without notes, for a shell variable
  // (VALUE=$(claufari --value javascript_tool text=...)). The caller asked for the page's text
  // as plain data, so it is printed bare.
  if (valueOnly && !result.isError) {
    const { OPEN, CLOSE, unwrap } = require('./lib/untrusted.js');
    const all = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const start = all.indexOf(OPEN);
    const end = all.lastIndexOf(CLOSE);
    console.log(start >= 0 && end > start ? unwrap(all.slice(start + OPEN.length + 1, end - 1)) : all);
    return 0;
  }
  for (const item of result.content || []) {
    if (item.type === 'text') console.log(item.text);
    else if (item.type === 'image') console.log(`[image saved: ${saveImage(item)}]`);
  }
  return result.isError ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error('claufari: ' + ((e && e.message) || e)); process.exit(2); });
}

module.exports = { parseArgs, describe, usage };
