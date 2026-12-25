'use strict';
// A stand-in for the browser functions the extension's main program uses (`browser.tabs`,
// `browser.scripting` and so on), made of Safari's own remote control. background.js runs on it
// unmodified.
//
// - It knows only windows it opened. Any other number is refused before Safari is asked.
// - Safari's remote control knows a tab only by its place in a window, and places shift. So every
//   tab of Claude sits in a Safari window of its own. To the main program, the tabs of one
//   session still look like one window.
// - A tab's address is what Safari says it is, never what the page says.
// - At rest it asks Safari nothing: it looks at a tab only while it loads, and shortly after
//   something was done in it.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { lookCode, lend } = require('./page.js');
const { pageArea, takePicture } = require('./picture.js');

const BASE = 'safari-web-extension://quick/';
const START = BASE + 'start.html';
const LOOK_EVERY_MS = 80;
const FRESH_MS = 60; // what is known of a tab may be this old
const WATCH_MS = 1500; // how long to keep looking after something was done in a page

const WORDS = {
  tabs: 'There is another tab in Claude\'s window, so nothing was done in it. Tell the person: close that tab or move it to another window, then try again.',
  gone: 'That tab is no longer open.',
  lost: 'The page moved on before it answered. What was asked may well have been done: read the page before doing it again.',
  stopped: 'The person at the Mac pressed Stop, so nothing was done.',
  moved: 'The page moved to another site just now, so nothing was done.',
  stuck: 'The page did not answer. It may be busy, or be showing a system dialog that has to be dismissed in Safari.',
  'no-window': 'Safari did not open a new window. If "Prefer tabs when opening documents" is set to Always in System Settings > Desktop & Dock, choose another setting, then try again.',
  javascript: 'Safari does not let Claufari work in pages, so this could not be finished. Two boxes have to be ticked in Safari\'s settings (Command-comma): first Advanced > "Show features for web developers", then Developer > "Allow JavaScript from Apple Events". Safari then asks whether they are sure, and for their password or Touch ID. Tell the person, and try again when they say it is done.',
  picture: 'macOS gave no picture of Claude\'s window. If this is the first one: System Settings > Privacy & Security > Screen & System Audio Recording, turn on the app Claude runs in, and start that app again',
  automation: 'macOS does not let Claude control Safari, so this could not be finished. Tell the person: System Settings > Privacy & Security > Automation, find the app Claude runs in, click the small arrow beside it, and turn on Safari. Then try again.',
  asking: 'Safari did not answer. The first time, macOS shows a small window that asks whether Claude may control Safari. Tell the person to press Allow there, then try again.',
};
// What the quick start cannot do is said in these words, whoever asks.
const NOT_HERE = 'Not possible in the quick start. The full version of Claufari can do this: https://github.com/StopBanning/claufari#full-version';
const explain = (e) => (e && WORDS[e.code] ? Object.assign(new Error(WORDS[e.code]), { code: e.code }) : e);

function event() {
  const heard = [];
  return {
    addListener: (fn) => { heard.push(fn); },
    removeListener: (fn) => { const i = heard.indexOf(fn); if (i >= 0) heard.splice(i, 1); },
    hasListener: (fn) => heard.includes(fn),
    fire: (...args) => { for (const fn of heard.slice()) { try { fn(...args); } catch (e) { /* one listener must not stop the next */ } } },
  };
}

// The same address can be spelled in more than one way (Safari and the page differ on some).
function plain(url) {
  try { return decodeURI(new URL(url).href); } catch (e) { return String(url); }
}
const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch (e) { return ''; } };

