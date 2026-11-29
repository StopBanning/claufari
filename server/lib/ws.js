'use strict';
// Minimal RFC 6455 WebSocket server side, no dependencies.
// Enough for one trusted local peer: text and binary messages, fragmentation,
// ping/pong, close. No extensions (permessage-deflate is never negotiated).

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_MESSAGE = 96 * 1024 * 1024; // screenshots and uploaded files travel as base64

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

class WSConnection extends EventEmitter {
  constructor(socket, { maxMessage = DEFAULT_MAX_MESSAGE } = {}) {
    super();
    this.socket = socket;
    this.maxMessage = maxMessage;
    this.chunks = [];
    this.buffered = 0;
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = 0;
    this.closed = false;
    this.closeSent = false;
    socket.setNoDelay(true);
    socket.on('data', (d) => this._onData(d));
    // A peer whose process quits without a closing handshake only half-closes the connection,
    // and the http server keeps half-closed sockets open, so 'close' would never come: the
    // bridge kept sending requests to an extension that was long gone. End it from here too.
    socket.on('end', () => { this._finish(); try { socket.end(); } catch (e) { /* already gone */ } });
    socket.on('close', () => this._finish());
    socket.on('error', (e) => { this.emit('socket-error', e); this._finish(); });
  }

  get open() { return !this.closed && !this.closeSent; }

  _finish(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code === undefined ? 1006 : code, reason || '');
  }

  // Incoming bytes are kept as a list of chunks and only joined when a whole
  // frame is available, so a multi-megabyte frame is copied once, not per chunk.
  _take(n) {
    if (this.buffered < n) return null;
    if (this.chunks[0].length >= n) {
      const head = this.chunks[0];
      const out = head.subarray(0, n);
      if (head.length === n) this.chunks.shift(); else this.chunks[0] = head.subarray(n);
      this.buffered -= n;
      return out;
    }
    const joined = Buffer.concat(this.chunks, this.buffered);
    this.chunks = joined.length > n ? [joined.subarray(n)] : [];
    this.buffered -= n;
    return joined.subarray(0, n);
  }

  _peek(n) {
    if (this.buffered < n) return null;
    if (this.chunks[0].length >= n) return this.chunks[0].subarray(0, n);
    const joined = Buffer.concat(this.chunks, this.buffered);
    this.chunks = [joined];
    return joined.subarray(0, n);
  }

  _onData(chunk) {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    for (;;) {
      const head = this._peek(2);
      if (!head) return;
      const b0 = head[0];
      const b1 = head[1];
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let headerLen = 2;
      if (len === 126) {
        const h = this._peek(4);
        if (!h) return;
        len = h.readUInt16BE(2);
        headerLen = 4;
      } else if (len === 127) {
        const h = this._peek(10);
        if (!h) return;
        const big = h.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessage)) { this.close(1009, 'message too big'); this.socket.destroy(); return; }
        len = Number(big);
        headerLen = 10;
      }
      if (len > this.maxMessage) { this.close(1009, 'message too big'); this.socket.destroy(); return; }
      const total = headerLen + (masked ? 4 : 0) + len;
      if (this.buffered < total) return;
      const frame = this._take(total);
      let payload = frame.subarray(headerLen + (masked ? 4 : 0));
      if (masked) {
        const mask = frame.subarray(headerLen, headerLen + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      }
      this._onFrame((b0 & 0x80) !== 0, b0 & 0x0f, payload);
      if (this.closed) return;
    }
  }

  _onFrame(fin, opcode, payload) {
    if (opcode === 0x8) { // close
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
      if (!this.closeSent) this._sendFrame(0x8, payload.subarray(0, 2));
      this.closeSent = true;
      this.socket.end();
      this._finish(code, reason);
      return;
    }
    if (opcode === 0x9) { this._sendFrame(0xA, payload); return; } // ping -> pong
    if (opcode === 0xA) { this.emit('pong', payload); return; }

    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) { this._deliver(opcode, payload); return; }
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      return;
    }
    if (opcode === 0x0) { // continuation
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > this.maxMessage) { this.close(1009, 'message too big'); this.socket.destroy(); return; }
      if (fin) {
        const whole = Buffer.concat(this.fragments, this.fragmentBytes);
        const op = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentBytes = 0;
        this._deliver(op, whole);
      }
      return;
    }
    this.close(1002, 'unsupported opcode');
  }

  _deliver(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'));
    else this.emit('binary', payload);
  }

  _sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode;
    this.socket.write(header);
    return this.socket.write(payload);
  }

  send(text) {
    if (!this.open) return false;
    return this._sendFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  ping() {
    if (!this.open) return false;
    return this._sendFrame(0x9, Buffer.alloc(0));
  }

  // Drop the connection at once, without waiting for the peer: for one that stopped answering.
  terminate() {
    if (!this.closed) this.socket.destroy();
  }

  close(code = 1000, reason = '') {
    if (this.closed || this.closeSent) return;
    const r = Buffer.from(reason, 'utf8').subarray(0, 120);
    const payload = Buffer.allocUnsafe(2 + r.length);
    payload.writeUInt16BE(code, 0);
    r.copy(payload, 2);
    this._sendFrame(0x8, payload);
    this.closeSent = true;
    // Give the peer a moment to answer the close, then drop the socket.
    const t = setTimeout(() => { this.socket.destroy(); }, 1500);
    if (t.unref) t.unref();
  }
}

// Attach to an http.Server. `verify(req)` returns true to accept, or a string / false to refuse.
function attach(server, { verify, onConnection, maxMessage } = {}) {
  server.on('upgrade', (req, socket) => {
    const refuse = (status, text) => {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    const key = req.headers['sec-websocket-key'];
    if ((req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) return refuse(400, 'Bad Request');
    let verdict = true;
    try { verdict = verify ? verify(req) : true; } catch (e) { verdict = false; }
    if (verdict !== true) return refuse(403, 'Forbidden');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
    );
    const conn = new WSConnection(socket, { maxMessage });
    onConnection(conn, req);
  });
}

module.exports = { attach, WSConnection, acceptKey };
