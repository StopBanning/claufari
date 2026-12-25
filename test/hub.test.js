'use strict';
// The bridge on its own, with stand-in extension copies and a stand-in Claude session: which
// Safari profile a session works in. Each test runs its own bridge in a throwaway folder on a
// free port, so nothing touches the real settings or Safari.
//
//   node test/hub.test.js

const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const HUB = path.join(__dirname, '..', 'server', 'hub.js');
const hmac = (token, message) => crypto.createHmac('sha256', token).update(message).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// A settings folder short enough for a unix socket path, with its own port and secret.
async function makeHome(extra) {
  const home = fs.mkdtempSync('/tmp/cis-hub-');
  const port = await freePort();
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(Object.assign({ port, token }, extra || {})), { mode: 0o600 });
  return { home, port, token };
}

async function startHub(h) {
  try { fs.unlinkSync(path.join(h.home, 'hub.pid')); } catch (e) { /* first start */ }
  const proc = spawn(process.execPath, [HUB], { env: Object.assign({}, process.env, { CIS_HOME: h.home, CIS_NO_LAUNCH: '1' }), stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(path.join(h.home, 'hub.pid'))) return proc;
    await sleep(25);
  }
  proc.kill();
  throw new Error('the bridge did not start');
}

async function stopHub(proc) {
  if (proc.exitCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  await exited;
}

// One copy of the extension, as one Safari profile runs it. Without a name it is a copy from
// 0.5, which had none. It answers every request with its own label. With pingEvery it pings as
// the extension does from 0.7; silence() makes it stop answering and pinging, as a stalled
// connection does.
const openCopies = new Set(); // closed after each test, even one that failed half-way
const closeAll = async () => { for (const c of Array.from(openCopies)) await c.close(); };

async function connectCopy(h, label, name, pingEvery) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/bridge`, { headers: { Origin: 'safari-web-extension://stand-in' } });
  const nonce = crypto.randomBytes(16).toString('hex');
  const copy = { label, ws, requests: 0, silent: false, closed: false };
  openCopies.add(copy);
  ws.addEventListener('close', () => { copy.closed = true; });
  await new Promise((resolve, reject) => {
    ws.onerror = () => reject(new Error(`copy ${label} could not connect`));
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (copy.silent) return;
      if (msg.type === 'challenge') {
        ws.send(JSON.stringify({ type: 'hello', proof: hmac(h.token, 'ext|' + msg.nonce), nonce, version: 'test', userAgent: 'stand-in', browser: 'Safari', profile: name, stopped: false, stoppedAt: 0, heartbeat: !!pingEvery }));
      } else if (msg.type === 'welcome') {
        if (pingEvery) copy.pinger = setInterval(() => { if (!copy.silent && ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); }, pingEvery);
        resolve();
      } else if (msg.type === 'request') {
        copy.requests++;
        ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { content: [{ type: 'text', text: `answered by ${label}` }] } }));
      }
    };
  });
  copy.silence = () => { copy.silent = true; };
  copy.close = async () => { openCopies.delete(copy); clearInterval(copy.pinger); ws.close(); await sleep(150); };
  return copy;
}

// A Claude session's own server, as the bridge sees it.
async function connectSession(h, clientId) {
  const socket = net.connect(path.join(h.home, 'hub.sock'));
  const waiting = new Map();
  let buffer = '';
  let helloDone;
  const hello = new Promise((resolve) => { helloDone = resolve; });
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      if (msg.type === 'hello-ok') helloDone();
      else if (msg.type === 'result' && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(JSON.stringify({ type: 'hello', clientId, name: 'test session' }) + '\n');
  await hello;
  let next = 1;
  return {
    async call(tool, args) {
      const id = next++;
      const began = Date.now();
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      socket.write(JSON.stringify({ type: 'call', id, tool, args: args || {}, waitMs: 3000, timeoutMs: 60000 }) + '\n');
      const msg = await answer;
      const text = msg.ok ? msg.result.content[0].text : (msg.error && (msg.error.code + ': ' + msg.error.message));
      return { ok: msg.ok, text, ms: Date.now() - began };
    },
    close() { socket.destroy(); },
  };
}

const NAME_A = 'a'.repeat(32);
const NAME_B = 'b'.repeat(32);
const NAME_NEW = 'c'.repeat(32);

test('after an upgrade from 0.5, a session follows its profile without a wait or a false "moved" message', async (t) => {
  const h = await makeHome();
  const hub = await startHub(h);
  t.after(async () => { await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  const old = await connectCopy(h, 'the 0.5 extension');
  const session = await connectSession(h, 'session-upgrade');
  assert.match((await session.call('read_page')).text, /answered by the 0\.5 extension/);
  // Safari reloads the extension with the new version, which now has a name.
  await old.close();
  const updated = await connectCopy(h, 'the 0.6 extension', NAME_NEW);
  const after = await session.call('read_page');
  assert.ok(after.ok, after.text);
  assert.match(after.text, /answered by the 0\.6 extension/);
  assert.ok(after.ms < 3000, `took ${after.ms} ms`);
  session.close();
  await updated.close();
});

test('without "Claude starts here", a new session starts in Profile 1, whichever copy reconnects first', async (t) => {
  const h = await makeHome();
  let hub = await startHub(h);
  t.after(async () => { await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  // First meeting: A becomes Profile 1, B Profile 2 (kept in profiles.json).
  const a1 = await connectCopy(h, 'A', NAME_A);
  await sleep(100);
  const b1 = await connectCopy(h, 'B', NAME_B);
  await sleep(100);
  const numbers = JSON.parse(fs.readFileSync(path.join(h.home, 'profiles.json'), 'utf8')).numbers;
  assert.deepStrictEqual([numbers[NAME_A], numbers[NAME_B]], [1, 2]);
  // The bridge restarts (it quits when idle) and this time B happens to reconnect first.
  await stopHub(hub);
  await a1.close();
  await b1.close();
  hub = await startHub(h);
  const b2 = await connectCopy(h, 'B', NAME_B);
  await sleep(100);
  const a2 = await connectCopy(h, 'A', NAME_A);
  const session = await connectSession(h, 'session-new');
  const first = await session.call('read_page');
  assert.match(first.text, /answered by A/);
  session.close();
  await a2.close();
  await b2.close();
});

// On 2026-11-28 a connection to Safari stalled yet looked open for four hours, and every call
// timed out until the bridge happened to restart.
test('a copy that pings and then goes silent is dropped so it can connect afresh; an older one that never pings is left alone', async (t) => {
  const h = await makeHome({ heartbeatMs: 200 });
  const hub = await startHub(h);
  t.after(async () => { await closeAll(); await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  const pinging = await connectCopy(h, 'A', NAME_A, 200);
  const older = await connectCopy(h, 'B', NAME_B);
  await sleep(1200);
  assert.strictEqual(pinging.closed, false, 'a copy that keeps pinging stays connected');
  pinging.silence();
  older.silence();
  for (let i = 0; i < 40 && !pinging.closed; i++) await sleep(50);
  assert.strictEqual(pinging.closed, true, 'the silent copy was dropped');
  await sleep(800);
  assert.strictEqual(older.closed, false, 'a copy that never said it pings is not judged by silence');
  await pinging.close();
  await older.close();
});

test('a call to a copy that went silent does not wait out its timeout: it goes through once the copy is back, or fails at once with a clear message', async (t) => {
  const h = await makeHome({ heartbeatMs: 1000 });
  const hub = await startHub(h);
  t.after(async () => { await closeAll(); await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  let copy = await connectCopy(h, 'first connection', NAME_A, 1000);
  const session = await connectSession(h, 'session-stall');
  t.after(() => session.close());
  assert.match((await session.call('read_page')).text, /answered by first connection/);
  // It stalls; the call comes before the bridge would drop it on its own.
  copy.silence();
  await sleep(2300);
  const calling = session.call('read_page');
  await sleep(300);
  const back = await connectCopy(h, 'second connection', NAME_A, 1000); // the extension connects afresh
  const answered = await calling;
  assert.ok(answered.ok, answered.text);
  assert.match(answered.text, /answered by second connection/);
  assert.ok(answered.ms < 4000, `took ${answered.ms} ms`);
  // Stalled again, and this time it does not come back: a clear answer, long before the 20 s timeout.
  back.silence();
  await sleep(2300);
  const failed = await session.call('read_page');
  assert.strictEqual(failed.ok, false);
  assert.match(failed.text, /^stalled: .*stopped answering/);
  assert.ok(failed.ms < 4000, `took ${failed.ms} ms`);
  session.close();
  await copy.close();
  await back.close();
});

// Anything on this Mac can open the bridge's port. Only a copy that proves it holds the secret
// may connect; one that cannot is closed without an answer, and is never sent a session's calls.
async function helloWith(h, proof, origin) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/bridge`, { headers: { Origin: origin || 'safari-web-extension://stand-in' } });
  const seen = [];
  const closed = new Promise((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    seen.push(msg.type);
    if (msg.type === 'challenge') {
      const nonce = crypto.randomBytes(16).toString('hex');
      ws.send(JSON.stringify({ type: 'hello', proof: proof(msg.nonce), nonce, version: 'test', browser: 'Safari', profile: 'Forged', stopped: false, stoppedAt: 0 }));
    }
  };
  const code = await Promise.race([closed, sleep(3000).then(() => 'still open')]);
  try { ws.close(); } catch (e) { /* closed */ }
  return { code, seen };
}