function createBrowser({ osa, storeFile, extension, stopEvery = 1000, restAfter = 60000, onRefused = () => {} }) {
  const tabs = new Map(); // tab id -> { id, win, w, url, title, doc, loading, ... }
  const wins = new Map(); // window id -> { id, tabs: [tab id], active }
  const files = new Map();
  const early = new Map(); // scripts registered for new pages
  let store = {};
  let pid = 0; // the run of Safari our windows belong to
  let next = 1000 + crypto.randomInt(1000000);
  let stopped = false;

  const on = {
    created: event(), updated: event(), removed: event(), replaced: event(), winRemoved: event(),
    before: event(), committed: event(), completed: event(), failed: event(), message: event(),
    request: event(), requestDone: event(), requestFailed: event(),
  };

  // ---- what is kept on disk

  let saved = {};
  if (storeFile) { try { saved = JSON.parse(fs.readFileSync(storeFile, 'utf8')) || {}; } catch (e) { saved = {}; } }
  if (saved.data && typeof saved.data === 'object') store = saved.data;
  function save() {
    if (!storeFile) return;
    const doc = { data: store, pid, next, wins: [...wins.values()].map((v) => ({ id: v.id, active: v.active, tabs: v.tabs.map((id) => ({ id, w: tabs.get(id).w })) })) };
    const tmp = `${storeFile}.${process.pid}.new`;
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, storeFile);
  }

  // Windows from before a restart of the engine, if this is still the same run of Safari.
  async function restore() {
    if (!Array.isArray(saved.wins) || !saved.wins.length || !saved.pid) return;
    let now = 0;
    try { now = await osa.ask('pid', {}); } catch (e) { return; }
    if (now !== saved.pid) return;
    pid = now;
    next = Math.max(next, Number(saved.next) || 0);
    for (const v of saved.wins) {
      wins.set(v.id, { id: v.id, active: v.active, tabs: v.tabs.map((t) => t.id) });
      for (const t of v.tabs) tabs.set(t.id, blankTab(t.id, v.id, t.w));
    }
    for (const t of [...tabs.values()]) { try { await look(t, true); } catch (e) { /* gone ones are dropped by look */ } }
  }

  // ---- tabs and windows

  function blankTab(id, win, w) {
    return { id, win, w, url: START, title: '', doc: '', loading: false, fresh: false, net: new Map(), hangs: 0, seen: 0, running: new Set(), began: 0, goal: '', until: 0, watching: false };
  }
  const shown = (t) => {
    const v = wins.get(t.win);
    return { id: t.id, windowId: t.win, index: v ? v.tabs.indexOf(t.id) : 0, url: t.url, title: t.title, status: t.loading ? 'loading' : 'complete', active: !!v && v.active === t.id, incognito: false };
  };
  function tabOf(id) {
    const t = tabs.get(id);
    if (!t) throw new Error(`No tab with id ${id}.`);
    return t;
  }
  function winOf(id) {
    const v = wins.get(id);
    if (!v) throw new Error(`No window with id ${id}.`);
    return v;
  }

  // The tab is gone, or no longer Claude's.
  function forget(t) {
    if (!tabs.delete(t.id)) return;
    const v = wins.get(t.win);
    if (v) {
      v.tabs = v.tabs.filter((id) => id !== t.id);
      if (v.active === t.id) v.active = v.tabs[v.tabs.length - 1];
      if (!v.tabs.length) wins.delete(v.id);
    }
    save();
    on.removed.fire(t.id, { windowId: t.win, isWindowClosing: !wins.has(t.win) });
    if (!wins.has(t.win)) on.winRemoved.fire(t.win);
  }

  // The Mac or Safari does not allow what Claufari needs. The bridge hears it first: it ends the
  // calls that are waiting, whatever they wait for, and shows the person what is missing.
  async function refused(e, t) {
    if (e.code !== 'javascript' && e.code !== 'automation' && e.code !== 'asking') return;
    onRefused(e.code, WORDS[e.code], t ? t.id : null);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // What is missing now: '' for nothing, null when there is no window of ours to try it in. After
  // a no to controlling Safari there never is one; asking again then shows the person nothing.
  let denied = false;
  async function missing() {
    const [t] = tabs.values();
    if (!t && denied) { try { await osa.ask('may', {}); denied = false; } catch (e) { return e.code === 'automation' ? e.code : null; } }
    if (!t) return null;
    try { await osa.ask('js', { w: t.w, pid, code: '"v"' }); return ''; } catch (e) { return e.code === 'javascript' || e.code === 'automation' ? e.code : null; }
  }

  async function ask(t, op, args) {
    try { return await osa.ask(op, { ...args, w: t.w, pid }); } catch (e) {
      if (e.code === 'gone') forget(t);
      await refused(e, t);
      throw explain(e);
    }
  }

  async function openTab(v) {
    let w;
    try { w = await osa.ask('open', { token: crypto.randomBytes(12).toString('hex') }); pid = await osa.ask('pid', {}); denied = false; } catch (e) { denied = e.code === 'automation'; await refused(e); throw explain(e); }
    const t = blankTab(next++, v.id, w);
    tabs.set(t.id, t);
    v.tabs.push(t.id);
    v.active = t.id;
    return t;
  }

  // ---- loading and addresses

  // A script has been at work in the page for a while: nothing else gets an answer from it.
  const heldUp = (t) => [...t.running].some((r) => Date.now() - r.since > 1000);

  async function addressOnly(t) {
    const url = await ask(t, 'url', {});
    if (/^https?:/i.test(url)) t.url = url;
  }

  // One look at the tab: what changed since the last one is told as a browser would tell it.
  async function look(t, quiet) {
    if (Date.now() - t.seen < FRESH_MS) return;
    if (Date.now() - t.hangs < 3000 || heldUp(t)) return addressOnly(t);
    let seen;
    // The registered scripts are long: they go along only while a new page can turn up.
    try { seen = await ask(t, 'look', { code: lookCode(t.loading && !t.fresh ? [...early.values()].flat().map(readFile) : []) }); } catch (e) {
      // The page holds everything up. The tab is still there, and Safari knows its address.
      if (e.code !== 'stuck') throw e;
      t.hangs = Date.now();
      return addressOnly(t);
    }
    if (tabs.has(t.id)) saw(t, seen, quiet);
  }

  // ---- Stop: the page notes that it was pressed, and says so with its next word

  let stops = 0; // how often it was pressed
  let used = Date.now(); // the last time Claude did something
  let swept = Date.now(); // the last time every page was asked

  const sweep = () => { swept = Date.now(); return Promise.all([...tabs.values()].filter((t) => originOf(t.url)).map((t) => look(t).catch(() => {}))); };
  // Every second while Claude is at work. Later there is nothing to stop, and Safari is left in
  // peace: then the next thing Claude wants to do asks first (notStopped).
  const sweeping = setInterval(() => { if (Date.now() - used < restAfter) sweep(); }, stopEvery);
  if (sweeping.unref) sweeping.unref();

  // Before anything is done after a quiet time: was Stop pressed in one of the other pages?
  async function notStopped() {
    used = Date.now();
    if (Date.now() - swept < 1500) return;
    const before = stops;
    await Promise.race([sweep(), new Promise((resolve) => setTimeout(resolve, 500))]);
    if (stops !== before) throw explain({ code: 'stopped' });
  }

  function saw(t, seen, quiet) {
    t.seen = Date.now();
    if (seen.page && seen.page[0] === '!') {
      seen = { ...seen, page: seen.page.slice(1) };
      stops++;
      on.message.fire({ type: 'cis-stop' }, { tab: shown(t), url: seen.url });
    }
    const say = quiet ? () => {} : (e, ...args) => e.fire(...args);
    const nav = (url) => ({ tabId: t.id, frameId: 0, url, timeStamp: Date.now() });
    if (!/^https?:/i.test(seen.url)) {
      const url = !seen.url || seen.url.startsWith('about:blank') ? START : seen.url;
      // Between two pages Safari has no address for a moment.
      if (t.loading && !t.fresh && url === START && t.goal !== START && Date.now() - t.began < 15000) return;
      if (url !== t.url || t.loading) {
        t.url = url; t.title = ''; t.doc = '';
        if (t.loading) { t.loading = false; say(url === START && t.goal !== START ? on.failed : on.completed, nav(url)); }
        say(on.updated, t.id, { url, status: 'complete' }, shown(t));
      }
      return;
    }
    const from = t.url;
    t.url = seen.url;
    if (seen.page == null) { if (!t.loading) begin(t, seen.url, say); return; } // no document yet
    const [state, doc, href, title, ...net] = seen.page.split('\n');
    if (doc !== t.doc) {
      if (!t.loading) begin(t, seen.url, say);
      t.doc = doc;
      t.fresh = true;
      t.net = new Map();
      say(on.committed, nav(seen.url));
      say(on.updated, t.id, { url: seen.url, status: 'loading' }, shown(t));
    } else if (plain(href) !== plain(seen.url)) {
      // Safari is on its way to another page; the old one is still there.
      if (!t.loading) begin(t, seen.url, say);
      return;
    } else if (plain(seen.url) !== plain(from)) {
      say(on.updated, t.id, { url: seen.url }, shown(t)); // a new address in the same document
      if (t.loading && !t.fresh && plain(seen.url) === plain(t.goal)) t.fresh = true;
    }
    t.title = title || '';
    requests(t, net.join('\n'));
    if (!t.loading) return;
    // A download, or a page that said "nothing new here", leaves the old document in place.
    if (!t.fresh && t.goal && Date.now() - t.began > 2000) {
      t.loading = false;
      say(plain(t.goal) === plain(seen.url) ? on.completed : on.failed, { ...nav(seen.url), error: 'no new page' });
    } else if (t.fresh && state === 'complete') {
      t.loading = false;
      say(on.completed, nav(seen.url));
      say(on.updated, t.id, { status: 'complete', title: t.title }, shown(t));
    }
  }

  // What page.js noted about the page's requests, told as webRequest would tell it.
  function requests(t, text) {
    let list = [];
    try { list = text ? JSON.parse(text) : []; } catch (e) { return; }
    if (!Array.isArray(list)) return;
    for (const r of list) {
      if (!r || typeof r.u !== 'string' || !Number.isInteger(r.i)) continue;
      const known = t.net.get(r.i);
      if (known === 'done') continue;
      const d = { tabId: t.id, frameId: 0, requestId: `${t.id}.${t.doc}.${r.i}`, url: r.u, method: String(r.m), type: String(r.t), timeStamp: Number(r.a) || Date.now() };
      if (!known) { t.net.set(r.i, 'open'); on.request.fire(d); }
      if (!r.z) continue;
      t.net.set(r.i, 'done');
      const end = { ...d, timeStamp: Number(r.z) || Date.now() };
      if (r.e) on.requestFailed.fire({ ...end, error: 'failed' }); else on.requestDone.fire({ ...end, statusCode: Number(r.s) || 0 });
    }
  }

  function begin(t, goal, say) {
    t.loading = true;
    t.fresh = false;
    t.goal = goal;
    t.hangs = 0;
    t.seen = 0;
    t.began = Date.now();
    (say || ((e, ...args) => e.fire(...args)))(on.before, { tabId: t.id, frameId: 0, url: goal || t.url, timeStamp: Date.now() });
    watch(t);
  }

  function watch(t) {
    t.until = Date.now() + WATCH_MS;
    if (t.watching || stopped) return;
    t.watching = true;
    (async () => {
      while (!stopped && tabs.has(t.id) && (Date.now() < t.until || (t.loading && Date.now() - t.began < 90000))) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(10, LOOK_EVERY_MS - (Date.now() - t.seen))));
        try { await look(t); } catch (e) { if (['tabs', 'javascript', 'automation'].includes(e.code)) break; }
      }
      t.watching = false;
    })();
  }

  async function go(t, url) {
    const before = t.doc;
    if (url === START) {
      await ask(t, 'go', { url: 'about:blank' });
      begin(t, START);
      return;
    }
    if (!/^https?:/i.test(url)) throw new Error('Only http and https pages can be opened.');
    const again = plain(url) === plain(t.url);
    await ask(t, 'go', { url });
    // The watcher can have seen the new page already.
    if (t.doc === before) begin(t, again ? '' : url);
  }

  // ---- scripts

  const readFile = (name) => {
    if (!files.has(name)) files.set(name, fs.readFileSync(path.join(extension, path.basename(name)), 'utf8'));
    return files.get(name);
  };

  async function executeScript(what) {
    await notStopped();
    const answer = await runScript(what);
    const { result } = answer[0];
    return result && result.csp === true && what.func ? withoutEval(what) : answer;
  }

  // The site forbids evaluating text as code, and javascript_tool does just that. What Safari is
  // told to run is not bound by it. So the text it wants evaluated goes along as program text, and
  // an `eval` of our own finds it there. A text not sent along yet comes back as a question, before
  // anything of it has run. Node only reads it, to tell whether it is code at all: one bad piece
  // would spoil the whole script. The value of a plain script cannot be had this way, so that
  // counts as "not code", which makes pageEval try it as the body of a function.
  async function withoutEval(what) {
    const ask = 'claufari-wants:';
    const known = [];
    for (let i = 0; i < 25; i++) {
      const table = known.map(([text, code]) => `if(x===${JSON.stringify(text)})${code ? `return (${code}\n)` : 'throw new SyntaxError("This is not JavaScript that can be run.")'};`).join('');
      const answer = await runScript(what, `var eval=function(x){${table}throw new Error(${JSON.stringify(ask)}+x)};`);
      const { result } = answer[0];
      const wanted = result && result.threw && String(result.text).startsWith('Error: ' + ask) ? result.text.slice(7 + ask.length) : null;
      if (wanted == null) return answer;
      let code = null;
      if (wanted.startsWith('(async () => {')) { try { new vm.Script(wanted); code = wanted; } catch (e) { /* not code */ } }
      known.push([wanted, code]);
    }
    throw new Error('This page forbids evaluating code.');
  }

  async function runScript({ target, files: names, func, args }, first) {
    const t = tabOf(target.tabId);
    if (target.frameIds && target.frameIds.some((id) => id !== 0)) throw new Error(NOT_HERE);
    const origin = originOf(t.url);
    if (!origin) throw new Error('There is no website in this tab.');
    const run = async (code) => {
      let got;
      const mine = { since: Date.now() };
      t.running.add(mine);
      try { got = await ask(t, 'js', { code, origin }); } finally { t.running.delete(mine); if (tabs.has(t.id)) watch(t); }
      // In front of the answer: how long the page's word about itself is, and that word. It saves
      // the look that nearly always follows.
      let { r } = got;
      const about = /^(\d+):/.exec(r || '');
      if (about) {
        const from = about[0].length;
        const page = r.slice(from, from + Number(about[1]));
        r = r.slice(from + Number(about[1]));
        if (page && tabs.has(t.id)) saw(t, { url: got.url, page });
      }
      if (r === 'm') throw explain({ code: 'moved' });
      if (r === 'x') throw explain({ code: 'stopped' });
      return r;
    };
    if (names) {
      for (const name of names) await run(lend(readFile(name)) + '\n;"v"');
      return [{ frameId: 0, result: null }];
    }
    const key = '__cis' + crypto.randomBytes(8).toString('hex');
    const guard = `if(location.origin!==${JSON.stringify(origin)})return "m";`;
    // The page may go to another one right after it has answered (Enter sends a form): then the
    // answer waits in the page's session storage, where the next page of that site has it.
    const keep = 'addEventListener("pagehide",function(){try{if(k in window&&window[k]!=="w")sessionStorage.setItem(k,window[k])}catch(e){}});';
    const say = 'function s(x){var f=window.__cisLook,n=f?f():"";return n.length+":"+n+x}';
    let r = await run(`(function(){${guard}${say}if(window.__cisStop)return s("x");${first || ''}var k=${JSON.stringify(key)},v;`
      + `try{v=(${func.toString()})(...${JSON.stringify(args || [])})}catch(e){return s("e"+(e&&e.message||e))}`
      + 'if(v&&typeof v.then==="function"){window[k]="w";'
      + keep
      + 'v.then(function(x){window[k]="v"+JSON.stringify(x)},function(e){window[k]="e"+(e&&e.message||e)});return s("w")}'
      + 'return s("v"+JSON.stringify(v))})()');
    // The answer of a script that takes its time waits in the page under a name only we know.
    for (let wait = 1; r === 'w'; wait = Math.min(wait * 1.6 + 4, 60)) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (stopped) throw new Error('The quick engine has stopped.');
      try {
        r = await run(`(function(){${guard}${say}var k=${JSON.stringify(key)},r=window[k];if(r===undefined){try{r=sessionStorage.getItem(k);sessionStorage.removeItem(k)}catch(e){}if(r==null)return "g"}`
          + 'if(r!=="w")delete window[k];return s(r)})()');
      } catch (e) { throw e.code === 'moved' ? explain({ code: 'lost' }) : e; }
    }
    if (typeof r !== 'string' || r[0] === 'g') throw explain({ code: 'lost' });
    if (r[0] === 'e') throw new Error(r.slice(1));
    const value = r.slice(1);
    let result = null;
    if (value && value !== 'undefined') { try { result = JSON.parse(value); } catch (e) { throw new Error('The page gave an answer that could not be read.'); } }
    return [{ frameId: 0, result }];
  }

  // ---- the functions themselves

  const manifest = JSON.parse(readFile('manifest.json'));
  const showWin = async (v, options) => {
    const t = tabs.get(v.active) || tabs.get(v.tabs[0]);
    const b = await ask(t, 'bounds', {});
    const out = { id: v.id, left: b.x, top: b.y, width: b.width, height: b.height, state: 'normal', type: 'normal', focused: false, incognito: false, kept: true };
    if (options && options.populate) out.tabs = v.tabs.map((id) => shown(tabs.get(id)));
    return out;
  };
  const closeTab = async (t) => {
    try { await osa.ask('close', { w: t.w, pid }); } catch (e) { /* closed already, or the person has a tab in it: then it stays */ }
    forget(t);
  };

  let ready = Promise.resolve();
  const browser = {
    notHere: NOT_HERE,
    runtime: {
      getManifest: () => manifest,
      getURL: (p) => BASE + String(p || '').replace(/^\//, ''),
      onMessage: on.message,
    },
    tabs: {
      onCreated: on.created, onUpdated: on.updated, onRemoved: on.removed, onReplaced: on.replaced,
      async get(id) {
        await ready;
        const t = tabOf(id);
        // An error here means "no such tab", and Claude's hold on it would be lost.
        try { await look(t); } catch (e) { /* what is known of it still stands */ }
        return shown(tabOf(id));
      },
      async query(q) {
        await ready;
        const wanted = [...tabs.values()].filter((t) => (q.windowId == null || t.win === q.windowId) && (q.active == null || shown(t).active === q.active));
        for (const t of wanted) { try { await look(t); } catch (e) { /* what is known of it still stands */ } }
        return wanted.filter((t) => tabs.has(t.id)).map(shown);
      },
      async create({ windowId, url }) {
        await ready;
        const v = winOf(windowId);
        const t = await openTab(v);
        save();
        on.created.fire(shown(t));
        if (url && url !== START) await go(t, url);
        return shown(t);
      },
      async update(id, change) {
        await ready;
        const t = tabOf(id);
        if (change.active) { wins.get(t.win).active = t.id; save(); await ask(t, 'front', {}); }
        if (change.url) { if (change.url !== START) await notStopped(); await go(t, change.url); }
        return shown(t);
      },
      async reload(id) {
        await ready;
        const t = tabOf(id);
        if (!originOf(t.url)) return;
        const before = t.doc;
        if (heldUp(t)) await ask(t, 'go', { url: t.url });
        else await ask(t, 'js', { code: 'location.reload();"v"', origin: originOf(t.url) });
        if (t.doc === before) begin(t, '');
      },
      async remove(ids) { await ready; for (const t of [].concat(ids).map(tabOf)) await closeTab(t); },
      // Safari's remote control has no pictures, so the Mac takes one of the window. That the
      // window is still Claude's own is looked at before, and again before anyone sees it.
      async captureVisibleTab(windowId) {
        await ready;
        const t = tabOf(winOf(windowId).active);
        const [{ result }] = await executeScript({ target: { tabId: t.id }, func: () => [innerWidth, innerHeight] });
        const [width, height] = result || [];
        if (!(width > 0 && height > 0)) throw explain({ code: 'lost' });
        const win = await ask(t, 'bounds', {});
        let png;
        try { png = await takePicture(t.w); } catch (e) { throw explain(e); }
        await ask(t, 'bounds', {});
        const area = pageArea({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }, win, { width, height });
        return `data:image/png;crop=${area.join('.')};base64,${png.toString('base64')}`;
      },
    },
    windows: {
      onRemoved: on.winRemoved,
      async get(id, options) { await ready; return showWin(winOf(id), options); },
      async getAll(options) {
        await ready;
        const out = [];
        for (const v of [...wins.values()]) { try { out.push(await showWin(v, options)); } catch (e) { /* closed meanwhile */ } }
        return out;
      },
      async getLastFocused() { throw new Error('Not known here.'); },
      async create({ url, width, height }) {
        await ready;
        // The extension's own pages (such as the question about a site) are not web pages.
        if (url && url !== START && !/^https?:/i.test(url)) throw new Error('Only http and https pages can be opened.');
        const v = { id: next++, tabs: [], active: 0 };
        wins.set(v.id, v);
        let t;
        try { t = await openTab(v); } catch (e) { wins.delete(v.id); throw e; }
        save();
        if (width || height) await ask(t, 'bounds', { width, height });
        if (url && url !== START) await go(t, url);
        return showWin(v, { populate: true });
      },
      async update(id, change) {
        await ready;
        const v = winOf(id);
        const t = tabOf(v.active);
        if (change.width || change.height) await ask(t, 'bounds', { width: change.width, height: change.height });
        if (change.focused) await ask(t, 'front', {});
        return showWin(v);
      },
      async remove(id) { await ready; for (const t of winOf(id).tabs.slice().map(tabOf)) await closeTab(t); },
    },
    webNavigation: {
      onBeforeNavigate: on.before, onCommitted: on.committed, onCompleted: on.completed, onErrorOccurred: on.failed,
      async getAllFrames({ tabId }) { return [{ frameId: 0, parentFrameId: -1, url: tabOf(tabId).url }]; },
    },
    // Safari's remote control does not tell about requests: these come from the page (page.js).
    webRequest: { onBeforeRequest: on.request, onBeforeRedirect: event(), onCompleted: on.requestDone, onErrorOccurred: on.requestFailed },
    scripting: {
      executeScript: async (what) => { await ready; return executeScript(what); },
      // Nothing can run before a page's first scripts here. These go in at the first look at a
      // new page, which is ahead of the scripts it loads late.
      registerContentScripts: async (list) => { for (const s of list) early.set(s.id, s.js || []); },
      unregisterContentScripts: async (which) => { for (const id of (which && which.ids) || [...early.keys()]) early.delete(id); },
    },
    storage: {
      local: {
        async get(key) {
          if (key == null) return JSON.parse(JSON.stringify(store));
          const out = {};
          for (const k of [].concat(key)) if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = JSON.parse(JSON.stringify(store[k]));
          return out;
        },
        async set(values) { Object.assign(store, JSON.parse(JSON.stringify(values))); save(); },
        async setAccessLevel() { /* only this program can read it */ },
      },
    },
    permissions: { contains: async () => true, getAll: async () => ({ origins: ['*://*/*'], permissions: [] }) },
  };

  ready = restore();
  return {
    browser,
    ready,
    missing,
    stop(options) { stopped = true; clearInterval(sweeping); if (options && options.keepWindows) return Promise.resolve(); return Promise.all([...tabs.values()].map(closeTab)).then(() => {}); },
  };
}

module.exports = { createBrowser, START };
