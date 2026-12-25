'use strict';
// After an update the updater asks the doctor whether Safari answers the new copy. Only checks
// about Safari and the chain to it decide that: a missing Claude Code registration or the real
// clicks helper must not make the update say "If Safari stops responding, quit and reopen it".
//
//   node --test test/doctor.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('only Safari checks decide whether Safari answers after an update', () => {
  const doctor = require('../server/doctor.js');
  const ok = [{ ok: true, title: 'Safari is running', area: 'safari' }];
  assert.strictEqual(doctor.safariFailed(ok), false);
  assert.strictEqual(doctor.safariFailed([...ok, { ok: false, title: 'Claude Code does not have the server registered', area: 'other' }]), false);
  assert.strictEqual(doctor.safariFailed([...ok, { ok: 'warn', title: 'a warning', area: 'safari' }]), false);
  assert.strictEqual(doctor.safariFailed([...ok, { ok: false, title: 'The bridge cannot reach the extension', area: 'safari' }]), true);
});

test('the real clicks and updating checks are not Safari checks', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cis-doc-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: await freePort(), token: 'a'.repeat(64), realClicks: true }));
  const saved = { ...process.env };
  Object.assign(process.env, { CIS_HOME: home, CIS_APP: path.join(home, 'Nowhere.app'), CIS_DOCTOR_SKIP_CLAUDE: '1', CIS_NO_LAUNCH: '1' });
  try {
    delete require.cache[require.resolve('../server/doctor.js')];
    const checks = await require('../server/doctor.js').diagnose();
    const clicks = checks.find((c) => /Real clicks/.test(c.title));
    const updates = checks.find((c) => /Updates by itself/.test(c.title));
    assert.ok(clicks && updates, checks.map((c) => c.title).join(' | '));
    assert.strictEqual(clicks.area, 'other');
    assert.strictEqual(updates.area, 'other');
    assert.ok(checks.filter((c) => c.area === 'safari').length >= 3);
  } finally {
    // The doctor starts a bridge to check the chain: stop it with its folder.
    try { process.kill(Number(fs.readFileSync(path.join(home, 'hub.pid'), 'utf8')), 'SIGTERM'); } catch (e) { /* none started */ }
    process.env = saved;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the doctor of a quick start looks for no app and no extension', async () => {
  const { fakeSafari, serveOsa, OSA } = require('./quick-lab.js');
  const home = fs.mkdtempSync('/tmp/cis-dq-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: await freePort(), token: 'a'.repeat(64) }), { mode: 0o600 });
  const served = await serveOsa(path.join(home, 'osa.sock'), fakeSafari().osa.ask);
  const saved = { ...process.env };
  Object.assign(process.env, { CIS_HOME: home, CIS_APP: path.join(home, 'Nowhere.app'), CIS_DOCTOR_SKIP_CLAUDE: '1', CIS_NO_LAUNCH: '1', CIS_QUICK: '1', CIS_QUICK_OSA: JSON.stringify(OSA), CIS_QUICK_SOCK: path.join(home, 'osa.sock') });
  try {
    delete require.cache[require.resolve('../server/doctor.js')];
    const checks = await require('../server/doctor.js').diagnose();
    const all = checks.map((c) => `${c.title} ${c.fix}`).join(' | ');
    assert.ok(checks.some((c) => c.ok === true && /quick start/i.test(c.title)), all);
    assert.doesNotMatch(all, /not installed|install\.sh|extension is switched|Updates by itself/);
  } finally {
    try { process.kill(Number(fs.readFileSync(path.join(home, 'hub.pid'), 'utf8')), 'SIGTERM'); } catch (e) { /* none started */ }
    process.env = saved;
    served.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
