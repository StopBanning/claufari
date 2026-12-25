'use strict';
// The quick engine (server/quick): the extension's main program on a stand-in for the browser
// functions it uses. Here Safari itself is a stand-in too, so nothing on this Mac is touched.
//
//   node --test test/quick.test.js

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { spawn } = require('child_process');
const crypto = require('crypto');
const net = require('net');
const { fakeSafari, serveOsa, OSA, fakePanel } = require('./quick-lab.js');

const EXT = path.join(__dirname, '..', 'extension');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function make(safari, storeFile, more) {
  const { createBrowser } = require('../server/quick/browser.js');
  return createBrowser({ osa: safari.osa, storeFile: storeFile || '', extension: EXT, ...more });
}

async function openPage(b, url) {
  const win = await b.browser.windows.create({ url: b.browser.runtime.getURL('start.html'), width: 1200, height: 800 });
  const id = win.tabs[0].id;
  if (url) { await b.browser.tabs.update(id, { url }); await sleep(150); }
  return { win, id };
}

test('every browser function the main program uses exists', () => {
  const b = make(fakeSafari());
  const missing = [];
  for (const file of ['background.js', 'permissions.js']) {
    for (const [name] of fs.readFileSync(path.join(EXT, file), 'utf8').matchAll(/\bB\.[a-zA-Z]+(?:\.[a-zA-Z]+)+/g)) {
      let at = { B: b.browser };
      for (const part of name.split('.')) at = at == null ? undefined : at[part];
      if (at === undefined) missing.push(name);
    }
  }
  b.stop();
  assert.deepStrictEqual([...new Set(missing)], []);
});

test('a tab the engine did not open is refused, and Safari is not even asked', async () => {
  const safari = fakeSafari();
  safari.wins.set(5, { tabs: [{ url: 'https://person.test/', doc: 'x' }] });
  const b = make(safari);
  for (const id of [5, 1, 999]) {
    await assert.rejects(b.browser.tabs.update(id, { url: 'https://a.test/' }));
    await assert.rejects(b.browser.tabs.get(id));
    await assert.rejects(b.browser.windows.remove(id));
    await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 }));
  }
  assert.deepStrictEqual(await b.browser.tabs.query({}), []);
  assert.deepStrictEqual(safari.asked, []);
  b.stop();
});

test('with a tab of the person in Claude\'s window, nothing is done in it', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const { id } = await openPage(b, 'https://a.test/');
  const [real] = safari.wins.values();
  let ran = 0;
  real.tabs[0].answer = () => { ran++; return 'v1'; };
  real.tabs.push({ url: 'https://person.test/', doc: 'p' });
  await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 }), /another tab in Claude's window/);
  await assert.rejects(b.browser.tabs.update(id, { url: 'https://b.test/' }), /another tab in Claude's window/);
  assert.strictEqual(ran, 0);
  await b.browser.windows.remove((await b.browser.windows.getAll({}))[0].id).catch(() => {});
  assert.strictEqual(safari.wins.size, 1, 'the window with the person\'s tab is not closed');
  b.stop();
});

test('the address comes from Safari, not from the page', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const { id } = await openPage(b, 'https://good.test/');
  const [real] = safari.wins.values();
  Object.assign(real.tabs[0], { url: 'https://evil.test/', href: 'https://good.test/' });
  await sleep(70);
  assert.strictEqual((await b.browser.tabs.get(id)).url, 'https://evil.test/');
  b.stop();
});

test('a script meant for one site does not run once the tab shows another', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const { id } = await openPage(b, 'https://good.test/');
  const [real] = safari.wins.values();
  let code = '';
  real.tabs[0].answer = (c) => { code = c; return 'v1'; };
  await b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 });
  assert.match(code, /location\.origin/, 'the page itself is checked too, in the same step');
  Object.assign(real.tabs[0], { url: 'https://evil.test/' });
  await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 }), /moved/);
  b.stop();
});

test('a new document is told apart from a new address in the same one', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const seen = [];
  b.browser.webNavigation.onCommitted.addListener((d) => seen.push('document ' + d.url));
  b.browser.tabs.onUpdated.addListener((id, c) => { if (c.url) seen.push('address ' + c.url); });
  const { id } = await openPage(b, 'https://a.test/one');
  assert.deepStrictEqual(seen, ['document https://a.test/one', 'address https://a.test/one']);
  const [real] = safari.wins.values();
  Object.assign(real.tabs[0], { url: 'https://a.test/two', href: 'https://a.test/two' });
  await sleep(70);
  await b.browser.tabs.get(id);
  assert.deepStrictEqual(seen.slice(2), ['address https://a.test/two']);
  real.tabs[0].doc = 'reloaded';
  await sleep(70);
  await b.browser.tabs.get(id);
  assert.deepStrictEqual(seen.slice(3), ['document https://a.test/two', 'address https://a.test/two']);
  b.stop();
});

test('at rest nothing is asked of Safari', async () => {
  const safari = fakeSafari();
  const b = make(safari, '', { restAfter: 1500 });
  await openPage(b, 'https://a.test/');
  await sleep(3000);
  const before = safari.asked.length;
  await sleep(1500);
  assert.strictEqual(safari.asked.length, before);
  b.stop();
});

