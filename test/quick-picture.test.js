'use strict';
// The quick start's pictures: drawn by the Mac itself, from osascript, without compiled parts.
//   node --test test/quick-picture.test.js

const test = require('node:test');
const assert = require('node:assert');
const { OffscreenCanvas, createImageBitmap, pageArea } = require('../server/quick/picture.js');

const near = (a, b, by = 6) => a.every((v, i) => Math.abs(v - b[i]) <= by);
const at = (d, w, x, y) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 3));
function pixels(image) {
  const c = new OffscreenCanvas(image.width, image.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(image, 0, 0, image.width, image.height);
  return ctx.getImageData(0, 0, image.width, image.height).data;
}
// 200x100: red, but green in the top left quarter and blue at the bottom right.
async function sample() {
  const c = new OffscreenCanvas(200, 100);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(255, 0, 0)'; ctx.fillRect(0, 0, 200, 100);
  ctx.fillStyle = 'rgb(0, 255, 0)'; ctx.fillRect(0, 0, 100, 50);
  ctx.fillStyle = 'rgb(0, 0, 255)'; ctx.fillRect(150, 75, 50, 25);
  return c.convertToBlob({ type: 'image/png' });
}

test('a picture is cropped and scaled to the asked size, the right way up', async () => {
  const image = await createImageBitmap(await sample());
  assert.deepStrictEqual([image.width, image.height], [200, 100]);
  const all = pixels(image);
  assert.ok(near(at(all, 200, 10, 10), [0, 255, 0]) && near(at(all, 200, 190, 10), [255, 0, 0]) && near(at(all, 200, 190, 95), [0, 0, 255]));
  const c = new OffscreenCanvas(50, 25);
  c.getContext('2d').drawImage(image, 100, 50, 100, 50, 0, 0, 50, 25);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  assert.strictEqual(blob.type, 'image/jpeg');
  assert.deepStrictEqual([...new Uint8Array(await blob.arrayBuffer()).slice(0, 2)], [0xff, 0xd8]);
  const d = c.getContext('2d').getImageData(0, 0, 50, 25).data;
  assert.strictEqual(d.length, 50 * 25 * 4);
  assert.ok(near(at(d, 50, 0, 0), [255, 0, 0]) && near(at(d, 50, 48, 23), [0, 0, 255]), 'nothing from outside the crop');
});

test('scaling a crop mixes in nothing from beside it', async () => {
  const c = new OffscreenCanvas(400, 300);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(0, 0, 0)'; ctx.fillRect(0, 0, 400, 300);
  ctx.fillStyle = 'rgb(255, 255, 255)'; ctx.fillRect(40, 52, 300, 200);
  const image = await createImageBitmap(await c.convertToBlob({ type: 'image/png' }));
  const small = new OffscreenCanvas(97, 63);
  small.getContext('2d').drawImage(image, 40, 52, 300, 200, 0, 0, 97, 63);
  const d = small.getContext('2d').getImageData(0, 0, 97, 63).data;
  for (const [x, y] of [[50, 0], [50, 62], [0, 30], [96, 30]]) assert.ok(at(d, 97, x, y)[0] >= 254, `${x},${y}: ${at(d, 97, x, y)}`);
});

test('strips join into one tall picture without a seam', async () => {
  const image = await createImageBitmap(await sample());
  const strips = [0, 1, 2].map(() => { const c = new OffscreenCanvas(100, 50); c.getContext('2d').drawImage(image, 0, 0, 200, 100, 0, 0, 100, 50); return c.transferToImageBitmap(); });
  const tall = new OffscreenCanvas(100, 150);
  strips.forEach((s, i) => { tall.getContext('2d').drawImage(s, 0, 0, s.width, s.height, 0, i * 50, 100, 50); s.close(); });
  const d = tall.getContext('2d').getImageData(0, 0, 100, 150).data;
  for (const y of [0, 50, 100]) assert.ok(near(at(d, 100, 10, y), [0, 255, 0]) && near(at(d, 100, 98, y + 49), [0, 0, 255]), `strip at ${y}`);
});

test('a recording\'s circle, bar and words are drawn, and words are only words', async () => {
  const c = new OffscreenCanvas(300, 100);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 300, 100);
  ctx.beginPath(); ctx.arc(50, 30, 13, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255, 138, 61, 0.35)'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgb(255, 138, 61)'; ctx.stroke();
  ctx.fillStyle = 'rgba(20, 22, 30, 0.84)'; ctx.fillRect(0, 74, 300, 26);
  ctx.fillStyle = '#fff'; ctx.font = '13px -apple-system, Helvetica'; ctx.textBaseline = 'middle';
  ctx.fillText('Clicked "a\u201d \\ $(x) \u4f60', 10, 87);
  const d = ctx.getImageData(0, 0, 300, 100).data;
  assert.ok(near(at(d, 300, 50, 17), [255, 138, 61], 40), 'the ring');
  assert.ok(near(at(d, 300, 50, 30), [255, 214, 187], 10), 'its inside, see-through');
  assert.ok(near(at(d, 300, 290, 87), [58, 59, 66], 6), 'the bar');
  let light = 0;
  for (let x = 10; x < 150; x++) for (let y = 76; y < 98; y++) if (at(d, 300, x, y)[0] > 200) light++;
  assert.ok(light > 80, `letters (${light} light pixels)`);
});

test('the page is found inside a picture of its window', () => {
  const png = { width: 2560, height: 1800 };
  const win = { width: 1280, height: 900 };
  assert.deepStrictEqual(pageArea(png, win, { width: 1280, height: 848 }), [0, 104, 2560, 1696]);
  assert.deepStrictEqual(pageArea(png, win, { width: 640, height: 424 }), [0, 104, 2560, 1696], 'zoomed to 200%');
  assert.deepStrictEqual(pageArea(png, win, { width: 1000, height: 848 }), [560, 104, 2000, 1696], 'with the sidebar open');
  assert.deepStrictEqual(pageArea(png, win, { width: 1280, height: 900 }), [0, 0, 2560, 1800]);
});

test('a crop that travels with a picture is honoured', async () => {
  const png = await sample();
  const image = await createImageBitmap(new Blob([png], { type: 'image/png;crop=100.50.100.50' }));
  assert.deepStrictEqual([image.width, image.height], [100, 50]);
  const d = pixels(image);
  assert.ok(near(at(d, 100, 0, 0), [255, 0, 0]) && near(at(d, 100, 99, 49), [0, 0, 255]));
});
