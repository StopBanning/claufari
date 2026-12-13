'use strict';
// Claude may act only on sites the person allowed. test/live.js has nobody to click the approval
// window, so it puts its own throwaway test-site hosts into the bridge's settings file for the
// length of the run, and takes exactly those out again however the run ends: at the end, on
// Ctrl-C or kill, or (after a crash) at the start of the next run. The hosts added are noted in
// live-test-hosts.json beside the settings, so a later run knows what an earlier one left.
const fs = require('fs');
const path = require('path');
const { paths } = require('../server/lib/config.js');

const marker = () => path.join(paths().home, 'live-test-hosts.json');
let added = [];

function edit(add, hosts) {
  const file = paths().config;
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const set = new Set(Array.isArray(cfg.allowedSites) ? cfg.allowedSites : []);
  for (const h of hosts) { if (add) set.add(h); else set.delete(h); }
  if (set.size) cfg.allowedSites = Array.from(set); else delete cfg.allowedSites;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}

function leftover() {
  try { const l = JSON.parse(fs.readFileSync(marker(), 'utf8')); return Array.isArray(l) ? l.map(String) : []; } catch (e) { return []; }
}

function release() {
  const hosts = added.concat(leftover());
  added = [];
  if (hosts.length) edit(false, hosts);
  try { fs.unlinkSync(marker()); } catch (e) { /* none */ }
}

function onSignal(signal) { try { release(); } catch (e) { /* report nothing on the way out */ } process.exit(signal === 'SIGINT' ? 130 : 143); }

function allow(hosts) {
  release(); // whatever an earlier run that crashed left behind
  fs.writeFileSync(marker(), JSON.stringify(hosts) + '\n', { mode: 0o600 });
  added = hosts.slice();
  edit(true, hosts);
  process.once('exit', () => { try { release(); } catch (e) { /* settings file gone */ } });
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
}

module.exports = { allow, release };
