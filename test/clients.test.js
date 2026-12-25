'use strict';
// Registering Claufari with other AI tools (server/clients.js), in a throwaway home with
// stand-in command line tools that only record what they were asked.
//
//   node test/clients.test.js

const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, before, after } = require('node:test');

const SERVER = '/Apps/Claufari.app/Contents/Resources/server/mcp-server.js';
const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
let lab;
let clients;

// A stand-in tool: `get`/`list` succeed only after an `add`, and every call is logged.
function standIn(name) {
  const log = path.join(lab, name + '.log');
  const flag = path.join(lab, name + '.added');
  fs.writeFileSync(path.join(lab, 'bin', name), `#!/bin/sh
echo "$@" >> "${log}"
case "$2" in
  add) touch "${flag}"; echo "added";;
  get) [ -f "${flag}" ] || exit 1; echo "claufari";;
  list) if [ -f "${flag}" ]; then echo "NAME      TYPE"; echo "claufari  stdio  enabled  node x"; else echo "No MCP servers configured."; fi;;
esac
`, { mode: 0o755 });
  return { log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

const asker = (answers) => ({ canAsk: true, asked: [], async ask(question, fallback) { this.asked.push(question); return answers.length ? answers.shift() : fallback; } });
const collect = () => { const lines = []; const say = (line) => lines.push(line); say.text = () => lines.join('\n'); return say; };

before(() => {
  lab = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-clients-'));
  fs.mkdirSync(path.join(lab, 'bin'));
  fs.mkdirSync(path.join(lab, 'home'));
  process.env.HOME = path.join(lab, 'home');
  process.env.PATH = path.join(lab, 'bin') + ':/usr/bin:/bin';
  clients = require('../server/clients.js');
});
after(() => {
  process.env.HOME = saved.HOME;
  process.env.PATH = saved.PATH;
  fs.rmSync(lab, { recursive: true, force: true });
});

test('with none of the tools on the Mac, nothing is asked and nothing is said', async () => {
  const q = asker([]);
  const say = collect();
  await clients.offer(q, say, SERVER);
  assert.strictEqual(q.asked.length, 0);
  assert.strictEqual(say.text(), '');
});

test('a tool with its own "mcp add" is registered through it, only after a yes', async () => {
  const codex = standIn('codex');
  const no = collect();
  await clients.offer(asker(['']), no, SERVER);
  assert.match(no.text(), /Codex: not registered\. To do it yourself:\n\s+codex mcp add claufari -- node/);
  assert.doesNotMatch(codex.log(), /mcp add/);

  const yes = collect();
  await clients.offer(asker(['y']), yes, SERVER);
  assert.match(yes.text(), /Codex: registered\. Its new sessions get the Safari tools\./);
  assert.match(codex.log(), new RegExp('mcp add claufari -- node ' + SERVER.replace(/[.]/g, '\\.')));

  const again = asker([]);
  const third = collect();
  await clients.offer(again, third, SERVER);
  assert.strictEqual(again.asked.length, 0, 'an already registered tool is not asked about again');
  assert.match(third.text(), /Codex: registered\./);
});

test('Antigravity is checked through its list and added with its own command', async () => {
  const agy = standIn('agy');
  const say = collect();
  await clients.offer(asker(['y']), say, SERVER);
  assert.match(say.text(), /Antigravity: registered\. Its new sessions/);
  assert.match(agy.log(), /mcp add claufari node /);
});

test('Gemini is added at user scope and never with --trust', async () => {
  const gemini = standIn('gemini');
  const say = collect();
  await clients.offer(asker(['y']), say, SERVER);
  assert.match(gemini.log(), /mcp add -s user claufari node /);
  assert.doesNotMatch(gemini.log(), /--trust/);
});

test('Cursor: its mcp.json gains the server and keeps everything else', async () => {
  const dir = path.join(process.env.HOME, '.cursor');
  const file = path.join(dir, 'mcp.json');
  fs.mkdirSync(dir);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } }, somethingElse: 1 }));
  // Gemini's stand-in reports nothing in settings.json, so it is asked again first: answer no.
  const say = collect();
  await clients.offer(asker(['n', 'y']), say, SERVER);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(doc.mcpServers.claufari, { command: 'node', args: [SERVER] });
  assert.deepStrictEqual(doc.mcpServers.other, { command: 'x' });
  assert.strictEqual(doc.somethingElse, 1);
  assert.match(say.text(), /Cursor: registered\./);
});

