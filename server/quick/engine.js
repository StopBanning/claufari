'use strict';
// The quick engine: Claufari without its Safari extension. It runs the extension's own programs,
// unmodified, on a stand-in for the browser functions they use (browser.js), and connects to the
// bridge the way the extension does. The bridge starts it on a thread when no extension is
// connected, and stops it when one is. See docs/design/quick-start.md.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { parentPort } = require('worker_threads');
const { paths, readConfig } = require('../lib/config.js');
const { startOsa } = require('./osa.js');
const { createBrowser } = require('./browser.js');
const { OffscreenCanvas, createImageBitmap } = require('./picture.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const ORIGIN = 'safari-web-extension://quick';

const config = readConfig();
const tell = (msg) => { if (parentPort) parentPort.postMessage(msg); };
const osa = startOsa();
const quick = createBrowser({ osa, storeFile: path.join(paths().home, 'quick.json'), extension: EXTENSION, onRefused: (what, text, tab) => tell({ type: 'refused', what, text, tab }) });

const say = (text) => tell({ type: 'log', text: String(text).slice(0, 400) });
process.on('unhandledRejection', (e) => say('unhandled: ' + (e && e.stack || e)));
process.on('uncaughtException', (e) => say('uncaught: ' + (e && e.stack || e)));

// Asked to stop, it closes Claude's windows first, unless the person wants them kept.
if (parentPort) {
  parentPort.on('message', async (msg) => {
    if (msg && msg.type === 'missing') { tell({ type: 'missing', what: await quick.missing() }); return; }
    if (!msg || msg.type !== 'stop') return;
    await quick.stop({ keepWindows: msg.keepWindows }).catch(() => {});
    osa.stop();
    process.exit(0);
  });
}

const PlainWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends PlainWebSocket {
  constructor(url) { super(url, { headers: { Origin: ORIGIN } }); }
};
globalThis.browser = quick.browser;
globalThis.OffscreenCanvas = OffscreenCanvas;
globalThis.createImageBitmap = createImageBitmap;
globalThis.CIS_CONFIG = { port: config.port, token: config.token };

// The manifest's list, but for the extension's own config.js, which holds its copy of the secret.
for (const file of ['gif.js', 'permissions.js', 'background.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), { filename: file });
}
