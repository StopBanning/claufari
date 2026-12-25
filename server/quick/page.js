'use strict';
// What the quick engine puts into a page of its own: a list of the requests the page makes, in
// place of the browser's webRequest, which Safari's remote control does not offer. It is sent as
// text and runs in the page, so it may use nothing from outside the function. A page can meddle
// with it; that spoils only what is reported about that page.

function recorder() {
  const w = window;
  const all = [];
  let changed = new Set();
  const add = (url, method, type, at) => {
    let full = '';
    try { full = new URL(String(url), location.href).href; } catch (e) { full = String(url); }
    const entry = { i: all.length, u: full.slice(0, 4000), m: String(method || 'GET').toUpperCase().slice(0, 20), t: type, a: at || Date.now(), s: null, e: 0, z: 0 };
    if (all.length > 5000) return entry; // enough is enough
    all.push(entry);
    changed.add(entry);
    return entry;
  };
  const done = (entry, status, at) => {
    if (entry.z) return;
    entry.z = at || Date.now();
    if (status > 0) entry.s = status; else entry.e = 1;
    changed.add(entry);
  };
  // Hands over what is new or has changed since the last time.
  w.__cisNet = () => {
    if (!changed.size) return '';
    const out = [...changed].slice(0, 300);
    for (const entry of out) changed.delete(entry);
    return JSON.stringify(out);
  };

  const plainFetch = w.fetch;
  if (typeof plainFetch === 'function') {
    w.fetch = function fetch(input, init) {
      const answer = plainFetch.apply(this, arguments);
      try {
        const asked = input && typeof input === 'object' && 'url' in input ? input : null;
        const entry = add(asked ? asked.url : input, (init && init.method) || (asked && asked.method), 'xmlhttprequest');
        // An opaque answer (no-cors) has status 0, and is not a failure.
        answer.then((r) => done(entry, r.status || 200), () => done(entry, 0));
      } catch (e) { /* never break the page */ }
      return answer;
    };
  }
  if (typeof w.XMLHttpRequest === 'function') {
    const proto = w.XMLHttpRequest.prototype;
    const { open, send } = proto;
    const asked = new WeakMap();
    proto.open = function (method, url) { try { asked.set(this, [url, method]); } catch (e) { /* as above */ } return open.apply(this, arguments); };
    proto.send = function () {
      try {
        const a = asked.get(this);
        if (a) { const entry = add(a[0], a[1], 'xmlhttprequest'); this.addEventListener('loadend', () => done(entry, this.status), { once: true }); }
      } catch (e) { /* as above */ }
      return send.apply(this, arguments);
    };
  }
}

// What the page says about itself: joined with + because a page can replace JSON.stringify and
// join, while location.href cannot be replaced. The mark tells a new document from the old one.
// What has to be in a new document early (`early`: file texts) goes in with the first look at it.
function lookCode(early) {
  const first = [recorder.toString().replace(/^function recorder/, '(function') + ')();', ...(early || [])].map((code) => `try{${code}\n}catch(e){}`).join('\n');
  return `(function(){if(!window.__cisLook){var m=""+Math.random();window.__cisLook=function(){var f=window.__cisNet;`
    + `return document.readyState+"\\n"+m+"\\n"+location.href+"\\n"+document.title+"\\n"+(f?f():"")};\n${first}\n}return window.__cisLook()})()`;
}

module.exports = { lookCode };