test('two sessions have windows of their own, and each window shows its own tabs', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const one = await openPage(b, 'https://a.test/');
  const two = await openPage(b, 'https://b.test/');
  const more = await b.browser.tabs.create({ windowId: one.win.id, url: 'https://c.test/', active: true });
  await sleep(150);
  assert.strictEqual(safari.wins.size, 3, 'every tab of Claude sits in a Safari window of its own');
  assert.deepStrictEqual((await b.browser.tabs.query({ windowId: one.win.id })).map((t) => t.url), ['https://a.test/', 'https://c.test/']);
  assert.deepStrictEqual((await b.browser.tabs.query({ windowId: two.win.id })).map((t) => t.url), ['https://b.test/']);
  await b.browser.tabs.remove(more.id);
  assert.strictEqual(safari.wins.size, 2);
  await b.browser.windows.remove(one.win.id);
  assert.deepStrictEqual([...safari.wins.values()].map((w) => w.tabs[0].url), ['https://b.test/']);
  b.stop();
});

test('a window the person closed is noticed', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const gone = [];
  b.browser.tabs.onRemoved.addListener((id) => gone.push('tab ' + id));
  b.browser.windows.onRemoved.addListener((id) => gone.push('window ' + id));
  const { id, win } = await openPage(b, 'https://a.test/');
  safari.wins.clear();
  await sleep(70);
  await assert.rejects(b.browser.tabs.get(id));
  assert.deepStrictEqual(gone, ['tab ' + id, 'window ' + win.id]);
  b.stop();
});

test('what the engine keeps is private, and its windows are known again after a restart', async () => {
  const dir = fs.mkdtempSync('/tmp/cis-q-');
  const file = path.join(dir, 'quick.json');
  const safari = fakeSafari();
  const first = make(safari, file);
  const { id } = await openPage(first, 'https://a.test/');
  await first.browser.storage.local.set({ kept: { a: 1 } });
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  first.stop({ keepWindows: true });

  const second = make(safari, file);
  await second.ready;
  assert.deepStrictEqual(await second.browser.storage.local.get('kept'), { kept: { a: 1 } });
  assert.strictEqual((await second.browser.tabs.get(id)).url, 'https://a.test/');
  second.stop({ keepWindows: true });

  // Another run of Safari can use the same window numbers for the person's own windows.
  const ask = safari.osa.ask;
  safari.osa.ask = (op, args) => (op === 'pid' ? Promise.resolve(78) : ask(op, args));
  const third = make(safari, file);
  await third.ready;
  assert.deepStrictEqual(await third.browser.tabs.query({}), []);
  third.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the page that asks about a site is never opened as a web page', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  await assert.rejects(b.browser.windows.create({ url: b.browser.runtime.getURL('approve.html') + '?id=1' }));
  assert.deepStrictEqual(safari.asked, []);
  b.stop();
});

// ---- in a page: here a bare JavaScript world stands in for it

const vm = require('node:vm');
function pageWorld(url, strict) {
  const stored = new Map();
  const world = { listeners: {}, document: { readyState: 'complete', title: 'T' }, location: new URL(url), setTimeout, URL, Promise, Date, Math, Object, String, performance: { getEntriesByType: () => [], timeOrigin: 0 },
    sessionStorage: { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) },
    addEventListener(type, fn) { (world.listeners[type] = world.listeners[type] || []).push(fn); }, fetch: async (u) => { await sleep(60); if (/broken/.test(u)) throw new Error('no'); return { status: 404 }; } };
  world.window = world;
  world.stored = stored;
  return vm.createContext(world, { codeGeneration: { strings: !strict, wasm: !strict } });
}

// A tab whose page really runs what it is given.
async function livePage(url, strict, more) {
  const safari = fakeSafari();
  const b = make(safari, '', more);
  const { id } = await openPage(b);
  const [real] = safari.wins.values();
  const go = (to, keep) => {
    const next = pageWorld(to, strict);
    if (real.world) { for (const fn of real.world.listeners.pagehide || []) fn({}); if (keep) for (const [k, v] of real.world.stored) next.stored.set(k, v); }
    real.world = next;
    real.tabs[0].url = to;
  };
  const ask = safari.osa.ask;
  const sent = []; // what the looks carried
  safari.osa.ask = async (op, args) => {
    if (op === 'look') sent.push(args.code);
    const run = (code) => { const r = vm.runInContext(code, real.world); return typeof r === 'string' ? r : null; };
    if (op === 'go') { go(args.url); return null; }
    if (op === 'look' && real.world) return { url: real.tabs[0].url, page: run(args.code) };
    if (op === 'js') return { url: real.tabs[0].url, r: run(args.code) };
    return ask(op, args);
  };
  await b.browser.tabs.update(id, { url });
  await sleep(200);
  return { b, id, go, sent, world: () => real.world };
}

test('an answer is not lost when the page moves on right after it', async () => {
  const { b, id, go } = await livePage('https://a.test/');
  const asked = b.browser.scripting.executeScript({ target: { tabId: id }, func: async () => { await null; return { ok: 'sent' }; } });
  setTimeout(() => go('https://a.test/next', true), 0);
  assert.deepStrictEqual((await asked)[0].result, { ok: 'sent' });
  b.stop();
});

// The function javascript_tool sends into a page, from the extension's own source.
const pageEval = (() => {
  const source = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  const from = source.indexOf('  async function pageEval(');
  return vm.runInThisContext(`(${source.slice(from, source.indexOf('\n  }\n', from) + 4)})`);
})();

