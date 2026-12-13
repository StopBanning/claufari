'use strict';
// With no network the bridge's update check fails, and is not counted as a check. It must still
// wait before trying again (docs/design/auto-update.md: "it runs again within the hour"), not
// run git ls-remote, which can take 30 s, every minute.
//
//   node --test test/update-offline.test.js
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const HUB = path.join(__dirname, '..', 'server', 'hub.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('offline, the update check is not run again every minute', async () => {
  const home = fs.mkdtempSync('/tmp/cis-upd-');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(home, 'git.log');
  // A git that has no network: every call fails, as ls-remote does offline.
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> "${log}"\necho "fatal: unable to access: Could not resolve host" >&2\nexit 128\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: await freePort(), token: crypto.randomBytes(32).toString('hex') }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'source'), home + '\n');
  // The bridge looks every CIS_UPDATE_QUIET_MS (at most a minute): 150 ms here stands for a minute.
  const hub = spawn(process.execPath, [HUB], { env: { ...process.env, PATH: bin + ':' + process.env.PATH, CIS_HOME: home, CIS_NO_LAUNCH: '1', CIS_UPDATE_EVERY_MS: '0', CIS_UPDATE_QUIET_MS: '150' }, stdio: 'ignore' });
  try {
    await sleep(2500);
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => /ls-remote/.test(l)).length : 0;
    assert.ok(calls >= 1, 'the update check never ran');
    assert.strictEqual(calls, 1, `git ls-remote ran ${calls} times in 2.5 s`);
  } finally {
    hub.kill('SIGTERM');
    await sleep(200);
    fs.rmSync(home, { recursive: true, force: true });
  }
});