test('the bridge closes a copy that cannot prove it holds the secret, and sends it nothing', async (t) => {
  const h = await makeHome();
  const hub = await startHub(h);
  t.after(async () => { await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  const wrongKey = crypto.randomBytes(32).toString('hex');
  for (const [what, proof] of [
    ['a proof made with another secret', (n) => hmac(wrongKey, 'ext|' + n)],
    ['a made-up proof', () => 'f'.repeat(64)],
    ['no proof at all', () => undefined],
    ['the right secret over the wrong message', (n) => hmac(h.token, 'client|' + n)],
  ]) {
    const r = await helloWith(h, proof);
    assert.notEqual(r.code, 'still open', `${what}: the connection was left open`);
    assert.deepStrictEqual(r.seen, ['challenge'], `${what}: the bridge answered with ${r.seen.join(', ')}`);
  }
  // The same stand-in with the right proof is let in, so the refusals above are about the proof.
  const ok = await connectCopy(h, 'the real extension', 'Profile 1');
  const session = await connectSession(h, 'session-after-forgeries');
  assert.match((await session.call('read_page')).text, /answered by the real extension/);
  session.close();
  await ok.close();
});

test('a 32 MB call from a session reaches the extension without a long wait', async (t) => {
  // It arrives as one long line in many small pieces; the bridge once searched the whole line
  // again for every piece.
  const h = await makeHome();
  const hub = await startHub(h);
  t.after(async () => { await closeAll(); await stopHub(hub); fs.rmSync(h.home, { recursive: true, force: true }); });
  await connectCopy(h, 'the copy', NAME_A);
  const session = await connectSession(h, 'session-big');
  const r = await session.call('file_upload', { data: 'x'.repeat(32 * 1024 * 1024) });
  session.close();
  assert.match(r.text, /answered by the copy/);
  assert.ok(r.ms < 3000, `took ${r.ms} ms`);
});