test('code runs on a site that forbids evaluating text, with the same answers', async () => {
  const { b, id } = await livePage('https://a.test/', true);
  const js = async (code) => (await b.browser.scripting.executeScript({ target: { tabId: id }, func: pageEval, args: [code, 5000, 'r1'], world: 'MAIN' }))[0].result;
  assert.deepStrictEqual(await js('document.title + "!"'), { ok: true, text: 'T!' });
  assert.deepStrictEqual(await js('window.mine = 41; const a = 1; window.mine + a'), { ok: true, text: '42' });
  assert.deepStrictEqual(await js('const r = await Promise.resolve(7); r * 2'), { ok: true, text: '14' });
  assert.deepStrictEqual(await js('window.mine'), { ok: true, text: '41' }, 'run once, and in the page itself');
  assert.deepStrictEqual(await js('window.n = (window.n || 0) + 1; for (const x of [1]) { window.n += x }'), { ok: true, text: 'undefined' });
  assert.deepStrictEqual(await js('window.n'), { ok: true, text: '2' }, 'run once');
  assert.match((await js('nothing.here')).text, /^ReferenceError: /);
  assert.match((await js('this is not code')).text, /^SyntaxError: /);
  b.stop();
});

test('an answer that is lost for good says so, and not that nothing was done', async () => {
  const { b, id, go } = await livePage('https://a.test/');
  const asked = b.browser.scripting.executeScript({ target: { tabId: id }, func: () => new Promise(() => {}) });
  setTimeout(() => go('https://b.test/'), 30);
  await assert.rejects(asked, /moved on before it answered/);
  b.stop();
});

test('the requests a page makes are reported', async () => {
  const { b, id } = await livePage('https://a.test/');
  const seen = [];
  const R = b.browser.webRequest;
  R.onBeforeRequest.addListener((d) => seen.push(['asked', d.method, d.url, d.tabId === id]));
  R.onCompleted.addListener((d) => seen.push(['done', d.statusCode, d.url]));
  R.onErrorOccurred.addListener((d) => seen.push(['failed', d.url]));
  await b.browser.scripting.executeScript({ target: { tabId: id }, func: () => { fetch('/api', { method: 'post' }); fetch('https://x.test/broken').catch(() => {}); } });
  assert.deepStrictEqual(seen, [['asked', 'POST', 'https://a.test/api', true], ['asked', 'GET', 'https://x.test/broken', true]], 'known as soon as the script has run');
  await sleep(300);
  assert.deepStrictEqual(seen.slice(2), [['done', 404, 'https://a.test/api'], ['failed', 'https://x.test/broken']]);
  b.stop();
});

test('a script registered for new pages goes in with the first look at one', async () => {
  const { b, id, sent } = await livePage('https://a.test/');
  const hook = fs.readFileSync(path.join(EXT, 'page-hook.js'), 'utf8').trim();
  await b.browser.scripting.registerContentScripts([{ id: 'cis-early', js: ['page-hook.js'], world: 'MAIN' }]);
  sent.length = 0;
  await b.browser.tabs.update(id, { url: 'https://a.test/two' });
  await sleep(300);
  const with_ = sent.map((code) => code.includes(hook));
  assert.strictEqual(with_[0], true);
  assert.strictEqual(with_[with_.length - 1], false, 'and not with every look after that');
  b.stop();
});

// ---- one page that does not answer

// Window 1 never answers a script; everything else is answered at once.
const HANGS = [process.execPath, '-e', `let b='';process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);
  if(m.w===1&&(m.op==='js'||m.op==='look'))return;process.stdout.write(JSON.stringify({id:m.id,ok:m.op+m.w})+'\\n')}});process.stdin.on('end',()=>process.exit(0))`];

test('a page that holds Safari does not hold up the other tabs, and can be closed', async () => {
  const osa = require('../server/quick/osa.js').startOsa(HANGS);
  let settled = false;
  const stuck = osa.ask('js', { w: 1 }).catch((e) => { settled = e.code; });
  const began = Date.now();
  assert.deepStrictEqual(await Promise.all([osa.ask('js', { w: 2 }), osa.ask('close', { w: 1 }), osa.ask('js', { w: 3 })]), ['js2', 'close1', 'js3']);
  assert.ok(Date.now() - began < 2500, `${Date.now() - began} ms`);
  assert.strictEqual(settled, false);
  osa.stop();
  await stuck;
  assert.ok(settled);
});

test('a tab whose page hangs is still there, at its address, and is not asked again and again', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const { id } = await openPage(b, 'https://a.test/');
  await sleep(1700);
  const ask = safari.osa.ask;
  safari.osa.ask = async (op, args) => { const r = await ask(op, args); if (op === 'look') throw Object.assign(new Error('x'), { code: 'stuck' }); return r; };
  safari.asked.length = 0;
  for (let i = 0; i < 5; i++, await sleep(70)) assert.strictEqual((await b.browser.tabs.get(id)).url, 'https://a.test/');
  assert.strictEqual(safari.asked.filter((op) => op === 'look').length, 1);
  b.stop();
});

test('a page held up by a script can still be reloaded, and does not slow the list of tabs', async () => {
  const safari = fakeSafari();
  const b = make(safari);
  const { id } = await openPage(b, 'https://a.test/');
  const ask = safari.osa.ask;
  const asked = [];
  safari.osa.ask = (op, args) => { asked.push(op); return op === 'js' || op === 'look' ? new Promise(() => {}) : ask(op, args); };
  b.browser.scripting.executeScript({ target: { tabId: id }, func: () => { for (;;); } }).catch(() => {});
  await sleep(1100);
  asked.length = 0;
  const began = Date.now();
  assert.deepStrictEqual((await b.browser.tabs.query({})).map((t) => t.url), ['https://a.test/']);
  await b.browser.tabs.reload(id);
  assert.ok(Date.now() - began < 200);
  assert.ok(asked.includes('go'));
  b.stop();
});

