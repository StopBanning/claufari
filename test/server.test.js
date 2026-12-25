'use strict';
// The MCP server on its own, in front of a stand-in bridge: what it does when the bridge goes
// away in the middle of a call. Each test runs in a throwaway folder; nothing touches the real
// settings or Safari.
//
//   node --test test/server.test.js

const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');

// A stand-in bridge that takes the first call, then drops the connection without answering
// (as a bridge that crashed would), and answers every later call.
async function droppingBridge() {
  const home = fs.mkdtempSync('/tmp/cis-srv-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: crypto.randomBytes(32).toString('hex'), autoUpdate: false }), { mode: 0o600 });
  const calls = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (msg.type === 'hello') socket.write(JSON.stringify({ type: 'hello-ok' }) + '\n');
        if (msg.type === 'call') {
          calls.push(msg.tool + (msg.args && msg.args.action ? ' ' + msg.args.action : ''));
          if (calls.length === 1) setTimeout(() => socket.destroy(), 30);
          else socket.write(JSON.stringify({ type: 'result', id: msg.id, ok: true, result: { content: [{ type: 'text', text: 'answered' }] } }) + '\n');
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(path.join(home, 'hub.sock'), resolve));
  return { home, calls, close: () => { server.close(); fs.rmSync(home, { recursive: true, force: true }); } };
}

async function callOnce(home, name, args) {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_HOME: home, CIS_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  const answer = new Promise((resolve) => {
    proc.stdout.on('data', (d) => {
      out += d;
      for (const line of out.split('\n')) {
        try { const m = JSON.parse(line); if (m.id === 2) resolve(m.result); } catch (e) { /* partial line */ }
      }
    });
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  const result = await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve(null), 15000))]);
  proc.kill();
  return result;
}

test('a read is asked again when the bridge goes away in the middle of it', async () => {
  const bridge = await droppingBridge();
  try {
    const r = await callOnce(bridge.home, 'read_page', { tabId: 1 });
    assert.deepStrictEqual(bridge.calls, ['read_page', 'read_page']);
    assert.ok(r && !r.isError, JSON.stringify(r));
  } finally { bridge.close(); }
});

test('an action is not sent again when the bridge goes away in the middle of it: it may have happened', async () => {
  const bridge = await droppingBridge();
  try {
    const r = await callOnce(bridge.home, 'computer', { action: 'left_click', tabId: 1, target: 'Send button' });
    assert.deepStrictEqual(bridge.calls, ['computer left_click']);
    assert.ok(r && r.isError, JSON.stringify(r));
    assert.match(r.content.map((c) => c.text).join('\n'), /may (already )?have happened/i);
  } finally { bridge.close(); }
});

