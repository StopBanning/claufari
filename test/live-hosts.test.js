'use strict';
// test/live.js lets its own throwaway test-site hosts act without the approval window, by
// putting them in the settings file for the length of the run. They must come out again
// however the run ends: at the end, on Ctrl-C or kill, and, after a crash, at the next run.
//
//   node --test test/live-hosts.test.js
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function lab(extra) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-live-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(Object.assign({ port: 1, token: 't' }, extra)));
  return { home, cfg: () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) };
}
const load = (home) => { process.env.CIS_HOME = home; delete require.cache[require.resolve('./live-hosts.js')]; return require('./live-hosts.js'); };

test('the hosts are added for the run and exactly those come out again', () => {
  const l = lab({ allowedSites: ['example.com'] });
  const hosts = load(l.home);
  hosts.allow(['127.0.0.1:5001', 'localhost:5002']);
  assert.deepStrictEqual(l.cfg().allowedSites, ['example.com', '127.0.0.1:5001', 'localhost:5002']);
  hosts.release();
  assert.deepStrictEqual(l.cfg().allowedSites, ['example.com']);
  fs.rmSync(l.home, { recursive: true, force: true });
});

test('hosts left by a run that crashed are removed when the next run starts', () => {
  const l = lab({ allowedSites: ['example.com'] });
  load(l.home).allow(['127.0.0.1:5001', 'localhost:5002']); // and then the run died
  const next = load(l.home);
  next.allow(['127.0.0.1:6001']);
  assert.deepStrictEqual(l.cfg().allowedSites, ['example.com', '127.0.0.1:6001']);
  next.release();
  assert.deepStrictEqual(l.cfg().allowedSites, ['example.com']);
  fs.rmSync(l.home, { recursive: true, force: true });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`a run stopped with ${signal} takes its hosts out`, async () => {
    const l = lab({});
    const child = spawn(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, 'live-hosts.js'))}).allow(['127.0.0.1:5001']); console.log('ready'); setInterval(() => {}, 1000);`], { env: { ...process.env, CIS_HOME: l.home }, stdio: ['ignore', 'pipe', 'inherit'] });
    const ready = await Promise.race([new Promise((resolve) => child.stdout.once('data', () => resolve(true))), new Promise((resolve) => child.once('exit', () => resolve(false))), new Promise((resolve) => setTimeout(() => resolve(false), 5000))]);
    if (!ready) { child.kill('SIGKILL'); assert.fail('the stand-in run did not start'); }
    assert.deepStrictEqual(l.cfg().allowedSites, ['127.0.0.1:5001']);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(signal);
    await exited;
    assert.strictEqual(l.cfg().allowedSites, undefined, JSON.stringify(l.cfg()));
    fs.rmSync(l.home, { recursive: true, force: true });
  });
}