test('a refused picture says what to turn on', async (t) => {
  t.after(() => { delete process.env.CIS_QUICK_CAPTURE; });
  const safari = fakeSafari();
  const b = make(safari);
  const { id, win: { id: windowId } } = await openPage(b, 'https://a.test/');
  [...safari.wins.values()][0].tabs[0].answer = () => 'v[1000,750]';
  process.env.CIS_QUICK_CAPTURE = JSON.stringify(['/usr/bin/false']);
  await assert.rejects(b.browser.tabs.captureVisibleTab(windowId), /Screen & System Audio Recording/);
  // No picture is taken of a window that has become the person's.
  const mark = path.join(os.tmpdir(), 'cis-shot-' + process.pid);
  process.env.CIS_QUICK_CAPTURE = JSON.stringify(['/bin/sh', '-c', 'touch "$0"', mark]);
  [...safari.wins.values()][0].tabs.push({ url: 'https://mine.test/' });
  await assert.rejects(b.browser.tabs.captureVisibleTab(windowId), /another tab/);
  assert.ok(!fs.existsSync(mark), String(id));
  b.stop();
});

test('requests for one page keep their order', async () => {
  const osa = require('../server/quick/osa.js').startOsa(HANGS);
  const got = [];
  await Promise.all(['js', 'look', 'js', 'bounds'].map((op) => osa.ask(op, { w: 2 }).then((r) => got.push(r))));
  assert.deepStrictEqual(got, ['js2', 'look2', 'js2', 'bounds2']);
  osa.stop();
});

// ---- the script osascript runs; nothing here talks to Safari

const SCRIPT = path.join(__dirname, '..', 'server', 'quick', 'safari.js');
function runScript(file, input) {
  return new Promise((resolve) => {
    const proc = spawn('/usr/bin/osascript', ['-l', 'JavaScript', file], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); }, 5000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
    proc.stdin.end(input);
  });
}

test('the script ends when the engine is gone', async () => {
  assert.strictEqual((await runScript(SCRIPT, '')).code, 0);
});

test('the script says 0 when Safari is not running, and survives a request it does not know', async () => {
  const dir = fs.mkdtempSync('/tmp/cis-q-');
  const file = path.join(dir, 'safari.js');
  fs.writeFileSync(file, fs.readFileSync(SCRIPT, 'utf8').replaceAll('com.apple.Safari', 'test.no.such.app'));
  const { code, out } = await runScript(file, '{"id":1,"op":"pid"}\n{"id":2,"op":"look","w":1,"pid":1}\n{"id":3,"op":"nonsense"}\n{"id":4,"op":"pid","note":"\\u017elu\\u0165"}\n');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(code, 0);
  const got = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(got.map((m) => [m.id, m.ok, m.code]), [[1, 0, undefined], [2, undefined, 'gone'], [3, undefined, 'other'], [4, 0, undefined]]);
});

// While macOS asks whether Claude may control Safari, or Safari shows a question of its own, a
// request waits, and is carried out later even when nobody waits for it any more. So the first one
// is a harmless question, and no window is asked for before Safari has answered.
test('a window is asked for only once Safari has answered a question', () => {
  const said = [];
  const list = () => [{ tabs: () => [{ url: () => 'about:blank#tok' }], id: () => 5 }];
  Object.defineProperty(list, 'length', { get() { said.push('count'); return 1; } });
  const app = { windows: list, launch() {}, Document: () => ({ make() { said.push('make'); } }) };
  const mac = { NSRunningApplication: { runningApplicationsWithBundleIdentifier: () => ({ count: '1', objectAtIndex: () => ({ processIdentifier: 7 }) }) } };
  const ops = new Function('ObjC', '$', 'Application', 'delay', fs.readFileSync(SCRIPT, 'utf8') + '\nreturn ops;')({ import() {} }, mac, () => app, () => {});
  assert.strictEqual(ops.open({ token: 'tok' }), 5);
  assert.deepStrictEqual(said, ['count', 'make']);
});

// ---- the bridge starts the engine

const HUB = path.join(__dirname, '..', 'server', 'hub.js');
const hmac = (token, message) => crypto.createHmac('sha256', token).update(message).digest('hex');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function until(fn, ms = 8000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await fn(); if (v) return v; } return null; }

// Those a failed test left behind are ended too, so nothing runs on after the tests.
const labs = new Set();
test.after(async () => { for (const h of labs) await h.end(); });

async function lab(extra) {
  const home = fs.mkdtempSync('/tmp/cis-q-');
  const h = { home, port: await freePort(), token: crypto.randomBytes(32).toString('hex'), safari: fakeSafari() };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: h.port, token: h.token, autoUpdate: false }), { mode: 0o600 });
  const served = await serveOsa(path.join(home, 'osa.sock'), h.safari.osa.ask);
  h.env = { ...process.env, CIS_HOME: home, CIS_NO_LAUNCH: '1', CIS_QUICK: '1', CIS_QUICK_OSA: JSON.stringify(OSA), CIS_QUICK_SOCK: path.join(home, 'osa.sock'), ...extra };
  h.log = () => { try { return fs.readFileSync(path.join(home, 'hub.log'), 'utf8'); } catch (e) { return ''; } };
  h.hub = () => { h.proc = spawn(process.execPath, [HUB], { env: h.env, stdio: 'ignore' }); return until(() => fs.existsSync(path.join(home, 'hub.pid'))); };
  labs.add(h);
  h.end = async () => { labs.delete(h); if (h.proc) h.proc.kill('SIGTERM'); await sleep(100); served.close(); fs.rmSync(home, { recursive: true, force: true }); };
  return h;
}

