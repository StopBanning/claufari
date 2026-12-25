'use strict';
// The Claude app runs an extension's server in its own Node, which cannot start a second Node
// program. There the server runs the bridge inside itself. CIS_BRIDGE_INSIDE=1 asks for the same
// in ordinary Node. Each test has a throwaway settings folder; Safari is not touched.
//
//   node --test test/bridge-inside.test.js

const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server', 'mcp-server.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function makeHome() {
  const home = fs.mkdtempSync('/tmp/cis-in-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: await freePort(), token: crypto.randomBytes(32).toString('hex'), autoUpdate: false }), { mode: 0o600 });
  return home;
}

function session(home) {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_HOME: home, CIS_BRIDGE_INSIDE: '1', CIS_NO_LAUNCH: '1', CIS_PGREP: '/usr/bin/false' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let out = '';
  let next = 1;
  proc.stdout.on('data', (d) => {
    out += d;
    let nl;
    while ((nl = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, nl);
      out = out.slice(nl + 1);
      const m = JSON.parse(line); // anything but a message on stdout would break a real client
      const done = waiting.get(m.id);
      if (done) { waiting.delete(m.id); done(m.result); }
    }
  });
  const ask = (method, params) => new Promise((resolve) => { const id = next++; waiting.set(id, resolve); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return {
    proc,
    status: async () => {
      await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      const r = await ask('tools/call', { name: 'safari_status', arguments: {} });
      return r.content[0].text;
    },
    end: () => new Promise((resolve) => { proc.once('exit', resolve); proc.stdin.end(); }),
  };
}

const bridgePid = (home) => { try { return Number(fs.readFileSync(path.join(home, 'hub.pid'), 'utf8')); } catch (e) { return 0; } };

test('the server runs the bridge itself, others join it, and one of them takes over when it ends', { timeout: 40000 }, async () => {
  const home = await makeHome();
  const first = session(home);
  const second = session(home);
  try {
    assert.match(await first.status(), /extension is not connected/);
    assert.strictEqual(bridgePid(home), first.proc.pid, 'the bridge runs in the first session\'s own process');

    assert.match(await second.status(), /extension is not connected/);
    assert.strictEqual(bridgePid(home), first.proc.pid, 'the second session joined it');

    await first.end();
    for (let i = 0; i < 100 && bridgePid(home) !== second.proc.pid; i++) await sleep(100);
    assert.strictEqual(bridgePid(home), second.proc.pid, 'the second session carries on with a bridge of its own');
    assert.match(await second.status(), /extension is not connected/);
  } finally {
    first.proc.kill(); second.proc.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a bridge that stops itself does not take the session with it', { timeout: 30000 }, async () => {
  const home = await makeHome();
  // The port is taken by a program that is not a bridge: the bridge gives up and leaves.
  const { port } = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  const other = net.createServer().listen(port, '127.0.0.1');
  const s = session(home);
  try {
    assert.match(await s.status(), /Could not start the Claufari bridge/);
    assert.strictEqual(s.proc.exitCode, null);
  } finally {
    s.proc.kill(); other.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
