'use strict';
// Pictures for the quick engine. Node cannot draw, so this gives background.js the little it uses
// of a browser's OffscreenCanvas and createImageBitmap: it notes what is to be drawn, and draw.js
// has the Mac draw it, all in one go, when the result is wanted.

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const COMMAND = ['/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, 'draw.js')]];
const LIMITS = { timeout: 30000, maxBuffer: 512 * 1024 * 1024 };

function color(text) {
  const hex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (hex) return [...hex.slice(1).map((c) => parseInt(c + c, 16)), 1];
  const n = (/^rgba?\(([^)]*)\)$/.exec(text) || ['', ''])[1].split(',').map(Number);
  if (n.length < 3 || !n.every(Number.isFinite)) throw new Error(`Unknown color ${text}`);
  return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
}

// A picture: PNG bytes, of which only the part `area` counts.
class Picture {
  constructor(bytes, area) {
    if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error('This is not a PNG picture.');
    this.bytes = bytes;
    this.area = area || [0, 0, bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    this.width = this.area[2];
    this.height = this.area[3];
  }
  close() { this.bytes = null; }
}

// The part to use can come with the picture, in its type: "image/png;crop=x.y.width.height". That
// saves packing and unpacking a screenshot once more just to cut Safari's toolbar off.
async function createImageBitmap(blob) {
  const crop = /;crop=(\d+)\.(\d+)\.(\d+)\.(\d+)/.exec(blob.type);
  return new Picture(Buffer.from(await blob.arrayBuffer()), crop && crop.slice(1).map(Number));
}

class Context {
  constructor(canvas) { this.canvas = canvas; this.steps = []; this.fillStyle = '#000'; this.strokeStyle = '#000'; this.lineWidth = 1; this.font = '10px'; this.circle = null; }
  drawImage(image, ...n) {
    const [sx, sy, sw, sh, dx, dy, dw, dh] = n.length === 8 ? n : [0, 0, image.width, image.height, ...n];
    const picture = image instanceof OffscreenCanvas ? image.transferToImageBitmap() : image;
    if (!picture.bytes) throw new Error('This picture was closed.');
    // Its bytes, not the picture itself: that may be closed before the drawing is done.
    this.steps.push({ do: 'image', bytes: picture.bytes, from: [sx + picture.area[0], sy + picture.area[1], sw, sh], to: [dx, dy, dw, dh] });
  }
  fillRect(x, y, w, h) { this.steps.push({ do: 'rect', to: [x, y, w, h], color: color(this.fillStyle) }); }
  beginPath() { this.circle = null; }
  arc(x, y, r) { this.circle = { do: 'circle', x, y, r }; } // whole circles only
  fill() { if (this.circle) this.steps.push({ ...this.circle, color: color(this.fillStyle) }); }
  stroke() { if (this.circle) this.steps.push({ ...this.circle, line: this.lineWidth, color: color(this.strokeStyle) }); }
  // `y` is the middle of the line, which is the only way it is used.
  fillText(text, x, y) { this.steps.push({ do: 'text', text: String(text), x, y, size: parseFloat(this.font) || 10, color: color(this.fillStyle) }); }
  getImageData(x, y, width, height) {
    if (x || y || width !== this.canvas.width || height !== this.canvas.height) throw new Error('Only the whole picture can be read.');
    return { width, height, data: pixelsOf(this.canvas.drawNow('bmp'), width, height) };
  }
}

class OffscreenCanvas {
  constructor(width, height) { this.width = width; this.height = height; this.context = new Context(this); }
  getContext() { return this.context; }
  // The job for draw.js, with its pictures in a folder only this user can look into.
  job(type, quality) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claufari-draw-'));
    const names = new Map();
    const steps = this.context.steps.map(({ bytes, ...step }) => {
      if (!bytes) return step;
      if (!names.has(bytes)) {
        const file = path.join(dir, `${names.size}.png`);
        fs.writeFileSync(file, bytes, { mode: 0o600 });
        names.set(bytes, file);
      }
      return { ...step, file: names.get(bytes) };
    });
    return { input: JSON.stringify({ width: this.width, height: this.height, type, quality, steps }), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }
  drawNow(type) {
    const job = this.job(type);
    try { return checked(execFileSync(...COMMAND, { ...LIMITS, input: job.input, stdio: ['pipe', 'pipe', 'ignore'] })); } finally { job.done(); }
  }
  transferToImageBitmap() { return new Picture(this.drawNow('png')); }
  async convertToBlob({ type, quality } = {}) {
    const kind = type === 'image/jpeg' ? 'jpeg' : 'png';
    const job = this.job(kind, quality);
    try {
      const bytes = await new Promise((resolve, reject) => {
        const child = execFile(...COMMAND, { ...LIMITS, encoding: 'buffer' }, (e, out) => (e ? reject(e) : resolve(out)));
        child.stdin.on('error', () => { /* its end is reported above */ });
        child.stdin.end(job.input);
      });
      return new Blob([checked(bytes)], { type: `image/${kind}` });
    } finally { job.done(); }
  }
}

function checked(bytes) {
  if (bytes.length < 60) throw new Error('The Mac could not draw this picture.');
  return bytes;
}

// The pixels of a 32-bit BMP, as a browser gives them: red, green, blue, alpha, from the top.
function pixelsOf(bmp, width, height) {
  const start = bmp.readUInt32LE(10);
  const rows = bmp.readInt32LE(22);
  if (bmp.readUInt16LE(28) !== 32 || bmp.readInt32LE(18) !== width || Math.abs(rows) !== height) throw new Error('The Mac drew something else than asked.');
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    let from = start + (rows < 0 ? y : height - 1 - y) * width * 4;
    let to = y * width * 4;
    for (let x = 0; x < width; x++, from += 4, to += 4) { out[to] = bmp[from + 2]; out[to + 1] = bmp[from + 1]; out[to + 2] = bmp[from]; out[to + 3] = 255; }
  }
  return out;
}

// Where the page is in a picture of its whole window: [x, y, width, height]. `win` is the window's
// size on screen, `page` what the page says about its own, which counts in larger steps when it is
// zoomed. The toolbar is above it, and Safari's sidebar, if open, to its left.
function pageArea(png, win, page) {
  const zoom = win.width / page.width;
  const bar = win.height - page.height * zoom;
  const fills = bar > -3 && bar < 170; // it is as wide as the window
  const k = fills ? png.width / page.width : png.width / win.width;
  const width = Math.min(png.width, Math.round(page.width * k));
  const height = Math.min(png.height, Math.round(page.height * k));
  return [png.width - width, png.height - height, width, height];
}

// A picture of one window by its number, as PNG bytes, also when other windows cover it. A program
// that takes its place in tests is named by CIS_QUICK_CAPTURE, as a JSON list.
async function takePicture(w) {
  const [command, ...args] = process.env.CIS_QUICK_CAPTURE ? JSON.parse(process.env.CIS_QUICK_CAPTURE) : ['/usr/sbin/screencapture', '-x', '-o', '-t', 'png'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claufari-shot-'));
  const file = path.join(dir, 'window.png');
  try {
    await new Promise((resolve) => execFile(command, [...args, `-l${w}`, file], { timeout: 15000 }, resolve));
    if (!fs.existsSync(file)) throw Object.assign(new Error('No picture came.'), { code: 'picture' });
    return fs.readFileSync(file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { OffscreenCanvas, createImageBitmap, pageArea, takePicture };