// A Claude session, as the bridge sees one.
async function session(h, id) {
  const socket = net.connect(path.join(h.home, 'hub.sock'));
  const waiting = new Map();
  let buf = '';
  let n = 1;
  socket.setEncoding('utf8');
  socket.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.type === 'result') waiting.get(m.id)(m); } });
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('error', reject); });
  socket.write(JSON.stringify({ type: 'hello', clientId: id, name: id }) + '\n');
  const send = (msg) => new Promise((resolve) => { const k = n++; waiting.set(k, resolve); socket.write(JSON.stringify({ ...msg, id: k }) + '\n'); });
  return { call: (tool, args) => send({ type: 'call', tool, args, waitMs: 500, timeoutMs: 20000 }), status: () => send({ type: 'status', waitMs: 500 }), end: () => socket.destroy() };
}

// Safari's own extension, as far as the bridge can tell.
async function extension(h, more) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/bridge`, { headers: { Origin: 'safari-web-extension://stand-in' } });
  await new Promise((resolve) => {
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'challenge') ws.send(JSON.stringify({ type: 'hello', proof: hmac(h.token, 'ext|' + m.nonce), nonce: 'n', version: 't', browser: 'Safari', profile: 'a'.repeat(32), ...more }));
      else if (m.type === 'welcome') resolve();
      else if (m.type === 'request') ws.send(JSON.stringify({ type: 'response', id: m.id, ok: true, result: { content: [{ type: 'text', text: 'the extension' }] } }));
    };
  });
  return ws;
}

const textOf = (r) => (r.result && r.result.content ? r.result.content.map((c) => c.text).join('') : r.error ? r.error.message : JSON.stringify(r));

test('without the extension, a call starts the engine and is answered', async () => {
  const h = await lab();
  try {
    await h.hub();
    const s = await session(h, 'one');
    const r = await s.call('tabs_context', { createIfEmpty: true });
    assert.match(textOf(r), /"tabId"/);
    assert.strictEqual(h.safari.wins.size, 1);
    assert.strictEqual((await s.status()).result.quick, true);
    s.end();
    assert.ok(await until(() => h.safari.wins.size === 0, 9000), 'its window is closed when the session has ended');
  } finally { await h.end(); }
});

test('a bridge that ends because nobody is left closes the windows first', async () => {
  const h = await lab({ CIS_IDLE_EXIT_MS: '300' });
  try {
    await h.hub();
    const s = await session(h, 'one');
    await s.call('tabs_context', { createIfEmpty: true });
    assert.strictEqual(h.safari.wins.size, 1);
    s.end();
    assert.ok(await until(() => h.proc.exitCode !== null, 4000));
    assert.strictEqual(h.safari.wins.size, 0);
  } finally { await h.end(); }
});

test('without CIS_QUICK nothing of this happens', async () => {
  const h = await lab({ CIS_QUICK: '' });
  try {
    await h.hub();
    const s = await session(h, 'one');
    assert.strictEqual((await s.call('tabs_context', { createIfEmpty: true })).error.code, 'not-connected');
    assert.deepStrictEqual(h.safari.asked, []);
    s.end();
  } finally { await h.end(); }
});

test('when the extension connects, the engine closes its windows and stops', async () => {
  const h = await lab();
  let ws = null;
  try {
    await h.hub();
    const s = await session(h, 'one');
    await s.call('tabs_context', { createIfEmpty: true });
    ws = await extension(h);
    assert.ok(await until(() => h.safari.wins.size === 0));
    assert.strictEqual(textOf(await s.call('tabs_context', {})), 'the extension');
    assert.strictEqual((await s.status()).result.quick, false);
    s.end();
  } finally { if (ws) ws.close(); await h.end(); }
});

test('after a bridge restart the session has its tab again', async () => {
  const h = await lab();
  try {
    await h.hub();
    const one = await session(h, 'one');
    const tab = JSON.parse(textOf(await one.call('tabs_context', { createIfEmpty: true }))).tabs[0].tabId;
    await one.call('navigate', { tabId: tab, url: 'https://a.test/' });
    await sleep(700); // the record of open windows is written shortly after
    const old = h.proc;
    old.kill('SIGTERM');
    await until(() => old.exitCode !== null && !fs.existsSync(path.join(h.home, 'hub.pid')));
    assert.strictEqual(h.safari.wins.size, 1, 'the window stays open meanwhile');
    await h.hub();
    const again = await session(h, 'one');
    const tabs = JSON.parse(textOf(await again.call('tabs_context', {}))).tabs;
    assert.deepStrictEqual(tabs.map((t) => [t.tabId, t.url]), [[tab, 'https://a.test/']]);
    again.end();
  } finally { await h.end(); }
});

test('after a bridge restart two sessions on the same page each have their own tab again', async () => {
  const h = await lab();
  const names = ['one', 'two'];
  const tabsOf = async (s, args) => JSON.parse(textOf(await s.call('tabs_context', args))).tabs.map((t) => t.tabId);
  try {
    await h.hub();
    const before = [];
    for (const n of names) before.push(await tabsOf(await session(h, n), { createIfEmpty: true }));
    assert.notDeepStrictEqual(before[0], before[1]);
    await sleep(700);
    const old = h.proc;
    old.kill('SIGTERM');
    await until(() => old.exitCode !== null && !fs.existsSync(path.join(h.home, 'hub.pid')));
    await h.hub();
    const after = [];
    for (const n of names) after.push(await tabsOf(await session(h, n), {}));
    assert.deepStrictEqual(after, before);
  } finally { await h.end(); }
});

test('a bridge that ends right after a page change loses no tab', async () => {
  const h = await lab();
  try {
    await h.hub();
    const one = await session(h, 'one');
    const tab = JSON.parse(textOf(await one.call('tabs_context', { createIfEmpty: true }))).tabs[0].tabId;
    await sleep(700);
    await one.call('navigate', { tabId: tab, url: 'https://a.test/' });
    const old = h.proc;
    old.kill('SIGTERM'); // before the new address is in the record of open windows
    await until(() => old.exitCode !== null && !fs.existsSync(path.join(h.home, 'hub.pid')));
    await h.hub();
    const again = await session(h, 'one');
    const tabs = JSON.parse(textOf(await again.call('tabs_context', {}))).tabs;
    assert.deepStrictEqual(tabs.map((t) => [t.tabId, t.url]), [[tab, 'https://a.test/']]);
  } finally { await h.end(); }
});

test('a session that holds the bridge itself leaves no window behind', async () => {
  const h = await lab({ CIS_BRIDGE_INSIDE: '1' });
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'mcp-server.js')], { env: h.env, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    const say = (m) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    say({ id: 2, method: 'tools/call', params: { name: 'tabs_context', arguments: { createIfEmpty: true } } });
    assert.ok(await until(() => /"id":2/.test(out), 20000));
    assert.match(out, /tabId/);
    assert.strictEqual(h.safari.wins.size, 1);
    proc.stdin.end();
    const began = Date.now();
    await until(() => proc.exitCode !== null);
    assert.ok(Date.now() - began < 1900, 'and it ends before Claude loses patience');
    assert.strictEqual(h.safari.wins.size, 0);
  } finally { proc.kill(); await h.end(); }
});

// ---- Stop

// What background.js hears when the person presses Stop on the page.
function stopsHeard(b) {
  const heard = [];
  b.browser.runtime.onMessage.addListener((msg, sender) => { heard.push([msg.type, sender.tab.id, sender.url]); });
  return heard;
}

test('after Stop was pressed on the page, the next script does not run there', async () => {
  const { b, id, world } = await livePage('https://a.test/');
  const heard = stopsHeard(b);
  world().__cisStop = true;
  await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: id }, func: () => { window.done = 1; } }), (e) => e.code === 'stopped' && /pressed Stop/.test(e.message));
  assert.strictEqual(world().done, undefined, 'nothing was done');
  assert.deepStrictEqual(heard, [['cis-stop', id, 'https://a.test/']], 'told once, from that tab');
  // Whether Claude may go on is for background.js to say; the marker has to be redrawn meanwhile.
  await b.browser.scripting.executeScript({ target: { tabId: id }, func: () => { window.done = 1; } });
  assert.strictEqual(world().done, 1);
  b.stop();
});

test('Stop is noticed within two seconds without any call', async () => {
  const { b, id, world } = await livePage('https://a.test/');
  const heard = stopsHeard(b);
  await sleep(700); // the watching after a page load is over
  world().__cisStop = true;
  for (let i = 0; i < 20 && !heard.length; i++) await sleep(100);
  assert.deepStrictEqual(heard.map((h) => h[0]), ['cis-stop'], String(id));
  b.stop();
});

test('Stop pressed in one tab holds back a call in another after a quiet time', async () => {
  const { b, id, world } = await livePage('https://a.test/', false, { stopEvery: 1e6 });
  const { id: other } = await openPage(b, 'https://b.test/');
  const heard = stopsHeard(b);
  await sleep(1600);
  world().__cisStop = true;
  await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: other }, func: () => 1 }), /pressed Stop/);
  assert.deepStrictEqual(heard.map((h) => h[1]), [id]);
  b.stop();
});

test('page code finds a way to say Stop while it loads, and the page keeps its own names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-page-'));
  for (const name of ['manifest.json', 'content.js', 'page-hook.js', 'pointers.js']) fs.copyFileSync(path.join(EXT, name), path.join(dir, name));
  const { b, id, world } = await livePage('https://a.test/', false, { extension: dir });
  fs.writeFileSync(path.join(dir, 'say.js'), 'globalThis.lent = globalThis.browser; globalThis.press = () => lent.runtime.sendMessage({ type: "cis-stop" });');
  const own = { mine: true };
  world().browser = own;
  const file = 'say.js';
  await b.browser.scripting.executeScript({ target: { tabId: id }, files: [file] });
  assert.strictEqual(world().browser, own);
  delete world().browser;
  await b.browser.scripting.executeScript({ target: { tabId: id }, files: [file] });
  assert.ok(!('browser' in world()), 'nothing is left behind');
  const heard = stopsHeard(b);
  world().lent.runtime.sendMessage({ type: 'something-else' });
  await b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 });
  world().press();
  await assert.rejects(b.browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 }), /pressed Stop/);
  assert.strictEqual(heard.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
  b.stop();
});

// ---- the bridge's part: the windows that ask

// A session whose answers come as plain text.
async function talk(h, id) {
  const s = await session(h, id);
  return { end: s.end, call: async (tool, args) => ({ text: textOf(await s.call(tool, args)) }) };
}

async function askingLab(more) {
  const h = await lab();
  h.panel = fakePanel(h.home);
  h.config = (extra) => fs.writeFileSync(path.join(h.home, 'config.json'), JSON.stringify({ port: h.port, token: h.token, autoUpdate: false, approvalWaitMs: 4000, promptCommandForTests: h.panel.file, ...more, ...extra }), { mode: 0o600 });
  h.config();
  await h.hub();
  return h;
}
const theTab = (h) => [...h.safari.wins.values()][0].tabs[0];

test('the person is asked about a site in a window of the Mac, and the answer is kept', async () => {
  const h = await askingLab();
  const s = await talk(h, 'ask');
  const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  const click = s.call('javascript_tool', { action: 'javascript_exec', tabId, text: '1' });
  assert.ok(await until(() => h.panel.asked().length === 1));
  assert.deepStrictEqual(h.panel.asked(), ['--approve a.test']);
  h.panel.reply('always');
  assert.doesNotMatch((await click).text, /read-only/);
  s.end();
  await h.end();
});

test('Stop: a window asks once, only it lets Claude go on, and a new bridge still knows', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  const s = await talk(h, 'stop');
  const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  theTab(h).stop = true;
  assert.ok(await until(() => h.panel.asked().includes('--stopped')), 'the window is there by itself');
  const held = await s.call('read_page', { tabId });
  assert.match(held.text, /pressed Stop/);
  assert.match(held.text, /safari_status/);
  assert.doesNotMatch(held.text, /toolbar/);
  h.panel.reply('none');
  await sleep(500);
  await s.call('read_page', { tabId });
  await sleep(300);
  assert.strictEqual(h.panel.asked().length, 1, 'refused calls do not nag');
  assert.match((await s.call('safari_status', {})).text, /STOPPED/);
  assert.ok(await until(() => h.panel.asked().length === 2), 'asked for, it comes again');
  h.panel.reply('none');
  await sleep(300);
  s.end();
  h.proc.kill('SIGTERM');
  await sleep(400);
  await h.hub();
  const later = await talk(h, 'later');
  assert.match((await later.call('safari_status', {})).text, /STOPPED/, 'a new bridge has not forgotten');
  assert.ok(await until(() => h.panel.asked().length === 3));
  h.panel.reply('resume');
  assert.ok(await until(async () => /Not stopped/.test((await later.call('safari_status', {})).text)));
  later.end();
  await h.end();
});

test('going on with "ask me again" takes the kept answers back', async () => {
  const h = await askingLab();
  const s = await talk(h, 'again');
  const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  h.panel.reply('always');
  assert.doesNotMatch((await s.call('javascript_tool', { action: 'javascript_exec', tabId, text: '1' })).text, /read-only/);
  theTab(h).stop = true;
  assert.ok(await until(() => h.panel.asked().includes('--stopped')));
  h.panel.reply('resume-ask');
  assert.ok(await until(async () => /Not stopped/.test((await s.call('safari_status', {})).text)));
  h.panel.reply('keep');
  assert.match((await s.call('javascript_tool', { action: 'javascript_exec', tabId, text: '1' })).text, /read-only/);
  assert.strictEqual(h.panel.asked().filter((a) => a === '--approve a.test').length, 2);
  s.end();
  await h.end();
});

test('a Stop resumed from the real extension does not come back with the next bridge', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  const s = await talk(h, 'one');
  const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  theTab(h).stop = true;
  assert.ok(await until(() => h.panel.asked().includes('--stopped')));
  const ws = await extension(h);
  ws.send(JSON.stringify({ type: 'stop', on: false, at: Date.now() + 1 }));
  await sleep(300);
  assert.ok(!h.panel.open(), 'its window goes too');
  ws.close();
  s.end();
  h.proc.kill('SIGTERM');
  await sleep(400);
  await h.hub();
  const later = await talk(h, 'later');
  assert.match((await later.call('safari_status', {})).text, /Not stopped/);
  later.end();
  await h.end();
});

test('an extension that connects already resumed takes the kept Stop away too', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  const s = await talk(h, 'one');
  const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  theTab(h).stop = true;
  assert.ok(await until(() => h.panel.asked().includes('--stopped')));
  assert.ok(fs.existsSync(path.join(h.home, 'quick-stop.json')));
  const ws = await extension(h, { stopped: false, stoppedAt: Date.now() });
  await sleep(300);
  assert.ok(!h.panel.open(), 'the window goes');
  assert.ok(!fs.existsSync(path.join(h.home, 'quick-stop.json')));
  ws.close();
  s.end();
  await h.end();
});

test('saved answers survive a restart, and one changed by hand does not count', async () => {
  const h = await askingLab({ approvalWaitMs: 1500 });
  const visit = async (id, url) => {
    const s = await talk(h, id);
    const { tabId } = JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0];
    await s.call('navigate', { tabId, url });
    const r = await s.call('javascript_tool', { action: 'javascript_exec', tabId, text: '1' });
    s.end();
    return r.text;
  };
  const again = async () => { h.proc.kill('SIGTERM'); await sleep(400); await h.hub(); };
  h.panel.reply('always');
  assert.doesNotMatch(await visit('one', 'https://a.test/'), /read-only/);
  await again();
  assert.doesNotMatch(await visit('two', 'https://a.test/'), /read-only/);
  assert.strictEqual(h.panel.asked().length, 1, 'not asked again');
  h.proc.kill('SIGTERM');
  await sleep(400);
  const file = path.join(h.home, 'quick.json');
  const before = fs.readFileSync(file, 'utf8');
  assert.ok(before.includes('a.test'));
  fs.writeFileSync(file, before.replaceAll('a.test', 'b.test'));
  await h.hub();
  assert.match(await visit('three', 'https://b.test/'), /read-only/);
  await h.end();
});

// ---- what Safari or the Mac does not allow yet

// safari_status as a Claude session gets it, through the server itself.
function askServer(h) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'mcp-server.js')], { env: h.env, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const send = (m) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (m.id === 1) send({ id: 2, method: 'tools/call', params: { name: 'safari_status', arguments: {} } });
        if (m.id === 2) { proc.kill(); resolve(m.result.content.map((c) => c.text).join('\n')); }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  });
}
const aTab = async (s) => JSON.parse((await s.call('tabs_context', { createIfEmpty: true })).text).tabs[0].tabId;
async function timed(p) { const t = Date.now(); const r = await p; return { ...r, ms: Date.now() - t }; }

test('without the two boxes a call fails at once and says which; a window shows them and goes by itself', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  h.safari.may.not = 'javascript';
  const s = await talk(h, 'boxes');
  const tabId = await aTab(s);
  const r = await timed(s.call('navigate', { tabId, url: 'https://a.test/' }));
  assert.match(r.text, /Advanced > "Show features for web developers".*Developer > "Allow JavaScript from Apple Events"/s);
  assert.match(r.text, /small window/);
  assert.ok(r.ms < 3000, `${r.ms} ms`);
  assert.ok(await until(() => h.panel.asked().includes('--boxes')));
  assert.match(await askServer(h), /quick start.*NOT READY: two boxes/s);
  assert.strictEqual(h.panel.asked().length, 1, 'one window, not two');
  await sleep(1300);
  assert.ok(h.panel.open(), 'it stays while a box is missing');
  h.safari.may.not = '';
  assert.ok(await until(() => !h.panel.open(), 2000), 'gone within two seconds');
  assert.match((await s.call('navigate', { tabId, url: 'https://a.test/' })).text, /a\.test/);
  const status = await askServer(h);
  assert.match(status, /quick start/i);
  assert.doesNotMatch(status, /two boxes|toolbar|Extension 0/i);
  s.end();
  await h.end();
});

test('without the two boxes a call that names no tab hears it too, and keeps its tab', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  h.safari.may.not = 'javascript';
  const s = await talk(h, 'unnamed');
  const tabId = await aTab(s);
  const r = await timed(Promise.race([s.call('navigate', { url: 'https://a.test/' }), sleep(6000).then(() => ({ text: 'no answer' }))]));
  assert.match(r.text, /Allow JavaScript from Apple Events/);
  assert.ok(r.ms < 3000, `${r.ms} ms`);
  await s.call('read_page', { tabId });
  await sleep(500);
  assert.match((await s.call('tabs_context', {})).text, new RegExp(String(tabId)), 'the tab is still the chat\'s');
  const closed = await s.call('tabs_close', { tabId });
  assert.match(closed.text, /^Closed tab/, 'closing needs nothing from the page');
  assert.doesNotMatch((await s.call('tabs_context', {})).text, new RegExp(String(tabId)));
  s.end();
  await h.end();
});

test('"Not now" keeps the window away for that chat, not for the next one', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  h.safari.may.not = 'javascript';
  const s = await talk(h, 'one');
  const tabId = await aTab(s);
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  assert.ok(await until(() => h.panel.open()));
  h.panel.reply('not-now');
  assert.ok(await until(() => !h.panel.open()));
  await sleep(200);
  const r = await s.call('navigate', { tabId, url: 'https://a.test/2' });
  assert.match(r.text, /Allow JavaScript from Apple Events/);
  assert.doesNotMatch(r.text, /small window/);
  await sleep(300);
  assert.strictEqual(h.panel.asked().length, 1);
  const other = await talk(h, 'two');
  await other.call('navigate', { tabId: await aTab(other), url: 'https://a.test/' });
  assert.ok(await until(() => h.panel.asked().length === 2));
  s.end(); other.end();
  await h.end();
});

test('a box unticked halfway ends the running call within three seconds', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  const s = await talk(h, 'half');
  const tabId = await aTab(s);
  await s.call('navigate', { tabId, url: 'https://a.test/' });
  const waiting = timed(s.call('wait_for', { tabId, text: 'never there', timeout: 20 }));
  await sleep(500);
  h.safari.may.not = 'javascript';
  const r = await waiting;
  assert.match(r.text, /Allow JavaScript from Apple Events/);
  assert.ok(r.ms < 3500, `${r.ms} ms`);
  s.end();
  await h.end();
});

test('while Safari shows a question of its own, nobody is told to quit it', async () => {
  const h = await askingLab({ allowedSites: ['a.test'] });
  const s = await talk(h, 'silent');
  await aTab(s);
  h.safari.may.not = 'silent';
  const said = await askServer(h);
  assert.match(said, /not answering its tab and window requests/);
  assert.match(said, /a question.*password/s);
  assert.match(said, /[Oo]nly if there is none/);
  s.end();
  await h.end();
});

test('while macOS still asks whether Claude may control Safari, the answer says so', async () => {
  const osa = require('../server/quick/osa.js').startOsa(['/bin/sleep', '5'], 300);
  await assert.rejects(osa.ask('open', { token: 'x' }), (e) => e.code === 'asking');
  osa.stop();
  const safari = fakeSafari();
  safari.may.not = 'automation';
  const told = [];
  const b = make(safari, '', { onRefused: (what, text) => told.push([what, text]) });
  await assert.rejects(openPage(b), /Automation/);
  assert.strictEqual(told[0][0], 'automation');
  b.stop();
});

test('when macOS does not let Claude control Safari, that is what is said', async () => {
  const h = await askingLab();
  h.safari.may.not = 'automation';
  const s = await talk(h, 'mac');
  const r = await timed(s.call('tabs_context', { createIfEmpty: true }));
  assert.match(r.text, /Privacy & Security > Automation/);
  assert.ok(r.ms < 3000);
  assert.deepStrictEqual(h.panel.asked(), [], 'the two boxes would not help');
  assert.match(await askServer(h), /NOT READY: macOS does not let Claude control Safari/);
  h.safari.may.not = '';
  assert.doesNotMatch(await askServer(h), /NOT READY/, 'allowed since, and nothing had to be tried first');
  s.end();
  await h.end();
});