// computer action=wait is answered by the server itself, without the bridge.
async function waited(duration) {
  const home = fs.mkdtempSync('/tmp/cis-srv-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: 't', autoUpdate: false }), { mode: 0o600 });
  const started = Date.now();
  const r = await callOnce(home, 'computer', { action: 'wait', duration });
  fs.rmSync(home, { recursive: true, force: true });
  return { text: r.content.map((c) => c.text).join('\n'), ms: Date.now() - started };
}

test('wait with duration 0 does not wait a second', async () => {
  const r = await waited(0);
  assert.match(r.text, /Waited 0 s/);
  assert.ok(r.ms < 900, `took ${r.ms} ms`);
});

test('wait is kept to 10 s at most', async () => {
  const r = await waited(11);
  assert.match(r.text, /Waited 10 s/);
});

async function initializeWith(version) {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_HOME: fs.mkdtempSync('/tmp/cis-srv-'), CIS_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const answer = new Promise((resolve) => { let out = ''; proc.stdout.on('data', (d) => { out += d; for (const l of out.split('\n')) { try { const m = JSON.parse(l); if (m.id === 1) resolve(m.result); } catch (e) { /* partial */ } } }); });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n');
  const r = await answer;
  proc.kill();
  return r.protocolVersion;
}

test('initialize agrees to a protocol version it can speak, and not to one it cannot', async () => {
  assert.strictEqual(await initializeWith('2025-06-18'), '2025-06-18');
  assert.strictEqual(await initializeWith('2024-11-05'), '2024-11-05');
  for (const odd of ['1999-01-01', 'banana', '']) {
    const got = await initializeWith(odd);
    assert.notStrictEqual(got, odd);
    assert.ok(got >= '2024-11-05', got);
  }
});

test('tools are marked read-only only when they change nothing: tabs_context can open a window', async () => {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_HOME: fs.mkdtempSync('/tmp/cis-srv-'), CIS_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const answer = new Promise((resolve) => { let out = ''; proc.stdout.on('data', (d) => { out += d; for (const l of out.split('\n')) { try { const m = JSON.parse(l); if (m.id === 2) resolve(m.result); } catch (e) { /* partial */ } } }); });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  const { tools } = await answer;
  proc.kill();
  const hint = (n) => tools.find((t) => t.name === n).annotations.readOnlyHint;
  assert.strictEqual(hint('tabs_context'), false);
  assert.strictEqual(hint('read_page'), true);
  assert.strictEqual(hint('safari_status'), true);
});

test('tabs_context is still asked again after the bridge drops it: a second call opens no second window', async () => {
  const bridge = await droppingBridge();
  try {
    const r = await callOnce(bridge.home, 'tabs_context', { createIfEmpty: true });
    assert.deepStrictEqual(bridge.calls, ['tabs_context', 'tabs_context']);
    assert.ok(r && !r.isError, JSON.stringify(r));
  } finally { bridge.close(); }
});

// Big files cross the bridge as one long line that arrives in many small pieces. The reader once
// searched the whole line again for every piece, so 48 MB took close to a minute.
const BIG = 'x'.repeat(32 * 1024 * 1024);

test('a 32 MB answer from the bridge comes through without a long wait', async () => {
  const home = fs.mkdtempSync('/tmp/cis-srv-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: 't', autoUpdate: false }), { mode: 0o600 });
  const bridge = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (d) => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        const msg = JSON.parse(line);
        if (msg.type === 'hello') socket.write(JSON.stringify({ type: 'hello-ok' }) + '\n');
        if (msg.type === 'call') socket.write(JSON.stringify({ type: 'result', id: msg.id, ok: true, result: { content: [{ type: 'text', text: 'big' }], ignored: BIG } }) + '\n');
      }
    });
  });
  await new Promise((resolve) => bridge.listen(path.join(home, 'hub.sock'), resolve));
  try {
    const began = Date.now();
    const size = await answerSize(home, [{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_page', arguments: { tabId: 1 } } }]);
    const ms = Date.now() - began;
    assert.ok(size > 0, 'no answer');
    assert.ok(ms < 3000, `took ${ms} ms`);
  } finally { bridge.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('a 96 MB request to the server is read without a long wait', async () => {
  const home = fs.mkdtempSync('/tmp/cis-srv-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: 't', autoUpdate: false }), { mode: 0o600 });
  try {
    const began = Date.now();
    const size = await answerSize(home, [{ jsonrpc: '2.0', id: 2, method: 'ping', params: { ignored: BIG + BIG + BIG } }]);
    const ms = Date.now() - began;
    assert.ok(size > 0, 'no answer');
    assert.ok(ms < 3000, `took ${ms} ms`);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// How many bytes the server had written by the end of its answer to request 2. It keeps the pieces
// apart, so that this reader adds no time of its own.
async function answerSize(home, requests) {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_HOME: home, CIS_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const parts = [];
  let size = 0;
  const answer = new Promise((resolve) => proc.stdout.on('data', (d) => {
    parts.push(d);
    size += d.length;
    if (d[d.length - 1] !== 10) return;
    if (Buffer.concat(parts).toString().split('\n').some((l) => { try { return JSON.parse(l).id === 2; } catch (e) { return false; } })) resolve(size);
  }));
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n');
  for (const r of requests) proc.stdin.write(JSON.stringify(r) + '\n');
  let timer;
  const got = await Promise.race([answer, new Promise((resolve) => { timer = setTimeout(() => resolve(0), 60000); })]);
  clearTimeout(timer);
  proc.kill();
  return got;
}
