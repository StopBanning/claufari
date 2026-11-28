'use strict';
// Local server for the probe: test pages (one with a strict CSP), a ping endpoint, and a WebSocket.
const http = require('http');
const path = require('path');
const ws = require(path.join(__dirname, '..', '..', 'server', 'lib', 'ws.js'));

const PAGE = (title) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<script src="/page.js"></script></head><body>
<h1>${title}</h1>
<input id="text" type="text" placeholder="type here">
<input id="check" type="checkbox">
<button id="btn">Click me</button>
<a id="link" href="#clicked">link</a>
<input id="file" type="file">
<div id="editable" contenteditable="true" style="border:1px solid #888;min-height:2em"></div>
</body></html>`;

const PAGE_JS = `window.pageGlobal = 'page-global-value';
(function () {
  var events = [];
  function log(id, e) {
    events.push(id + ':' + e.type + ':' + (e.isTrusted ? 'T' : 'u') + (e.inputType ? ':' + e.inputType : ''));
    document.documentElement.setAttribute('data-events', events.join(','));
  }
  document.addEventListener('DOMContentLoaded', function () {
    ['text', 'check', 'btn', 'link', 'editable', 'file'].forEach(function (id) {
      var el = document.getElementById(id);
      ['click', 'input', 'beforeinput', 'change', 'keydown', 'focus'].forEach(function (t) {
        el.addEventListener(t, function (e) { log(id, e); });
      });
    });
  });
})();`;

function start(onEvent) {
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/ping') {
      res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
      return res.end('pong origin=' + (req.headers.origin || 'none'));
    }
    if (url === '/page.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(PAGE_JS); }
    if (url === '/plain.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE('probe plain')); }
    if (url === '/csp.html') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'" });
      return res.end(PAGE('probe csp'));
    }
    res.writeHead(404); res.end('not found');
  });
  ws.attach(server, {
    verify: () => true,
    onConnection: (conn, req) => {
      onEvent({ from: 'server', kind: 'ws-connected', origin: req.headers.origin || null, url: req.url });
      conn.send('hello from server');
      conn.on('message', (m) => { try { onEvent({ from: 'ws', ...JSON.parse(m) }); } catch (e) { onEvent({ from: 'ws', raw: m.slice(0, 200) }); } });
      conn.on('close', (code) => onEvent({ from: 'server', kind: 'ws-closed', code }));
    },
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}
module.exports = { start };