test('Cursor: a settings file that is not plain JSON is left exactly as it was', async () => {
  const file = path.join(process.env.HOME, '.cursor', 'mcp.json');
  const original = '{ // my servers\n  "mcpServers": {}\n}\n';
  fs.writeFileSync(file, original);
  const say = collect();
  await clients.offer(asker(['n', 'y']), say, SERVER);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), original);
  assert.match(say.text(), /Cursor: that did not work \(the file is not plain JSON\)\. To do it yourself:/);
});

test('without a keyboard, nothing is registered and each tool gets its manual line', async () => {
  fs.rmSync(path.join(lab, 'codex.added'));
  const say = collect();
  await clients.offer({ canAsk: false, ask: async () => { throw new Error('must not ask'); } }, say, SERVER);
  assert.match(say.text(), /Codex: not registered\. To do it yourself:/);
  assert.ok(!fs.existsSync(path.join(lab, 'codex.added')));
});

test('Gemini: a settings.json with comments that already lists Claufari counts as registered', async () => {
  const dir = path.join(process.env.HOME, '.gemini');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{\n  // my servers\n  "mcpServers": {\n    /* added by setup */\n    "claufari": { "command": "node", "args": ["x"] },\n  },\n  "theme": "a // not a comment",\n}\n');
  const ask = asker(['n', 'n', 'n', 'n']);
  await clients.offer(ask, collect(), SERVER);
  assert.ok(!ask.asked.some((q) => /Gemini/.test(q)), ask.asked.join(' | '));
});

// Claude Code itself. After the quick start, it is registered with that one's own copy.
function claudeKnows(what) {
  const file = path.join(lab, 'claude.args');
  const log = path.join(lab, 'claude.log');
  fs.rmSync(log, { force: true });
  if (what) fs.writeFileSync(file, what); else fs.rmSync(file, { force: true });
  fs.writeFileSync(path.join(lab, 'bin', 'claude'), `#!/bin/sh
echo "$@" >> "${log}"
case "$2" in
  get) [ -f "${file}" ] || exit 1; echo "claufari:"; echo "  Args: $(cat "${file}")";;
  remove) rm -f "${file}";;
  add) shift 6; echo "$@" > "${file}";;
esac
`, { mode: 0o755 });
  return { now: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''), log: () => fs.readFileSync(log, 'utf8') };
}
const QUICK = '/Users/someone/.claufari-quick/server/index.js';

test('setup moves Claude Code from the quick start\'s copy to the installed app, after a yes', async () => {
  const claude = claudeKnows(QUICK);
  const q = asker(['y']);
  assert.strictEqual(await clients.claudeCode(q, collect(), SERVER), true);
  assert.match(q.asked[0], /quick start/);
  assert.match(claude.now(), /Claufari\.app/);
});

test('... after a no it stays, and setup says how to do it later', async () => {
  const claude = claudeKnows(QUICK);
  const say = collect();
  assert.strictEqual(await clients.claudeCode(asker(['n']), say, SERVER), true);
  assert.strictEqual(claude.now(), QUICK);
  assert.match(say.text(), /claude mcp remove claufari -s user/);
});

test('Claude Code that already starts the app is left alone; one that knows nothing is registered after a yes', async () => {
  const known = claudeKnows(SERVER);
  const q = asker([]);
  assert.strictEqual(await clients.claudeCode(q, collect(), SERVER), true);
  assert.deepStrictEqual(q.asked, []);
  assert.doesNotMatch(known.log(), /add|remove/);
  const none = claudeKnows('');
  assert.strictEqual(await clients.claudeCode(asker(['y']), collect(), SERVER), true);
  assert.match(none.now(), /Claufari\.app/);
});
