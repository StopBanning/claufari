'use strict';
// The AI tools, besides Claude Code and the Claude app, that Claufari can register itself
// with. Each one is offered by `claufari setup` when it is on this Mac, and is only ever
// registered after a yes.
//
// How each registers a server was measured on 28 Nov 2026 (Codex CLI 0.172, Gemini CLI 0.66,
// Antigravity's agy 1.5, Cursor's agent 2026.11): where a tool has its own `mcp add`, that
// is used, so the tool writes its own settings; Cursor has none, so its mcp.json is edited.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs || 20000 }, (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout || '') + String(stderr || '') }));
  });
}

function onPath(bin) {
  return String(process.env.PATH || '').split(':').filter(Boolean).some((dir) => {
    try { fs.accessSync(path.join(dir, bin), fs.constants.X_OK); return true; } catch (e) { return false; }
  });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

// Settings files that tools read as JSON with comments (Gemini's settings.json): comments and
// trailing commas outside strings are dropped. Used only to check, never to write back.
function readJsonLoose(file) {
  let src;
  try { src = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
    } else {
      out += c;
    }
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch (e) { return null; }
}

// Adds the server to a JSON settings file that keeps its servers under "mcpServers".
// Everything else in the file is kept. A file that is there but does not read as plain JSON
// (comments, a half-written file) is left untouched.
function addToJson(file, server) {
  let doc = {};
  if (fs.existsSync(file)) {
    doc = readJson(file);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, out: 'the file is not plain JSON' };
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== 'object') doc.mcpServers = {};
  doc.mcpServers.claufari = { command: 'node', args: [server] };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  return { ok: true, out: '' };
}

function list(server) {
  const home = os.homedir();
  const cursorFile = path.join(home, '.cursor', 'mcp.json');
  const geminiFile = path.join(home, '.gemini', 'settings.json');
  const has = (file) => { const doc = readJsonLoose(file); return !!(doc && doc.mcpServers && doc.mcpServers.claufari); };
  return [
    {
      id: 'codex',
      label: 'Codex',
      present: () => onPath('codex'),
      registered: async () => (await run('codex', ['mcp', 'get', 'claufari'])).ok,
      register: () => run('codex', ['mcp', 'add', 'claufari', '--', 'node', server], 30000),
      manual: `codex mcp add claufari -- node "${server}"`,
    },
    {
      id: 'gemini',
      label: 'Gemini CLI',
      present: () => onPath('gemini'),
      registered: async () => has(geminiFile),
      register: () => run('gemini', ['mcp', 'add', '-s', 'user', 'claufari', 'node', server], 30000),
      manual: `gemini mcp add -s user claufari node "${server}"`,
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      present: () => onPath('agy'),
      registered: async () => /^claufari\s/m.test((await run('agy', ['mcp', 'list'])).out),
      register: () => run('agy', ['mcp', 'add', 'claufari', 'node', server], 30000),
      manual: `agy mcp add claufari node "${server}"`,
    },
    {
      id: 'cursor',
      label: 'Cursor',
      present: () => fs.existsSync(path.join(home, '.cursor')),
      registered: async () => has(cursorFile),
      register: async () => addToJson(cursorFile, server),
      manual: `add to ${cursorFile.replace(home, '~')}:  { "mcpServers": { "claufari": { "command": "node", "args": ["${server}"] } } }`,
    },
  ];
}

// The part of setup that walks through them. `q` asks, `say` prints.
async function offer(q, say, server) {
  for (const client of list(server)) {
    if (!client.present()) continue;
    if (await client.registered()) { say(`   ${client.label}: registered.`); continue; }
    if (q.canAsk && /^y/i.test(await q.ask(`   ${client.label} is on this Mac too. Register Claufari with it? [y/N]`, 'n'))) {
      const done = await client.register();
      if (done.ok) say(`   ${client.label}: registered. Its new sessions get the Safari tools.`);
      else say(`   ${client.label}: that did not work${done.out ? ' (' + done.out.trim().split('\n').pop().slice(0, 160) + ')' : ''}. To do it yourself:\n   ${client.manual}`);
    } else say(`   ${client.label}: not registered. To do it yourself:\n   ${client.manual}`);
  }
}

// The same for Claude Code. Someone who had the quick start before has it registered with that
// one's own copy (scripts/get.sh puts it there), which would go on starting an ever older bridge.
// Answers whether Claude Code has Claufari afterwards.
async function claudeCode(q, say, server) {
  const add = ['mcp', 'add', 'claufari', '-s', 'user', '--', 'node', server];
  const byHand = `claude mcp add claufari -s user -- node "${server}"`;
  if (!onPath('claude')) { say(`   The claude command was not found. If you use Claude Code, register Claufari with:\n   ${byHand}`); return false; }
  const reg = await run('claude', ['mcp', 'get', 'claufari'], 20000);
  const known = reg.ok && /claufari/.test(reg.out);
  const quick = known && reg.out.includes('/.claufari-quick/');
  if (known && !quick) { say('   Claude Code: registered. New sessions get the Safari tools.'); return true; }
  const question = quick ? '   Claude Code still starts the quick start\'s own copy. Switch it to this version? [Y/n]' : '   Not registered with Claude Code yet. Register it now? [Y/n]';
  if (q.canAsk && /^y/i.test(await q.ask(question, 'y'))) {
    if (quick) await run('claude', ['mcp', 'remove', 'claufari', '-s', 'user'], 30000);
    const added = await run('claude', add, 30000);
    say(added.ok ? '   Claude Code: registered. New sessions get the Safari tools.' : `   That did not work. To do it yourself:\n   ${byHand}`);
    return added.ok;
  }
  say(quick ? `   Claude Code: left with the quick start's copy. To switch later:\n   claude mcp remove claufari -s user\n   ${byHand}`
    : `   Claude Code: not registered. To do it yourself:\n   ${byHand}`);
  return quick;
}

module.exports = { list, offer, claudeCode, addToJson };
