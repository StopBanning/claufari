'use strict';
// A short conversation with the Accessibility helper, for the command line and the doctor:
// is it there, and has the person allowed it? Tool calls do not come through here; those go
// from the extension through the bridge.

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { paths, readConfig, hmac, safeEqual } = require('./config.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function helperApp() {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'Helpers', 'Claufari Helper.app'),
    path.join(process.env.CIS_APP || path.join(os.homedir(), 'Applications', 'Claufari.app'), 'Contents', 'Helpers', 'Claufari Helper.app'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

// One request to the helper. Rejects when it is not running or does not prove itself.
function ask(op) {
  return new Promise((resolve, reject) => {
    const config = readConfig();
    if (!config) { reject(new Error('no-settings')); return; }
    const socket = net.connect(paths().ax);
    const mine = crypto.randomBytes(16).toString('hex');
    let buffer = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('helper-timeout')); }, 4000);
    const done = (fn, value) => { clearTimeout(timer); socket.destroy(); fn(value); };
    socket.setEncoding('utf8');
    socket.on('error', () => done(reject, new Error('helper-not-running')));
    socket.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        let msg;
        try { msg = JSON.parse(buffer.slice(0, nl)); } catch (e) { msg = {}; }
        buffer = buffer.slice(nl + 1);
        if (msg.type === 'challenge') socket.write(JSON.stringify({ type: 'hello', proof: hmac(config.token, 'axc|' + msg.nonce), nonce: mine }) + '\n');
        else if (msg.type === 'welcome') {
          if (!safeEqual(msg.proof || '', hmac(config.token, 'axh|' + mine))) { done(reject, new Error('helper-failed-its-proof')); return; }
          socket.write(JSON.stringify({ id: 1, op }) + '\n');
        } else if (msg.type === 'result') done(resolve, msg);
        else if (msg.type === 'refused') done(reject, new Error('helper-refused'));
      }
    });
  });
}

// Starts the helper through macOS (so the permission is its own) and waits for it to answer.
async function askStarting(op) {
  try { return await ask(op); } catch (e) { /* start it */ }
  const app = helperApp();
  if (!app) throw new Error('helper-not-installed');
  await new Promise((resolve) => execFile('/usr/bin/open', ['-g', '-j', '-a', app], () => resolve()));
  let last = new Error('helper-unavailable');
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    try { return await ask(op); } catch (e) { last = e; }
  }
  throw last;
}

module.exports = { ask, askStarting, helperApp };
