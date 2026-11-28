// Claufari: a small animated-GIF encoder for session recordings.
// Each frame gets its own 256-colour palette (median cut over a 15-bit histogram) and is
// compressed with GIF's LZW variant. No dependencies; runs in the background page.

globalThis.CISGif = (() => {
  'use strict';

  // rgba: Uint8ClampedArray of width*height*4. Returns { palette: Uint8Array(768), indices: Uint8Array(n) }.
  function quantize(rgba, pixels) {
    const hist = new Uint32Array(32768);
    for (let i = 0, o = 0; i < pixels; i++, o += 4) {
      hist[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)]++;
    }
    const all = [];
    for (let c = 0; c < 32768; c++) if (hist[c]) all.push(c);

    const describe = (colors) => {
      let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0, weight = 0;
      for (let i = 0; i < colors.length; i++) {
        const c = colors[i];
        const r = c >> 10, g = (c >> 5) & 31, b = c & 31;
        if (r < rMin) rMin = r; if (r > rMax) rMax = r;
        if (g < gMin) gMin = g; if (g > gMax) gMax = g;
        if (b < bMin) bMin = b; if (b > bMax) bMax = b;
        weight += hist[c];
      }
      const dr = rMax - rMin, dg = gMax - gMin, db = bMax - bMin;
      const channel = dg >= dr && dg >= db ? 1 : dr >= db ? 0 : 2;
      return { colors, weight, spread: Math.max(dr, dg, db), channel };
    };

    let boxes = [describe(all)];
    while (boxes.length < 256) {
      let pick = -1;
      let best = 0;
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.colors.length < 2) continue;
        const score = (box.spread + 1) * Math.sqrt(box.weight);
        if (score > best) { best = score; pick = i; }
      }
      if (pick < 0) break;
      const box = boxes[pick];
      const shift = box.channel === 0 ? 10 : box.channel === 1 ? 5 : 0;
      box.colors.sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
      let half = box.weight / 2;
      let cut = 0;
      for (; cut < box.colors.length - 1; cut++) {
        half -= hist[box.colors[cut]];
        if (half <= 0) break;
      }
      cut = Math.min(Math.max(cut + 1, 1), box.colors.length - 1);
      boxes.splice(pick, 1, describe(box.colors.slice(0, cut)), describe(box.colors.slice(cut)));
    }

    const palette = new Uint8Array(768);
    const lookup = new Uint8Array(32768);
    for (let i = 0; i < boxes.length; i++) {
      let r = 0, g = 0, b = 0, w = 0;
      for (const c of boxes[i].colors) {
        const n = hist[c];
        r += ((c >> 10) << 3 | 4) * n;
        g += (((c >> 5) & 31) << 3 | 4) * n;
        b += ((c & 31) << 3 | 4) * n;
        w += n;
        lookup[c] = i;
      }
      if (w) { palette[i * 3] = Math.round(r / w); palette[i * 3 + 1] = Math.round(g / w); palette[i * 3 + 2] = Math.round(b / w); }
    }
    const indices = new Uint8Array(pixels);
    for (let i = 0, o = 0; i < pixels; i++, o += 4) {
      indices[i] = lookup[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)];
    }
    return { palette, indices };
  }

  // GIF-flavoured LZW with 8-bit symbols; returns the bytes already split into sub-blocks.
  function compress(indices) {
    const MIN = 8;
    const CLEAR = 1 << MIN;
    const END = CLEAR + 1;
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    let size = MIN + 1;
    let next = END + 1;
    let table = new Map();
    const emit = (code) => {
      buffer |= code << bits;
      bits += size;
      while (bits >= 8) { bytes.push(buffer & 255); buffer >>>= 8; bits -= 8; }
    };
    emit(CLEAR);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const symbol = indices[i];
      const key = (prefix << 8) | symbol;
      const known = table.get(key);
      if (known !== undefined) { prefix = known; continue; }
      emit(prefix);
      if (next === 4096) {
        emit(CLEAR);
        next = END + 1;
        size = MIN + 1;
        table = new Map();
      } else {
        if (next >= (1 << size)) size++;
        table.set(key, next++);
      }
      prefix = symbol;
    }
    emit(prefix);
    emit(END);
    if (bits > 0) bytes.push(buffer & 255);

    const out = [MIN];
    for (let i = 0; i < bytes.length; i += 255) {
      const n = Math.min(255, bytes.length - i);
      out.push(n);
      for (let j = 0; j < n; j++) out.push(bytes[i + j]);
    }
    out.push(0);
    return out;
  }

  const u16 = (n) => [n & 255, (n >> 8) & 255];

  function header(width, height) {
    return Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      ...u16(width), ...u16(height), 0x70, 0, 0, // no global colour table
      0x21, 0xFF, 0x0B, 0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2E, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00, // loop forever
    ]);
  }

  // One frame as bytes: graphic control, image descriptor, local palette, compressed pixels.
  function frame(rgba, width, height, delayMs) {
    const { palette, indices } = quantize(rgba, width * height);
    const delay = Math.max(2, Math.round((delayMs || 800) / 10));
    const head = [0x21, 0xF9, 0x04, 0x04, ...u16(delay), 0x00, 0x00, 0x2C, 0, 0, 0, 0, ...u16(width), ...u16(height), 0x87];
    const body = compress(indices);
    const out = new Uint8Array(head.length + 768 + body.length);
    out.set(head, 0);
    out.set(palette, head.length);
    out.set(body, head.length + 768);
    return out;
  }

  const trailer = () => Uint8Array.from([0x3B]);

  function join(parts) {
    let total = 0;
    for (const part of parts) total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }

  // frames: [{ rgba, width, height, delayMs }], all the same size. Returns a Uint8Array.
  function encode(frames) {
    const { width, height } = frames[0];
    return join([header(width, height), ...frames.map((f) => frame(f.rgba, width, height, f.delayMs)), trailer()]);
  }

  return { encode, header, frame, trailer, join, quantize, compress };
})();
