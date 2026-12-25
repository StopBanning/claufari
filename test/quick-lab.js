'use strict';
// Stand-ins for the quick engine's tests: a Safari that is only a list of windows, and the
// connection an engine in another process reaches it (or the test browser) through.

const net = require('net');
const path = require('path');

// Safari as the engine sees it: windows by id, each with its tabs. `href` is what script run in
// the page says its address is, `url` what Safari says.
function fakeSafari() {
  const wins = new Map();
  const asked = [];
  let next = 10;
  const problem = (code, message) => Object.assign(new Error(message || code), { code });
  const one = (w) => {
    const win = wins.get(w);
    if (!win) throw problem('gone');
    if (win.tabs.length !== 1) throw problem('tabs');
    return win.tabs[0];
  };
  const ops = {
    pid: () => 77,
    open: ({ token }) => { const w = next++; wins.set(w, { tabs: [{ url: 'about:blank#' + token, doc: 'd0' }], bounds: { x: 0, y: 0, width: 1000, height: 800 } }); return w; },
    go: ({ w, url }) => { const t = one(w); t.url = url; t.href = url; t.doc = 'd' + next++; return null; },
    look: ({ w }) => { const t = one(w); const href = t.href || t.url; return { url: t.url, page: /^https?:/.test(t.url) ? `complete\n${t.doc}\n${href}\nA title` : null }; },
    url: ({ w }) => one(w).url,
    js: ({ w, code, origin }) => { const t = one(w); if (origin && new URL(t.url).origin !== origin) throw problem('moved'); return { url: t.url, r: t.answer ? t.answer(code) : 'v1' }; },
    bounds: ({ w, width, height }) => { const b = wins.get(w).bounds; if (width) { b.width = width; b.height = height; } return b; },
    front: () => null,
    close: ({ w }) => { one(w); wins.delete(w); return null; },
  };
  return {
    wins, asked,
    osa: { ask: async (op, args) => { asked.push(op); return ops[op](args || {}); }, stop() {} },
  };
}


// Answers the requests that quick-osa.js passes on.
function serveOsa(socketPath, ask) {
  const server = net.createServer((socket) => {
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('error', () => { /* the engine stopped */ });
    socket.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        Promise.resolve().then(() => ask(m.op, m)).then((ok) => ({ id: m.id, ok: ok === undefined ? null : ok }), (e) => ({ id: m.id, err: String(e.message || e), code: e.code || 'other' }))
          .then((r) => { if (!socket.destroyed) socket.write(JSON.stringify(r) + '\n'); });
      }
    });
  });
  return new Promise((resolve) => server.listen(socketPath, () => resolve(server)));
}

// The harness's test browser in Safari's place: safari.js's requests over the rig's commands.
function rigAsSafari(rig) {
  const bounds = new Map();
  const problem = (code) => Object.assign(new Error(code), { code });
  const evaluate = async (tab, js) => {
    const r = await rig.cmd({ cmd: 'eval', tab, js });
    if (r.timeout) return new Promise(() => {}); // as Safari: no answer while the page holds everything up
    return typeof r.value === 'string' ? r.value : null;
  };
  const safari = async (op, m) => {
    if (safari.pace) await new Promise((resolve) => setTimeout(resolve, safari.pace));
    if (op === 'pid') return rig.proc.pid;
    if (op === 'open') {
      const { tab } = await rig.cmd({ cmd: 'open', window: 'new', url: 'about:blank#' + m.token });
      bounds.set(tab, { x: 0, y: 0, width: 1280, height: 900 });
      return tab;
    }
    const { tabs } = await rig.cmd({ cmd: 'tabs' });
    const tab = (tabs || []).find((t) => t.tab === m.w);
    if (!tab) throw problem('gone');
    if (tabs.filter((t) => t.window === tab.window).length !== 1) throw problem('tabs');
    if (op === 'go') { evaluate(m.w, `location.href=${JSON.stringify(m.url)};1`); return null; }
    if (op === 'url') return tab.url;
    if (op === 'look') return { url: tab.url, page: /^https?:/i.test(tab.url) ? await evaluate(m.w, m.code) : null };
    if (op === 'js') { if (m.origin && !tab.url.toLowerCase().startsWith(m.origin + '/')) throw problem('moved'); return { url: tab.url, r: await evaluate(m.w, m.code) }; }
    if (op === 'bounds') { const b = bounds.get(m.w); if (m.width) b.width = m.width; if (m.height) b.height = m.height; return b; }
    if (op === 'picture') { await rig.cmd({ cmd: 'snapshot', tab: m.w, path: m.file }); return null; }
    if (op === 'close') await rig.cmd({ cmd: 'close', tab: m.w });
    return null;
  };
  safari.pace = 0; // ms each question takes; the real Safari needs about 30
  return safari;
}

const OSA = [process.execPath, path.join(__dirname, 'quick-osa.js')];
const CAPTURE = [process.execPath, path.join(__dirname, 'quick-capture.js')];

module.exports = { fakeSafari, serveOsa, rigAsSafari, OSA, CAPTURE };
