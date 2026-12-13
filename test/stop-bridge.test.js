'use strict';
// The installer stops the previous bridge by the pid in hub.pid. That file outlives a crash or a
// restart of the Mac, when the pid may belong to another program: only a bridge is stopped.
//
//   node --test test/stop-bridge.test.js
const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'stop-bridge.sh');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withPid(cmd, args, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-stop-'));
  const proc = spawn(cmd, args(home), { stdio: 'ignore' });
  await sleep(300);
  fs.writeFileSync(path.join(home, 'hub.pid'), String(proc.pid));
  try { await fn(home, proc); } finally { try { proc.kill('SIGKILL'); } catch (e) { /* gone */ } fs.rmSync(home, { recursive: true, force: true }); }
}

test('a stale hub.pid that now belongs to another program does not stop it', async () => {
  await withPid('sleep', () => ['30'], async (home, proc) => {
    spawnSync('bash', [SCRIPT, home]);
    await sleep(200);
    assert.ok(alive(proc.pid), 'the unrelated program was stopped');
  });
});

test('the bridge named in hub.pid is stopped', async () => {
  await withPid(process.execPath, (home) => {
    fs.mkdirSync(path.join(home, 'server'));
    fs.writeFileSync(path.join(home, 'server', 'hub.js'), 'setInterval(() => {}, 1000);');
    return [path.join(home, 'server', 'hub.js')];
  }, async (home, proc) => {
    const exited = new Promise((r) => proc.once('exit', r));
    spawnSync('bash', [SCRIPT, home]);
    await Promise.race([exited, sleep(2000)]);
    assert.ok(!alive(proc.pid), 'the bridge is still running');
  });
});
