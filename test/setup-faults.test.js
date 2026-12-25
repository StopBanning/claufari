'use strict';
// Faults a first install on a second Mac ran into (24 Dec 2026).
//
//   node --test test/setup-faults.test.js

const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// A folder of stand-in commands put first on the PATH.
function standIns(files) {
  const dir = fs.mkdtempSync('/tmp/cis-bin-');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return dir;
}

// The extension tries to reconnect every 4 seconds at most, so a bridge that has only just
// started can be without it for longer than a first look takes.
test('safari_status waits for an extension that is about to reconnect', async () => {
  const home = fs.mkdtempSync('/tmp/cis-late-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: crypto.randomBytes(32).toString('hex'), autoUpdate: false }), { mode: 0o600 });
  const connectsAt = Date.now() + 5000;
  const bridge = net.createServer((socket) => {
    let buffer = '';
    const send = (m) => { try { socket.write(JSON.stringify(m) + '\n'); } catch (e) { /* the server has quit */ } };
    socket.on('error', () => { /* the server has quit */ });
    socket.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (msg.type === 'hello') send({ type: 'hello-ok' });
        if (msg.type === 'status') {
          const wait = Math.max(0, Math.min(Number(msg.waitMs) || 0, connectsAt - Date.now()));
          setTimeout(() => send({ type: 'result', id: msg.id, ok: true, result: { extensionConnected: Date.now() >= connectsAt - 20, hubVersion: '0', port: 1, clients: 1, extension: { version: '0' }, tabsAnswer: 'ok' } }), wait);
        }
        if (msg.type === 'call') send({ type: 'result', id: msg.id, ok: true, result: { content: [{ type: 'text', text: 'answered' }] } });
      }
    });
  });
  await new Promise((resolve) => bridge.listen(path.join(home, 'hub.sock'), resolve));
  const bin = standIns({ pgrep: 'echo 1' });
  const proc = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp-server.js')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CIS_HOME: home, CIS_NO_LAUNCH: '1', CIS_PGREP: path.join(bin, 'pgrep') }, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    const answer = new Promise((resolve) => {
      let out = '';
      proc.stdout.on('data', (d) => {
        out += d;
        for (const line of out.split('\n')) { try { const m = JSON.parse(line); if (m.id === 2) resolve(m.result); } catch (e) { /* partial line */ } }
      });
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n');
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'safari_status', arguments: {} } }) + '\n');
    const result = await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve(null), 15000).unref())]);
    assert.ok(result, 'no answer in 15 s');
    assert.match(result.content[0].text, /^Connected\./);
  } finally {
    proc.kill();
    bridge.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

// scripts/signing-identity.sh prints the identity to sign with on stdout ("-" for none) and
// says why on stderr. `security` is a stand-in that answers as macOS does.
const HASH = 'A'.repeat(40);
const listing = (all, valid) => `if [ "$2" = "-v" ]; then printf '%s\\n' ${valid ? `'  1) ${HASH} "Apple Development: someone (TEAM)"' '     1 valid identities found'` : "'     0 valid identities found'"}
else printf '%s\\n' 'Policy: Code Signing' '  Matching identities' ${all ? `'  1) ${HASH} "Apple Development: someone (TEAM)"${all}'` : "''"} '  Valid identities only' '     ${valid ? 1 : 0} valid identities found'; fi`;
function identity(all, valid) {
  const bin = standIns({ security: listing(all, valid) });
  const r = spawnSync('/bin/bash', [path.join(ROOT, 'scripts', 'signing-identity.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  fs.rmSync(bin, { recursive: true, force: true });
  return { id: r.stdout.trim(), said: r.stderr };
}

test('a certificate macOS trusts is used, without a word', () => {
  assert.deepStrictEqual(identity(' ', true), { id: HASH, said: '' });
});

test('a certificate macOS does not trust yet is named, with the way to fix it', () => {
  const r = identity(' (CSSMERR_TP_NOT_TRUSTED)', false);
  assert.strictEqual(r.id, '-');
  assert.match(r.said, /certificate is on this Mac, but macOS does not trust it/);
  assert.match(r.said, /intermediate certificate/);
  assert.match(r.said, /security import .*AppleWWDRCA|apple\.com\/certificateauthority/);
  assert.doesNotMatch(r.said, /no Apple Development certificate/);
  assert.doesNotMatch(r.said, /someone/, 'the certificate name is personal and stays out of the output');
});

test('an expired certificate is called expired', () => {
  const r = identity(' (CSSMERR_TP_CERT_EXPIRED)', false);
  assert.strictEqual(r.id, '-');
  assert.match(r.said, /has expired/);
});

test('no certificate at all is still said plainly', () => {
  const r = identity('', false);
  assert.strictEqual(r.id, '-');
  assert.match(r.said, /no Apple Development certificate on this Mac/);
});
