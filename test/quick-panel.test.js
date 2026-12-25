'use strict';
// The quick start's own windows (server/quick/panel.js), built and pressed without being seen.
//   node --test test/quick-panel.test.js

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PANEL = path.join(__dirname, '..', 'server', 'quick', 'panel.js');
function drive(press, ...args) {
  const r = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, 'quick-panel-driver.js'), PANEL, press, ...args], { encoding: 'utf8', timeout: 15000 });
  let shown = {};
  try { shown = JSON.parse(r.stderr.slice(0, r.stderr.lastIndexOf('}') + 1)); } catch (e) { shown = { error: r.stderr }; }
  return { ...shown, answer: r.stdout.trim() };
}
const mac = { skip: process.platform !== 'darwin' && 'macOS only' };

test('the question names the site and gives the answer that was pressed', mac, () => {
  const once = drive('Once', '--approve', 'shop.example');
  assert.deepStrictEqual(once.texts, ['Claude wants to click and type on', 'shop.example', 'Until you allow it, Claude can only read this site.']);
  assert.deepStrictEqual(once.buttons, ['Keep read-only', 'Once', 'Always']);
  assert.deepStrictEqual(once.enabled, [false, false, false], 'a click already on its way presses nothing');
  assert.strictEqual(once.answer, 'once');
  assert.strictEqual(drive('Always', '--approve', 'shop.example').answer, 'always');
  assert.strictEqual(drive('Keep read-only', '--approve', 'shop.example').answer, 'keep');
});

test('closing the question means no answer', mac, () => {
  assert.strictEqual(drive('close', '--approve', 'shop.example').answer, 'none');
  assert.strictEqual(drive('close', '--stopped').answer, 'none');
});

test('the site name is passed as data', mac, () => {
  const mark = path.join(os.tmpdir(), 'cis-panel-' + process.pid);
  const nasty = `a"'\\ & (do shell script "touch ${mark}") & \`$(touch ${mark})\``.slice(0, 80);
  const r = drive('Keep read-only', '--approve', nasty);
  assert.strictEqual(r.texts[1], nasty);
  assert.strictEqual(r.answer, 'keep');
  assert.ok(!fs.existsSync(mark));
});

test('the stopped window lets Claude continue only when that is pressed', mac, () => {
  const stopped = drive('Keep stopped', '--stopped');
  assert.deepStrictEqual(stopped.texts, ['Claude is stopped in Safari.']);
  assert.deepStrictEqual(stopped.buttons, ['Keep stopped', 'Let Claude continue']);
  assert.strictEqual(stopped.answer, 'none');
  assert.strictEqual(drive('Let Claude continue', '--stopped').answer, 'resume');
  assert.strictEqual(drive('Let Claude continue', '--stopped', 'tick').answer, 'resume-ask');
});

test('the window about the two boxes says what to do and what it means', mac, () => {
  const boxes = drive('Not now', '--boxes');
  assert.deepStrictEqual(boxes.texts, [
    'Two boxes to tick in Safari',
    'Open Safari, press Command-comma',
    '\u2610 Advanced > Show features for web developers',
    '\u2610 Developer > Allow JavaScript from Apple Events',
    'Safari then asks whether you are sure, and for your password or Touch ID.',
    'The second box also lets other apps you have allowed to control Safari run code in any tab you are signed in to. You can untick it any time; Claufari then stops working.',
  ]);
  assert.deepStrictEqual(boxes.buttons, ['Not now']);
  assert.strictEqual(boxes.answer, 'not-now');
  assert.strictEqual(drive('close', '--boxes').answer, 'not-now');
});

// Safari's settings open in the middle of the screen, or a little above it: seen on a new Mac on
// 25 Dec 2026, where the window about the boxes lay right on top of the box to tick.
test('the window about the two boxes stays clear of the middle of the screen', () => {
  const place = new Function('ObjC', '$', fs.readFileSync(PANEL, 'utf8') + '\nreturn place;')({ import() {} }, {});
  const area = { origin: { x: 100, y: 80 }, size: { width: 1440, height: 790 } };
  const size = { width: 440, height: 268 };
  const boxes = place('--boxes', area, size);
  assert.deepStrictEqual(boxes, { x: 116, y: 96 });
  const site = place('--approve', area, size);
  assert.strictEqual(site.x, 600);
  assert.ok(site.y > 400);
});
