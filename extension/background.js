// Claufari: background page.
//
// Connects to the local bridge (a WebSocket on 127.0.0.1, authenticated both ways with a
// secret created on this Mac), receives tool calls from Claude sessions, and carries them
// out with the WebExtension APIs. It never acts on a tab that is not in scope: a tab is in
// scope when Claude opened it in its own window, or when the person shared it from the
// toolbar button.

/* global browser, chrome */
(() => {
  'use strict';

  const B = globalThis.browser || globalThis.chrome;
  const CFG = globalThis.CIS_CONFIG || { port: 0, token: '' };
  const MANIFEST = B.runtime.getManifest();
  const START_URL = B.runtime.getURL('start.html');
  const MAX_IMAGE_EDGE = 1568;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = (t) => ({ type: 'text', text: String(t) });
  const done = (...parts) => ({ content: parts.filter((p) => p !== '' && p != null).map((p) => (typeof p === 'string' ? text(p) : p)) });

  class ToolError extends Error {}
  // An error whose words include the page's own (names on the page, what it announced, what a
  // script threw): the server labels it as page text, as it does every result that reads a page.
  const pageError = (message) => Object.assign(new ToolError(message), { fromPage: true });

  // A short in-memory trace of browser events, to diagnose behaviour in real Safari.
  // It holds ids and event names only: no addresses or titles of the person's own tabs.
  const trace = [];
  function note(event, data) {
    trace.push(Object.assign({ t: new Date().toISOString().slice(11, 23), event }, data || {}));
    if (trace.length > 400) trace.shift();
  }

  const state = {
    clients: new Map(), // client id -> { id, name, windowId, tabs:Set<number>, attached }
    shared: new Set(), // tab ids the person shared from the toolbar
    sharedHosts: new Map(), // shared tab id -> the site it showed when it was shared
    tabs: new Map(), // tab id -> meta
    screenshots: new Map(), // id -> { data, mimeType }
    shotSeq: 0,
    paused: false,
    pausedAt: 0, // when the person last pressed Stop or Resume, in any profile
    profiles: 1, // Safari profiles with Claufari connected, as the bridge last said
    // This profile as the bridge knows it: the person's name for it, whether new sessions start
    // here, and sessions asking the person to pick a profile (switch_browser).
    profileInfo: { count: 1, name: '', isDefault: false, asks: [] },
    lastActivity: 0,
  };

  // ---------------------------------------------------------------- scope bookkeeping

  function metaFor(tabId) {
    let meta = state.tabs.get(tabId);
    if (!meta) {
      meta = { shot: null, console: [], network: [], dialogs: [], host: '', prepared: false, nav: { seq: 0, loading: false }, dialogPolicy: null,
        trail: [], at: -1, traversing: null, recording: null };
      state.tabs.set(tabId, meta);
    }
    return meta;
  }

  function clientFor(id, name) {
    let client = state.clients.get(id);
    if (!client) {
      client = { id, name: name || 'Claude', windowId: null, tabs: new Set(), attached: true };
      state.clients.set(id, client);
    }
    if (name) client.name = name;
    client.attached = true;
    return client;
  }

  const ownerOf = (tabId) => { for (const c of state.clients.values()) if (c.tabs.has(tabId)) return c; return null; };
  const inScope = (tabId) => state.shared.has(tabId) || !!ownerOf(tabId);

  function adopt(client, tabId) {
    const id = currentId(tabId);
    client.tabs.add(id);
    metaFor(id);
    updateBadge();
    return id;
  }

  function forgetTab(tabId) {
    for (const c of state.clients.values()) c.tabs.delete(tabId);
    state.shared.delete(tabId);
    state.sharedHosts.delete(tabId);
    state.tabs.delete(tabId);
    updateBadge();
  }

  // Safari may give a tab a new id (for instance when it leaves an extension page for a
  // website). Scope and state follow the tab, and the old id keeps resolving to the new one.
  const replacedBy = new Map();
  const currentId = (tabId) => { let id = tabId; for (let i = 0; i < 8 && replacedBy.has(id); i++) id = replacedBy.get(id); return id; };

  function moveTab(oldId, newId) {
    if (oldId === newId) return;
    replacedBy.set(oldId, newId);
    if (replacedBy.size > 500) replacedBy.delete(replacedBy.keys().next().value);
    for (const c of state.clients.values()) if (c.tabs.delete(oldId)) c.tabs.add(newId);
    if (state.shared.delete(oldId)) state.shared.add(newId);
    if (state.sharedHosts.has(oldId)) { state.sharedHosts.set(newId, state.sharedHosts.get(oldId)); state.sharedHosts.delete(oldId); }
    const meta = state.tabs.get(oldId);
    if (meta) { state.tabs.delete(oldId); if (!state.tabs.has(newId)) state.tabs.set(newId, meta); }
    // Sending a tab back from a never-listed site gives it a new id too: the note goes with it.
    if (bounces.has(oldId)) { bounces.set(newId, bounces.get(oldId)); bounces.delete(oldId); }
    updateBadge();
  }

  function updateBadge() {
    touchOpen();
    try {
      const count = Array.from(state.clients.values()).reduce((n, c) => n + c.tabs.size, 0) + state.shared.size;
      const label = state.paused ? 'II' : state.profileInfo.asks.length ? '?' : count ? String(count) : '';
      const action = B.browserAction || B.action;
      if (action && action.setBadgeText) action.setBadgeText({ text: label });
    } catch (e) { /* badges are optional */ }
  }

  async function tabOrNull(tabId) {
    try { return await B.tabs.get(currentId(tabId)); } catch (e) { return null; }
  }

  // The tab as it is now, even if Safari swapped its id mid-flight. When the id died with no
  // replacement announced, a new unclaimed tab in the same window is taken to be the same tab.
  async function followTab(tabId, windowId) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const tab = await tabOrNull(tabId);
      if (tab) return tab;
      if (windowId != null) {
        let siblings = [];
        try { siblings = await B.tabs.query({ windowId }); } catch (e) { siblings = []; }
        const stranger = siblings.filter((t) => !state.tabs.has(t.id) || currentId(tabId) === t.id);
        const owner = Array.from(state.clients.values()).find((c) => c.windowId === windowId);
        if (owner && stranger.length === 1) {
          note('tab-followed', { from: tabId, to: stranger[0].id });
          // The window belongs to this session, so the tab that replaced its tab is its tab.
          moveTab(currentId(tabId), stranger[0].id);
          owner.tabs.add(stranger[0].id);
          metaFor(stranger[0].id);
          return stranger[0];
        }
      }
      await shortWait(60);
    }
    return null;
  }

  async function listTabs(client) {
    const out = [];
    for (const id of Array.from(client.tabs)) {
      const tab = await tabOrNull(id);
      if (!tab) { forgetTab(id); continue; }
      out.push({ tabId: tab.id, title: tab.title || '', url: tab.url || '', active: !!tab.active });
    }
    for (const id of Array.from(state.shared)) {
      if (client.tabs.has(id)) continue;
      const tab = await tabOrNull(id);
      if (!tab) { forgetTab(id); continue; }
      out.push({ tabId: tab.id, title: tab.title || '', url: tab.url || '', active: !!tab.active, shared: true });
    }
    return out;
  }

  async function availableText(client) {
    const tabs = await listTabs(client);
    if (!tabs.length) {
      const cli = /^cli-/.test(String(client && client.id || ''));
      return 'You have no tabs yet: call tabs_context with createIfEmpty, or tabs_create.' + (cli ? ' (A `claufari` command session\'s window closes 30 minutes after its last command; open a new one and navigate again.)' : '');
    }
    return 'Your tabs: ' + tabs.map((t) => `${t.tabId} (${t.title || t.url || 'blank'})`).join(', ') + '.';
  }

  async function scopedTab(client, tabId) {
    if (tabId === undefined || tabId === null || tabId === '') {
      const tabs = await listTabs(client);
      if (tabs.length === 1) tabId = tabs[0].tabId;
      else throw new ToolError('This tool needs a tabId. ' + await availableText(client));
    }
    if (!Number.isInteger(Number(tabId))) throw new ToolError(`"${tabId}" is not a tab id. ` + await availableText(client));
    const id = currentId(Number(tabId));
    if (!client.tabs.has(id) && !state.shared.has(id)) {
      throw new ToolError(`Tab ${id} is not one of your tabs, so it was left alone. ` + await availableText(client));
    }
    const tab = await tabOrNull(id);
    if (!tab) {
      forgetTab(id);
      throw new ToolError(`Tab ${id} has been closed. ` + await availableText(client));
    }
    return tab;
  }

  // The tab's own trail of addresses, kept because WebKit's back/forward list forgets
  // pages that were reached without a real user gesture.
  const sameAddress = (a, b) => !!a && !!b && a.split('#')[0] === b.split('#')[0];

  function noteVisit(tabId, url) {
    if (!url || !/^https?:/i.test(url)) return;
    const meta = metaFor(tabId);
    if (meta.traversing) {
      const { to } = meta.traversing;
      if (to >= 0 && to < meta.trail.length && sameAddress(meta.trail[to], url)) { meta.traversing = null; meta.at = to; meta.trail[to] = url; return; }
      // Safari reports each address more than once. A late report of where the tab still is
      // must not use up the back/forward being waited for: the arrival that follows would be
      // taken for a new visit and added after the current entry.
      if (meta.at >= 0 && sameAddress(meta.trail[meta.at], url)) return;
      meta.traversing = null;
    }
    if (meta.at >= 0 && meta.trail[meta.at] === url) return;
    if (meta.at >= 0 && sameAddress(meta.trail[meta.at], url) && meta.trail[meta.at].split('#')[0] === url) return;
    meta.trail = meta.trail.slice(0, meta.at + 1);
    meta.trail.push(url);
    if (meta.trail.length > 200) meta.trail.shift();
    meta.at = meta.trail.length - 1;
  }

  // ---------------------------------------------------------------- windows and tabs

  async function ensureWindow(client, url) {
    if (client.windowId != null) {
      try { await B.windows.get(client.windowId); return null; } catch (e) { client.windowId = null; }
    }
    const data = { url: url || START_URL, focused: false, width: 1280, height: 900 };
    let win;
    try { win = await B.windows.create(data); } catch (e) { delete data.focused; win = await B.windows.create(data); }
    client.windowId = win.id;
    let tab = win.tabs && win.tabs[0];
    note('window-created', { window: win.id, state: win.state, focused: win.focused, tab: tab ? tab.id : null, width: win.width, height: win.height });
    // Ask again: Safari may already have swapped the first tab for another.
    const listed = await B.tabs.query({ windowId: win.id }).catch(() => []);
    if (listed.length) tab = listed.find((t) => t.active) || listed[0];
    if (!tab) throw new ToolError('Safari opened a window but did not report its tab.');
    for (const t of listed) adopt(client, t.id);
    adopt(client, tab.id);
    note('window-tabs', { window: win.id, tabs: listed.map((t) => t.id), picked: tab.id });
    // Let the window's first page settle: Safari drops a navigation requested while a new
    // window is still loading its first page.
    await waitForLoad(tab.id, 6000, -1, win.id);
    await sleep(120);
    return (await followTab(tab.id, win.id)) || tab;
  }

  function normalizeUrl(input) {
    let url = String(input || '').trim();
    if (!url) throw new ToolError('No URL given.');
    if (url === 'about:blank') return START_URL;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url) ? 'http://' : 'https://') + url;
    let parsed;
    try { parsed = new URL(url); } catch (e) { throw new ToolError(`"${input}" is not a valid URL.`); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ToolError(`Only http and https pages can be opened (got ${parsed.protocol}).`);
    }
    return parsed.href;
  }

  async function waitForLoad(tabId, timeoutMs, seqBefore, windowId) {
    let meta = metaFor(currentId(tabId));
    const deadline = Date.now() + timeoutMs;
    const startBy = Date.now() + 2500;
    while (Date.now() < startBy && meta.nav.seq === seqBefore) {
      const t = await followTab(tabId, windowId);
      if (!t) return 'closed';
      meta = metaFor(t.id);
      if (t.status === 'loading') break;
      await shortWait(50);
    }
    while (Date.now() < deadline) {
      const t = await followTab(tabId, windowId);
      if (!t) return 'closed';
      meta = metaFor(t.id);
      if (t.status === 'complete' && !meta.nav.loading) {
        await shortWait(60);
        const again = await tabOrNull(tabId);
        if (again && again.status === 'complete' && !metaFor(again.id).nav.loading) return 'complete';
      }
      await shortWait(70);
    }
    return 'timeout';
  }

  // After a click or key press: did the page start going somewhere? Safari begins a
  // navigation some time after the event that caused it, so wait briefly for it to start,
  // and for longer when the page itself signalled that a form or link is on its way.
  // Requests an action set off that have not come back yet. Pictures, styles, fonts and
  // beacons are left out: nobody waits for those.
  function openRequests(meta, since) {
    return meta.network.filter((e) => e.started >= since - 30 && e.started <= since + 1500 && e.status == null && !e.error &&
      !/image|stylesheet|font|media|ping|beacon|csp_report/i.test(e.type || ''));
  }

  // After an action: did the page navigate, and has it finished reacting? "Finished" means
  // the page has stopped changing for a moment and the requests the action started have come
  // back, each with a ceiling so a page that never rests cannot hold a call for long.
  const QUIET_MS = 100;
  const DOM_CEILING_MS = 1800;
  const NETWORK_CEILING_MS = 5000;

  async function settle(tabId, seqBefore, urlBefore, windowId) {
    const meta = metaFor(currentId(tabId));
    const expected = !!meta.expectNavigation;
    meta.expectNavigation = false;
    const begun = Date.now();
    const since = meta.actionStart || begun;
    const quick = !!meta.noNavigation && !expected;
    meta.noNavigation = false;
    const floor = begun + (expected ? 3000 : quick ? 30 : 180);
    let tab = null;
    let started = false;
    let lastCount = null;
    let firstReading = true;
    let lastChange = begun;
    let restFrom = begun; // the page gets DOM_CEILING_MS to go quiet, counted again after each request lands
    let hadRequests = false;
    for (;;) {
      await shortWait(quick ? 25 : 45);
      tab = await followTab(tabId, windowId);
      if (!tab) return 'The tab closed.';
      if (metaFor(tab.id).nav.seq !== seqBefore || tab.status === 'loading' || (tab.url && urlBefore && tab.url.split('#')[0] !== urlBefore.split('#')[0])) { started = true; break; }
      const now = Date.now();
      let count = null;
      if (/^https?:/i.test(tab.url || '')) {
        try { count = (await page(tab.id, 'pulse', {}, 1500)).n; } catch (e) { count = null; }
      }
      // The first reading only sets the baseline; a later, different one means the page changed.
      if (firstReading) { firstReading = false; lastCount = count; }
      else if (count !== lastCount) { lastCount = count; lastChange = Date.now(); }
      const waiting = now - begun < NETWORK_CEILING_MS && openRequests(metaFor(tab.id), since).length > 0;
      if (waiting) hadRequests = true;
      else if (hadRequests) { hadRequests = false; restFrom = Date.now(); lastChange = Date.now(); }
      const quiet = count === null || Date.now() - lastChange >= (quick ? 60 : QUIET_MS) || Date.now() - restFrom >= DOM_CEILING_MS;
      if (Date.now() >= floor && quiet && !waiting) break;
      if (Date.now() - begun > NETWORK_CEILING_MS + DOM_CEILING_MS) break;
    }
    if (!tab) tab = await followTab(tabId, windowId);
    if (!tab) return 'The tab closed.';
    if (started) {
      const outcome = await waitForLoad(tab.id, 15000, seqBefore, windowId);
      tab = await followTab(tabId, windowId);
      if (!tab) return 'The tab closed.';
      return `The page navigated to ${tab.url}` + (outcome === 'timeout' ? ' (still loading).' : '.');
    }
    if (tab.url !== urlBefore) return `The address changed to ${tab.url}.`;
    return '';
  }

  // What went wrong on the page since the action began: console errors and failed requests.
  // One line each, so Claude learns about a failure without having to go and look.
  function changeNotes(tabId) {
    const meta = metaFor(currentId(tabId));
    const since = meta.actionStart;
    if (!since) return [];
    const notes = [];
    const clipTo = (t, n) => (t.length > n ? t.slice(0, n) + '...' : t);
    // Ad and tracking services fail all the time on ad-heavy sites: left out here (see permissions.js).
    const errors = meta.console.filter((e) => e.time >= since && (e.level === 'error' || e.level === 'exception' || e.level === 'rejection') && !PERM.adNoise(String(e.text || '') + ' ' + String(e.source || ''), meta.host));
    if (errors.length) {
      notes.push(`Console error${errors.length === 1 ? '' : 's'} since this action (${errors.length}): ` + errors.slice(0, 3).map((e) => JSON.stringify(clipTo(String(e.text || ''), 160))).join('; ') + (errors.length > 3 ? '; ...' : ''));
    }
    // A cancelled request to another site (an analytics ping) is not news: see permissions.js.
    const failed = meta.network.filter((e) => e.started >= since - 30 && (e.error || (typeof e.status === 'number' && e.status >= 400)) && !PERM.cancelledElsewhere(e, meta.host) && !PERM.adNoise(String(e.url || ''), meta.host));
    if (failed.length) {
      notes.push(`Request${failed.length === 1 ? '' : 's'} that failed since this action (${failed.length}): ` + failed.slice(0, 3).map((e) => `${e.method} ${clipTo(String(e.url || ''), 120)} (${e.error || e.status})`).join('; ') + (failed.length > 3 ? '; ...' : ''));
    }
    return notes;
  }

  // ---------------------------------------------------------------- talking to the page

  const firstResult = (res) => {
    if (!Array.isArray(res) || !res.length) return undefined;
    const r = res[0];
    return r && typeof r === 'object' && 'result' in r ? r.result : r;
  };

  function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new ToolError(message)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  const STUCK = 'The page did not respond. It may still be loading, be busy, or be showing a system dialog that has to be dismissed in Safari.';

  async function accessProblem(tabId, error) {
    if (error && error.code === 'stopped') return new ToolError(PAUSED_TEXT); // pressed just now
    if (error && ['javascript', 'automation', 'asking'].includes(error.code)) return new ToolError(error.message); // the quick start says it all
    const tab = await tabOrNull(tabId);
    const url = (tab && tab.url) || '';
    if (!url || url === START_URL || url.startsWith(B.runtime.getURL(''))) {
      return new ToolError('This tab is on Claude\'s blank start page. Use navigate to open a website first.');
    }
    if (!/^https?:/i.test(url)) return new ToolError(`Safari does not let extensions work on this kind of page (${url.split(':')[0]}:). Navigate to a website.`);
    let host = '';
    try { host = new URL(url).host; } catch (e) { /* keep empty */ }
    let granted = true;
    try { granted = await B.permissions.contains({ origins: [new URL(url).origin + '/*'] }); } catch (e) { /* unknown: fall through */ }
    if (!granted) {
      return new ToolError(
        `Safari has not given the "Claufari" extension access to ${host}, so nothing was done on this page. ` +
        'The person at the Mac can allow it: click the extension\'s toolbar button in Safari and choose "Always Allow on This Website" ' +
        '(or Safari > Settings > Extensions > Claufari > Edit Websites). Tell them; do not retry until they have.');
    }
    return new ToolError(`Safari refused to run on this page (${host}): ${(error && error.message) || error}`);
  }

  // Settings the bridge sends along (config.json on this Mac): { "keepAlive": false } turns
  // off the layer that keeps background pages running.
  const settings = { keepAlive: true, keepWindows: false, approvalWaitMs: 30000, realClicks: false, pointer: 'orb', heartbeatMs: 20000 };
  // The look of Claude's visible pointer is the person's choice, made in the toolbar popup.
  B.storage.local.get('cisPointer').then((got) => { if (got && typeof got.cisPointer === 'string') settings.pointer = got.cisPointer; }).catch(() => {});

  async function injectHook(tabId) {
    const options = { keepAlive: settings.keepAlive };
    const claim = (o) => { if (window.__cisHook && window.__cisHook.confirm) { window.__cisHook.confirm(o); return true; } window.__cisOptions = o; return false; };
    // All frames where Safari allows it (the file itself does nothing where it is already in place).
    try {
      await B.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', args: [options], func: claim });
      await B.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', files: ['page-hook.js'] });
    } catch (e) {
      const present = firstResult(await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', args: [options], func: claim }));
      if (!present) await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['page-hook.js'] });
    }
  }

  // When a tab stops being Claude's (the person stops sharing it), or starts being Claude's
  // after it was the person's, the hook takes everything back out of every frame: dialog
  // answers, the request recorder, staying alive. What it kept is forgotten.
  async function releaseHook(tabId) {
    const leave = () => { const h = window.__cisHook; if (h && typeof h.release === 'function') h.release(); return true; };
    try { await B.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: leave }); } catch (e) {
      try { await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: leave }); } catch (e2) { /* a page Safari will not let us into has no hook either */ }
    }
    // And the look Claude's last hover gave the page.
    const unhover = () => (globalThis.__cis ? globalThis.__cis.call('hoverClear', {}) : null);
    try { await B.scripting.executeScript({ target: { tabId, allFrames: true }, func: unhover }); } catch (e) { /* no reader there, so no hover look either */ }
  }

  // While Claude is in the middle of something that may load a new page, the hook is also
  // registered to run at the very start of new documents, ahead of the page's own scripts,
  // so timers a page starts immediately are kept alive too. It is registered only for those
  // few seconds: in a tab that is not Claude's it never gets confirmed and removes itself.
  let earlyOn = false;
  let earlyTimer = null;
  const EARLY = { id: 'cis-early', js: ['page-hook.js'], matches: ['http://*/*', 'https://*/*'], runAt: 'document_start', world: 'MAIN', allFrames: true };

  // Registering and unregistering run one after the other, never overlapping: an unregister
  // still on its way when the next action registers again would otherwise land after it, leaving
  // earlyOn true with nothing registered (and Safari's "duplicate" answer to the register
  // taken for success), so new pages lost the early start until the next five quiet seconds.
  let earlyQueue = Promise.resolve();
  // A call that never settles must not hold up every later action: each step gets 3 s.
  const earlyStep = (fn) => (earlyQueue = earlyQueue.then(() => Promise.race([Promise.resolve().then(fn).catch(() => {}), new Promise((r) => setTimeout(r, 3000))])));

  function disarmEarly() { return earlyStep(disarmNow); }
  async function disarmNow() {
    if (!earlyOn) return;
    earlyOn = false;
    try { await B.scripting.unregisterContentScripts({ ids: [EARLY.id] }); } catch (e) { /* was not registered */ }
    note('early-unregistered', {});
  }

  // Sites on the never-list are left out of it altogether, so a bank's page that happens to load
  // in those seconds never sees it. Site patterns match every port and cannot name one, so an
  // entry with a port (which covers that port only) is not turned into a pattern.
  let earlyExclude = '';
  function neverPatterns() {
    const out = new Set();
    for (const entry of perms.summary().never) {
      const name = String(entry);
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) { out.add(`*://${name}/*`); out.add(`*://*.${name}/*`); }
    }
    return Array.from(out);
  }

  function armEarly() {
    if (!settings.keepAlive || !B.scripting.registerContentScripts) return Promise.resolve();
    clearTimeout(earlyTimer);
    earlyTimer = setTimeout(disarmEarly, 5000);
    return earlyStep(armNow);
  }
  async function armNow() {
    const exclude = neverPatterns();
    const key = exclude.join(' ');
    if (earlyOn && key === earlyExclude) return;
    // The never-list changed while registered: register again with the new list.
    if (earlyOn) { try { await B.scripting.unregisterContentScripts({ ids: [EARLY.id] }); } catch (e) { /* was not registered */ } }
    earlyOn = true;
    earlyExclude = key;
    // Tried in turn, for Safari versions without an option: without excludeMatches the never-list
    // sites get only the harmless parts again, which beats no early start at all.
    const tries = [{ persistAcrossSessions: false, excludeMatches: exclude }, { excludeMatches: exclude }, { persistAcrossSessions: false }, {}];
    let failure = null;
    for (const extra of tries) {
      try {
        await B.scripting.registerContentScripts([Object.assign({}, EARLY, extra)]);
        failure = null;
        // Which form Safari took, for safari_status' trace: 0 excludes means never-list sites get it too.
        note('early-registered', { excludes: (extra.excludeMatches || []).length, persist: 'persistAcrossSessions' in extra });
        break;
      } catch (e) {
        failure = e;
        if (/duplicate|already|exist/i.test(String((e && e.message) || e))) { failure = null; note('early-register-duplicate', {}); break; }
      }
    }
    if (failure) { earlyOn = false; earlyExclude = ''; note('early-register-failed', { message: String((failure && failure.message) || failure).slice(0, 120) }); }
  }
  // A registration left over from an earlier run of the extension must not linger.
  earlyStep(async () => { try { if (B.scripting.unregisterContentScripts) await B.scripting.unregisterContentScripts({ ids: [EARLY.id] }); } catch (e) { /* nothing registered */ } });

  async function inject(tabId) {
    // Every frame gets its own copy, so frames from other sites can be read and driven too.
    try { await B.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['pointers.js', 'content.js'] }); }
    catch (e) { await B.scripting.executeScript({ target: { tabId }, files: ['pointers.js', 'content.js'] }); }
    try { await injectHook(tabId); } catch (e) { /* the recorder is optional */ }
    const meta = metaFor(tabId);
    meta.prepared = true;
    if (meta.dialogPolicy) armDialog(tabId, meta.dialogPolicy).catch(() => {});
  }

  // Thrown when an action turns out to belong in a frame from another site.
  class CrossFrame extends Error {
    constructor(info) { super('the target is inside another frame'); this.info = info; }
  }

  async function page(tabId, method, params, timeoutMs, frameId) {
    // Claude's scripts run only in websites. Its start page and the toolbar popup are pages of
    // the extension itself: from the start page a script could load the popup's page into the
    // same tab and change what only the person may change, such as "Allow everything" (it
    // could, before 0.6.0). Websites cannot open the extension's pages, so this holds.
    const now = await tabOrNull(tabId);
    if (now && !/^https?:/i.test(now.url || '')) throw await accessProblem(tabId, null);
    const args = [method, JSON.parse(JSON.stringify(params || {}))];
    const run = () => B.scripting.executeScript({
      target: frameId ? { tabId, frameIds: [frameId] } : { tabId },
      func: (m, p) => (globalThis.__cis ? globalThis.__cis.call(m, p) : { __cisMissing: true }),
      args,
    });
    let out;
    try {
      out = firstResult(await withTimeout(run(), timeoutMs || 15000, STUCK));
      if (!out || out.__cisMissing) {
        await withTimeout(inject(tabId), 15000, STUCK);
        out = firstResult(await withTimeout(run(), timeoutMs || 15000, STUCK));
        if (method !== 'setOverlay') showMarker(tabId);
      }
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw await accessProblem(tabId, e);
    }
    if (!out) throw new ToolError(STUCK);
    if (out.__cisError) throw pageError(out.__cisError);
    if (out.cross) throw new CrossFrame(out.cross);
    if (out.navigating) metaFor(currentId(tabId)).expectNavigation = true;
    return out.ok;
  }

  // ---------------------------------------------------------------- frames from other sites
  //
  // Each frame from another origin runs its own copy of content.js. Its parent gives it a
  // random token; asking every frame for its token tells us which Safari frame id sits in
  // which <iframe> element. Each such frame gets a block of ref numbers of its own
  // (ref_1000000 and up for the first, ref_2000000 for the second...), so a ref alone says
  // where an action has to go.

  function framesOf(tabId) {
    const meta = metaFor(currentId(tabId));
    if (!meta.frames) meta.frames = { byToken: new Map(), byKey: new Map(), nextKey: 1 };
    return meta.frames;
  }

  async function mapFrames(tabId) {
    const registry = framesOf(tabId);
    try { await B.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['pointers.js', 'content.js'] }); } catch (e) { /* frames that refuse scripts are simply not reachable */ }
    const visit = async (parentFrame, depth) => {
      let listed;
      try { listed = await page(tabId, 'listFrames', {}, 8000, parentFrame); } catch (e) { return; }
      if (!listed || !listed.length) return;
      await sleep(30); // the tokens travel by postMessage
      let answers = [];
      try {
        answers = await B.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => (globalThis.__cis ? globalThis.__cis.call('frameToken').ok : null) });
      } catch (e) { answers = []; }
      for (const item of listed) {
        const hit = (answers || []).find((a) => a && a.result === item.token && typeof a.frameId === 'number');
        if (!hit) continue;
        let entry = registry.byToken.get(item.token);
        if (!entry) {
          entry = { token: item.token, key: registry.nextKey++ };
          registry.byToken.set(item.token, entry);
          registry.byKey.set(entry.key, entry);
        }
        entry.frameId = hit.frameId;
        entry.parentFrame = parentFrame;
        entry.parentRef = item.ref;
        try { await page(tabId, 'setFrame', { key: entry.key }, 8000, hit.frameId); } catch (e) { entry.frameId = null; continue; }
        if (depth < 3) await visit(hit.frameId, depth + 1);
      }
    };
    await visit(0, 0);
    return registry;
  }

  const keyOfRef = (ref) => { const m = /^ref_(\d+)$/.exec(String(ref == null ? '' : ref).trim()); return m ? Math.floor(Number(m[1]) / 1000000) : 0; };

  async function entryForKey(tabId, key) {
    let entry = framesOf(tabId).byKey.get(key);
    if (!entry || entry.frameId == null) { await mapFrames(tabId); entry = framesOf(tabId).byKey.get(key); }
    if (!entry || entry.frameId == null) throw new ToolError('That reference belongs to an embedded frame that is no longer on the page. Call read_page or find again for fresh references.');
    return entry;
  }

  async function entryForToken(tabId, token) {
    let entry = framesOf(tabId).byToken.get(token);
    if (!entry || entry.frameId == null) { await mapFrames(tabId); entry = framesOf(tabId).byToken.get(token); }
    if (!entry || entry.frameId == null) {
      throw new ToolError('That spot is inside an embedded frame from another site that Safari does not let the extension reach (it may be sandboxed, or still loading).');
    }
    return entry;
  }

  // Top-left corner of a frame's viewport in the top page's viewport, through its parents.
  async function originOf(tabId, entry, reveal) {
    let x = 0;
    let y = 0;
    for (let e = entry, hop = 0; e && hop < 5; hop++) {
      const area = await page(tabId, 'frameOrigin', { ref: e.parentRef, reveal: !!reveal }, 8000, e.parentFrame);
      x += area.x;
      y += area.y;
      const parentFrame = e.parentFrame;
      e = parentFrame ? Array.from(framesOf(tabId).byKey.values()).find((c) => c.frameId === parentFrame) || null : null;
    }
    return { x, y };
  }

  // Runs a page action where it belongs: in the top page, or in the embedded frame that a
  // ref, a point, or the keyboard focus leads to. Positions come back in top-page pixels.
  async function act(tab, method, params, timeoutMs, kind) {
    if (ACT_METHODS.has(method)) await recheck(tab);
    const meta = metaFor(tab.id);
    let p = Object.assign({}, params);
    let entry = null;
    const key = p.ref ? keyOfRef(p.ref) : 0;
    let remembered = false;
    if (key) {
      entry = await entryForKey(tab.id, key);
      await originOf(tab.id, entry, true); // bring the frame itself into view first
    } else if (kind === 'keyboard' && meta.focusToken) {
      entry = framesOf(tab.id).byToken.get(meta.focusToken) || null;
      if (entry && entry.frameId == null) entry = null;
      remembered = !!entry;
    }
    let focusedFor = null;
    for (let hop = 0; hop < 6; hop++) {
      let result;
      try {
        if (entry && kind === 'pointer' && focusedFor !== entry) {
          // Give the frame the focus from the outside in, so a field clicked inside it can take it.
          const chain = [];
          for (let e = entry, n = 0; e && n < 5; n++) {
            chain.unshift(e);
            const parentFrame = e.parentFrame;
            e = parentFrame ? Array.from(framesOf(tab.id).byKey.values()).find((c) => c.frameId === parentFrame) || null : null;
          }
          for (const link of chain) { try { await page(tab.id, 'frameOrigin', { ref: link.parentRef, focus: true }, 8000, link.parentFrame); } catch (e) { /* carry on without focus */ } }
          focusedFor = entry;
        }
        result = await page(tab.id, method, p, timeoutMs, entry ? entry.frameId : 0);
      } catch (e) {
        if (e instanceof CrossFrame) {
          entry = await entryForToken(tab.id, e.info.token);
          remembered = false;
          if (typeof e.info.x === 'number') {
            if (method === 'drag' && Array.isArray(p.from) && Array.isArray(p.to)) {
              const dx = p.from[0] - e.info.x;
              const dy = p.from[1] - e.info.y;
              p = Object.assign({}, p, { from: [e.info.x, e.info.y], to: [p.to[0] - dx, p.to[1] - dy] });
            } else {
              p = Object.assign({}, p, { point: [e.info.x, e.info.y] });
              delete p.ref;
            }
          }
          continue;
        }
        if (remembered) { entry = null; remembered = false; meta.focusToken = null; continue; } // the frame that had the focus is gone
        throw e;
      }
      if (entry && result && typeof result.x === 'number' && typeof result.y === 'number') {
        const origin = await originOf(tab.id, entry, false);
        result.x += origin.x;
        result.y += origin.y;
      }
      if (kind === 'pointer') meta.focusToken = entry ? entry.token : null;
      if (result && typeof result === 'object') result.frame = entry ? entry.key : 0;
      return result;
    }
    throw new ToolError('Too many nested frames at that spot.');
  }

  // Fills the outline of each frame from another site in under its <iframe> line.
  async function expandFrames(tabId, body, args, depth) {
    const out = [];
    for (const line of body.split('\n')) {
      const m = /\{\{cis-frame:([a-z0-9]+)\}\}/.exec(line);
      if (!m) { out.push(line); continue; }
      const entry = framesOf(tabId).byToken.get(m[1]);
      const indent = (/^ */.exec(line) || [''])[0];
      if (!entry || entry.frameId == null || depth > 3) {
        out.push(line.replace(m[0], `cross-origin (${B.notHere || 'Safari does not let the extension into this frame'})`));
        continue;
      }
      out.push(line.replace(' ' + m[0], '').replace(m[0], ''));
      try {
        const inner = await page(tabId, 'readPage', { filter: args.filter, depth: args.depth, maxChars: 200000 }, 20000, entry.frameId);
        let innerBody = inner.body || '';
        if (innerBody.includes('{{cis-frame:')) innerBody = await expandFrames(tabId, innerBody, args, depth + 1);
        const pad = args.filter === 'interactive' ? '' : indent + ' ';
        for (const l of innerBody.split('\n')) if (l) out.push(pad + l);
      } catch (e) {
        out.push(indent + ' (this frame could not be read: ' + String((e && e.message) || e).slice(0, 90) + ')');
      }
    }
    return out.join('\n');
  }

  // Claufari updated itself: the next marker shown says so for a few seconds, once.
  let updateNote = null;
  const notesShown = new Set();
  function showMarker(tabId) {
    const owner = ownerOf(tabId);
    const label = state.shared.has(tabId) && !owner ? 'Shared with Claude' : 'Claude is using this tab';
    const extra = {};
    if (updateNote && !state.paused) {
      extra.note = updateNote.safariOk ? `Claufari updated to ${updateNote.to}` : `Claufari updated to ${updateNote.to}. If Safari stops responding, quit and reopen it.`;
      extra.noteKind = updateNote.safariOk ? 'updated' : 'updated-reopen';
      notesShown.add(updateNote.to + (updateNote.safariOk ? '' : '!'));
      updateNote = null;
      tellBridge({ type: 'updated-shown' });
    }
    const shown = Promise.all([marking.get(tabId), page(tabId, 'setOverlay', Object.assign({ mode: 'show', stopped: state.paused, label }, extra)).catch(() => {})])
      .then(() => { if (marking.get(tabId) === shown) marking.delete(tabId); });
    marking.set(tabId, shown);
  }

  // Takes the marker off for a picture. Nobody waits for a marker to be put up, and on a page that
  // has just loaded that takes a few steps: one still on its way would land in the picture.
  const marking = new Map(); // tab -> settles when every marker asked for so far is up
  async function clearForPicture(tabId) {
    await Promise.race([marking.get(tabId), sleep(2000)]);
    try { await page(tabId, 'setOverlay', { mode: 'hide' }); } catch (e) { /* no marker to hide */ }
  }

  function hideMarker(tabId) {
    B.scripting.executeScript({ target: { tabId }, func: () => { if (globalThis.__cis) globalThis.__cis.call('setOverlay', { mode: 'remove' }); } }).catch(() => {});
  }

  function refreshMarkers() {
    for (const tabId of state.tabs.keys()) if (inScope(tabId)) showMarker(tabId);
  }

  // Console entries, dialogs and blocked pop-ups collected by page-hook.js.
  async function drain(tabId) {
    const meta = metaFor(tabId);
    const collect = () => {
      const h = window.__cisHook;
      if (!h) return null;
      h.touched = Date.now(); // Claude is working here: keep frames coming briskly
      if (h.settleAnimations) h.settleAnimations();
      const pickers = h.pickers || 0;
      h.pickers = 0;
      return { entries: h.entries.splice(0), dialogs: h.dialogs.splice(0), popups: h.popups.splice(0), pickers };
    };
    let results = [];
    try {
      results = await withTimeout(B.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: collect }), 5000, 'timeout');
    } catch (e) {
      try { results = await withTimeout(B.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: collect }), 5000, 'timeout'); } catch (e2) { results = []; }
    }
    const found = { dialogs: [], popups: [], pickers: 0 };
    for (const item of Array.isArray(results) ? results : []) {
      const got = item && typeof item === 'object' && 'result' in item ? item.result : item;
      if (!got) continue;
      for (const entry of got.entries || []) meta.console.push(entry);
      for (const d of got.dialogs || []) { meta.dialogs.push(d); found.dialogs.push(d); }
      for (const p of got.popups || []) found.popups.push(p);
      found.pickers += Number(got.pickers) || 0;
    }
    meta.console.sort((a, b) => a.time - b.time);
    if (meta.console.length > 1000) meta.console.splice(0, meta.console.length - 1000);
    if (meta.dialogs.length > 100) meta.dialogs.splice(0, meta.dialogs.length - 100);
    return found;
  }

  async function armDialog(tabId, policy) {
    await B.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [policy],
      func: (p) => { if (window.__cisHook) window.__cisHook.next = p; return !!window.__cisHook; },
    });
  }

  function dialogNotes(found) {
    const notes = [];
    for (const d of found.dialogs) {
      if (d.type === 'alert') notes.push(`The page showed an alert: ${JSON.stringify(d.message)} (closed automatically).`);
      else if (d.answer === 'Cancel') notes.push(`The page asked (${d.type}): ${JSON.stringify(d.message)}. It was answered "Cancel" automatically. If the answer should be OK, call browser_dialogs with action "accept_next" and repeat the action.`);
      else notes.push(`The page asked (${d.type}): ${JSON.stringify(d.message)}. Answered ${d.answer}, as you had set.`);
    }
    if (found.pickers) notes.push('The page tried to open a file picker, which was stopped: nobody would see it. Attach files with file_upload instead.');
    for (const p of found.popups) notes.push(`The page tried to open a new window (${p.url}), which Safari blocks for scripted clicks. Open it yourself with tabs_create if you need it.`);
    return notes;
  }

  // ---------------------------------------------------------------- screenshots

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }

  async function makeActive(tab) {
    if (tab.active) return tab;
    await B.tabs.update(tab.id, { active: true });
    await sleep(150);
    return (await tabOrNull(tab.id)) || tab;
  }

  async function capture(tab) {
    tab = await makeActive(tab);
    let info = null;
    try { info = await page(tab.id, 'info'); } catch (e) { info = null; }
    if (info) await clearForPicture(tab.id);
    let got;
    try {
      got = await captureBitmap(tab);
    } finally {
      if (info) showMarker(tab.id);
    }
    const bitmap = got.bitmap;
    const cssW = info ? info.width : Math.round(bitmap.width / 2);
    const cssH = info ? info.height : Math.round(bitmap.height / 2);
    return { bitmap, cssW, cssH, tab: got.tab, info };
  }

  // One picture of what the tab shows now, with Safari's brief refusals retried.
  async function captureBitmap(tab) {
    let dataUrl;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          dataUrl = await withTimeout(B.tabs.captureVisibleTab(tab.windowId, { format: 'png' }), 20000, 'Safari did not return a picture of the tab within 20 s.');
          if (dataUrl && dataUrl.length > 100) break;
          if (attempt >= 5) break;
        } catch (e) {
          // Right after a window opens or a tab is swapped, Safari briefly refuses with a
          // permissions message although nothing is wrong. Give it a moment.
          if (e instanceof ToolError || attempt >= 5) throw e;
          note('capture-retry', { tab: tab.id, attempt, message: String((e && e.message) || e).slice(0, 80) });
        }
        await sleep(250);
        tab = (await followTab(tab.id, tab.windowId)) || tab;
      }
    } catch (e) {
      if (e instanceof ToolError) throw e;
      note('capture-failed', { tab: tab.id, window: tab.windowId, active: tab.active, message: String((e && e.message) || e).slice(0, 200) });
      throw new ToolError('Safari could not capture this tab: ' + ((e && e.message) || e) + '. The window may be minimized, or the site may not be allowed for the extension.');
    }
    if (!dataUrl || dataUrl.length < 100) {
      throw new ToolError('Safari returned an empty picture for this tab. Its window may be minimized or on a hidden desktop; ask the person to un-minimize the Claude window in Safari.');
    }
    return { bitmap: await createImageBitmap(await (await fetch(dataUrl)).blob()), tab };
  }

  async function encode(bitmap, sx, sy, sw, sh, outW, outH, mimeType) {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(outW)), Math.max(1, Math.round(outH)));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob(mimeType === 'image/png' ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.8 });
    return { data: await blobToBase64(blob), width: canvas.width, height: canvas.height, mimeType: blob.type || mimeType };
  }

  function remember(image) {
    const id = 'ss_' + (++state.shotSeq);
    state.screenshots.set(id, { data: image.data, mimeType: image.mimeType });
    while (state.screenshots.size > 12) state.screenshots.delete(state.screenshots.keys().next().value);
    return id;
  }

  // A picture of the whole page, or of one element (ref or target), stitched from one capture
  // per screen. The full-size picture is saved as a file; Claude gets a preview that fits.
  const STITCH_MAX_HEIGHT = 16000; // CSS pixels of page in one picture
  const STITCH_MAX_AREA = 16e6; // pixels in the full-size picture
  async function stitched(tab, args) {
    tab = await makeActive(tab);
    const plan = await page(tab.id, 'shotBegin', { ref: args.ref || null });
    const element = !!plan.region;
    const slices = [];
    let k = 0;
    let region = plan.region || { left: 0, top: 0, width: plan.viewW, height: plan.pageH };
    let cut = false;
    let shown = null; // the part of the region's width that was on screen
    let s0 = 0; // pixels per CSS pixel the screens are kept at
    try {
      await clearForPicture(tab.id);
      // Keep the page's sideways scroll unless the element is outside it.
      let x = plan.scrollX;
      if (element && (region.left < x || region.left + region.width > x + plan.viewW)) x = Math.max(0, Math.round(region.left - Math.max(0, (plan.viewW - region.width) / 2)));
      let height = Math.min(region.height, STITCH_MAX_HEIGHT);
      cut = region.height > STITCH_MAX_HEIGHT;
      let covered = 0;
      while (covered < height - 0.5 && slices.length < 80) {
        const want = region.top + covered;
        // An element that fits on one screen is centred in it; otherwise each screen starts
        // where the last one ended.
        const fits = element && covered === 0 && region.height <= plan.viewH;
        const y = Math.max(0, Math.round(fits ? want - (plan.viewH - region.height) / 2 : want));
        let at = await page(tab.id, 'shotScroll', { x, y, hideFixed: element || slices.length > 0 }, 5000);
        // Pictures that load as they scroll into view get up to 1.5 s; a lazy loader first needs a
        // moment to put them in.
        const until = Date.now() + 1500;
        await sleep(120);
        at = await page(tab.id, 'shotState', {}, 5000);
        while (at.loading && Date.now() < until) { await sleep(50); at = await page(tab.id, 'shotState', {}, 5000); }
        if (!element && at.pageH > region.height && region.height < STITCH_MAX_HEIGHT) {
          // The page grew as it scrolled (pictures and posts that load on the way down).
          region = Object.assign({}, region, { height: at.pageH });
          height = Math.min(region.height, STITCH_MAX_HEIGHT);
          cut = region.height > STITCH_MAX_HEIGHT;
        }
        const got = await captureBitmap(tab);
        tab = got.tab;
        k = got.bitmap.width / plan.innerWidth;
        const offset = want - at.y; // where the uncovered part starts on this screen
        if (offset < 0 || offset >= plan.viewH) break; // the page would not scroll there
        const take = Math.min(plan.viewH - offset, height - covered);
        if (!shown) {
          const l = Math.max(region.left, at.x);
          const r = Math.min(region.left + region.width, at.x + plan.viewW);
          if (r - l < 1) throw new ToolError('That element is outside the part of the page Safari can scroll to.');
          shown = { left: l, width: r - l, clipped: r - l < region.width - 1 };
        }
        // Keep only the part needed, already at the size the picture will have, so a long page
        // does not hold every screen at full resolution.
        if (!s0) s0 = Math.min(k, 16384 / height, Math.sqrt(STITCH_MAX_AREA / (shown.width * height)));
        const piece = new OffscreenCanvas(Math.max(1, Math.round(shown.width * s0)), Math.max(1, Math.round(take * s0)));
        const pctx = piece.getContext('2d');
        pctx.imageSmoothingQuality = 'high';
        pctx.drawImage(got.bitmap, (shown.left - at.x) * k, offset * k, shown.width * k, take * k, 0, 0, piece.width, piece.height);
        got.bitmap.close();
        slices.push({ image: piece.transferToImageBitmap(), top: covered, take });
        covered += take;
      }
    } finally {
      try { await page(tab.id, 'shotEnd', {}, 5000); } catch (e) { /* the page restores itself on a timer */ }
      showMarker(tab.id);
    }
    if (!slices.length) throw new ToolError('Could not take a picture of the page.');
    const total = slices[slices.length - 1].top + slices[slices.length - 1].take;
    const s = Math.min(s0, 16384 / total, Math.sqrt(STITCH_MAX_AREA / (shown.width * total)));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(shown.width * s)), Math.max(1, Math.round(total * s)));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    for (const p of slices) {
      const dy = Math.round(p.top * s);
      ctx.drawImage(p.image, 0, 0, p.image.width, p.image.height, 0, dy, canvas.width, Math.round((p.top + p.take) * s) - dy);
      p.image.close();
    }
    const png = element && canvas.width * canvas.height <= 4e6;
    const blob = await canvas.convertToBlob(png ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.85 });
    const full = { data: await blobToBase64(blob), width: canvas.width, height: canvas.height, mimeType: blob.type };
    const fit = Math.min(1, MAX_IMAGE_EDGE / Math.max(canvas.width, canvas.height));
    const scale = Math.min(1, Math.max(0.1, Number(args.scale) || 1));
    const preview = fit * scale < 1 ? await encode(canvas, 0, 0, canvas.width, canvas.height, canvas.width * fit * scale, canvas.height * fit * scale, 'image/jpeg') : full;
    const id = remember(full);
    const what = element ? plan.target : `the whole page of ${tab.url}`;
    const lines = [`Screenshot ${id}: ${what}, ${Math.round(shown.width)}x${Math.round(total)} CSS pixels, stitched from ${slices.length} screen(s); full size ${full.width}x${full.height}.`];
    if (preview !== full) lines.push(`Shown here at ${preview.width}x${preview.height}; the full-size picture is in the file below.`);
    if (cut) lines.push(`The page is ${Math.round(region.height)} px tall; this picture stops at the first ${STITCH_MAX_HEIGHT}.`);
    if (shown.clipped) lines.push('The element is wider than the window; only the part on screen is in the picture.');
    if (!element && plan.pageH <= plan.viewH + 1) lines.push('The page itself does not scroll; if its content scrolls inside a panel, only what shows is in the picture.');
    lines.push('Coordinates in this picture are not for clicking: click by ref or target, or take a normal screenshot first.');
    const ext = full.mimeType === 'image/png' ? 'png' : 'jpg';
    let host = 'page';
    try { host = new URL(tab.url).hostname.replace(/^www\./, '') || 'page'; } catch (e) { /* keep "page" */ }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const result = done(lines.join(' '), { type: 'image', data: preview.data, mimeType: preview.mimeType });
    result.files = [{ name: `${element ? 'element' : 'page'}-${host}-${stamp}.${ext}`, mimeType: full.mimeType, data: full.data, temp: !args.path }];
    return result;
  }

  async function screenshot(tab, args) {
    if (args.full_page || args.ref) return stitched(tab, args);
    const cap = await capture(tab);
    const fit = Math.min(1, MAX_IMAGE_EDGE / Math.max(cap.cssW, cap.cssH));
    const frameW = Math.round(cap.cssW * fit);
    const frameH = Math.round(cap.cssH * fit);
    const scale = Math.min(1, Math.max(0.1, Number(args.scale) || 1));
    const image = await encode(cap.bitmap, 0, 0, cap.bitmap.width, cap.bitmap.height, frameW * scale, frameH * scale, 'image/jpeg');
    // Coordinates are always in the full-size frame, whatever "scale" shrank the picture to.
    metaFor(cap.tab.id).shot = { frameW, frameH, cssW: cap.cssW, cssH: cap.cssH };
    const id = remember(image);
    const note = scale < 1 ? ` Shown at ${image.width}x${image.height}; give coordinates in the ${frameW}x${frameH} frame.` : '';
    return done(`Screenshot ${id}: ${frameW}x${frameH} of ${cap.tab.url}.${note}`, { type: 'image', data: image.data, mimeType: image.mimeType });
  }

  async function zoom(tab, args) {
    const region = Array.isArray(args.region) ? args.region.map(Number) : [];
    if (region.length !== 4 || region.some((n) => !Number.isFinite(n))) throw new ToolError('zoom needs "region": [x0, y0, x1, y1] in screenshot pixels.');
    const cap = await capture(tab);
    const shot = metaFor(cap.tab.id).shot || { frameW: cap.cssW, frameH: cap.cssH };
    const kx = cap.bitmap.width / shot.frameW;
    const ky = cap.bitmap.height / shot.frameH;
    const x0 = Math.max(0, Math.min(region[0], region[2]));
    const y0 = Math.max(0, Math.min(region[1], region[3]));
    const x1 = Math.min(shot.frameW, Math.max(region[0], region[2]));
    const y1 = Math.min(shot.frameH, Math.max(region[1], region[3]));
    if (x1 - x0 < 2 || y1 - y0 < 2) throw new ToolError('That zoom region is empty or outside the screenshot.');
    const sw = (x1 - x0) * kx;
    const sh = (y1 - y0) * ky;
    const fit = Math.min(1, MAX_IMAGE_EDGE / Math.max(sw, sh));
    const scale = Math.min(1, Math.max(0.1, Number(args.scale) || 1));
    const image = await encode(cap.bitmap, x0 * kx, y0 * ky, sw, sh, sw * fit * scale, sh * fit * scale, 'image/png');
    return done(`Zoomed into (${Math.round(x0)}, ${Math.round(y0)})\u2013(${Math.round(x1)}, ${Math.round(y1)}): ${image.width}x${image.height}. Coordinates for clicks still refer to the full screenshot.`,
      { type: 'image', data: image.data, mimeType: image.mimeType });
  }

  // Screenshot-frame coordinates -> CSS pixels in the page.
  function toPage(tabId, point) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every((n) => Number.isFinite(Number(n)))) {
      throw new ToolError('"coordinate" must be [x, y].');
    }
    const shot = metaFor(tabId).shot;
    if (!shot) return [Number(point[0]), Number(point[1])];
    return [Number(point[0]) * shot.cssW / shot.frameW, Number(point[1]) * shot.cssH / shot.frameH];
  }

  function fromPage(tabId, x, y) {
    const shot = metaFor(tabId).shot;
    if (!shot) return [Math.round(x), Math.round(y)];
    return [Math.round(x * shot.frameW / shot.cssW), Math.round(y * shot.frameH / shot.cssH)];
  }

  function targetParams(tabId, args) {
    if (args.ref) return { ref: String(args.ref) };
    if (args.coordinate) return { point: toPage(tabId, args.coordinate) };
    throw new ToolError('This action needs "ref" (from read_page or find), "coordinate": [x, y], or "target": the element described in words.');
  }

  // ---------------------------------------------------------------- session recording

  const MAX_FRAMES = 50;
  const FRAME_WIDTH = 800;

  // Adds one frame to the tab's recording, if it has one running. `point` is in page (CSS) pixels.
  async function recordFrame(tab, label, point) {
    const rec = metaFor(tab.id).recording;
    if (!rec || !rec.active) return;
    if (rec.frames.length >= MAX_FRAMES) { rec.active = false; rec.full = true; return; }
    try {
      const cap = await capture(tab);
      if (!rec.width) {
        const k = Math.min(1, FRAME_WIDTH / cap.cssW);
        rec.width = Math.max(2, Math.round(cap.cssW * k));
        rec.height = Math.max(2, Math.round(cap.cssH * k));
      }
      const canvas = new OffscreenCanvas(rec.width, rec.height);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, rec.width, rec.height);
      ctx.drawImage(cap.bitmap, 0, 0, rec.width, rec.height);
      if (point && rec.showClicks) {
        const x = point[0] * rec.width / cap.cssW;
        const y = point[1] * rec.height / cap.cssH;
        ctx.beginPath();
        ctx.arc(x, y, 13, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 138, 61, 0.35)';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = 'rgb(255, 138, 61)';
        ctx.stroke();
      }
      if (label && rec.showLabels) {
        ctx.fillStyle = 'rgba(20, 22, 30, 0.84)';
        ctx.fillRect(0, rec.height - 26, rec.width, 26);
        ctx.fillStyle = '#fff';
        ctx.font = '13px -apple-system, "Helvetica Neue", Helvetica, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(label).replace(/\s+/g, ' ').slice(0, 110), 10, rec.height - 13);
      }
      rec.frames.push(ctx.getImageData(0, 0, rec.width, rec.height).data);
    } catch (e) { /* a missed frame is not worth failing the action over */ }
  }

  async function gifCreator(client, args) {
    const tab = await scopedTab(client, args.tabId);
    const meta = metaFor(tab.id);
    const options = args.options && typeof args.options === 'object' ? args.options : {};
    switch (String(args.action || '')) {
      case 'start_recording':
        meta.recording = { active: true, frames: [], width: 0, height: 0, showClicks: options.showClickIndicators !== false, showLabels: options.showActionLabels !== false };
        await recordFrame(tab, 'Recording started', null);
        return done(`Recording tab ${tab.id}: each action on it adds a frame, up to ${MAX_FRAMES}. Finish with stop_recording, then export.`);
      case 'stop_recording': {
        if (!meta.recording) throw new ToolError('This tab has no recording. Call start_recording first.');
        if (meta.recording.active) await recordFrame(tab, '', null);
        meta.recording.active = false;
        return done(`Recording stopped with ${meta.recording.frames.length} frame(s)` + (meta.recording.full ? ` (it reached the ${MAX_FRAMES}-frame limit).` : '.') + ' Call export to save the GIF.');
      }
      case 'export': {
        const rec = meta.recording;
        if (!rec || !rec.frames.length) throw new ToolError('There is nothing to export: record some actions first (start_recording).');
        const delay = Math.min(Math.max(Number(options.frameDelayMs) || 900, 100), 5000);
        const parts = [CISGif.header(rec.width, rec.height)];
        for (let i = 0; i < rec.frames.length; i++) {
          parts.push(CISGif.frame(rec.frames[i], rec.width, rec.height, i === rec.frames.length - 1 ? delay * 2 : delay));
          await sleep(0); // keep the bridge connection breathing during a long encode
        }
        parts.push(CISGif.trailer());
        const bytes = CISGif.join(parts);
        const data = await blobToBase64(new Blob([bytes], { type: 'image/gif' }));
        const name = String(args.filename || 'claufari-recording.gif').replace(/[\\/:]+/g, '-');
        const result = done(`GIF made: ${rec.frames.length} frame(s), ${rec.width}x${rec.height}, ${Math.round(bytes.length / 1024)} KB.`);
        result.files = [{ name: /\.gif$/i.test(name) ? name : name + '.gif', mimeType: 'image/gif', data }];
        return result;
      }
      case 'clear':
        meta.recording = null;
        return done('Recording cleared.');
      default:
        throw new ToolError('gif_creator action must be start_recording, stop_recording, export or clear.');
    }
  }

  // Search a tab for elements matching a description, in every frame. Used by find and by
  // actions that name their target in words.
  async function searchPage(tab, query, loose) {
    let r = await page(tab.id, 'find', { query }, 30000);
    let matches = r.matches.slice();
    let total = r.total;
    if (r.foreignFrames) {
      // Also look inside frames embedded from other sites.
      const registry = await mapFrames(tab.id);
      for (const entry of Array.from(registry.byKey.values()).slice(0, 12)) {
        if (entry.frameId == null) continue;
        try {
          const inner = await page(tab.id, 'find', { query }, 15000, entry.frameId);
          if (!inner.matches.length) continue;
          const origin = await originOf(tab.id, entry, false);
          for (const m of inner.matches) matches.push(Object.assign({}, m, { x: m.x + origin.x, y: m.y + origin.y, inFrame: true }));
          total += inner.total;
        } catch (e) { /* a frame that cannot be searched is skipped */ }
      }
      matches.sort((x, y) => (y.score || 0) - (x.score || 0));
      matches = matches.slice(0, 20);
    }
    // Nothing fits every word: for find (never for an action) show what comes closest.
    if (!matches.length && loose) {
      r = await page(tab.id, 'find', { query, loose: true }, 30000);
      return { matches: r.matches.slice(), total: r.total, closest: !!r.closest, soleFit: r.soleFit || null };
    }
    return { matches, total, closest: false };
  }

  const describeMatch = (tab, m) => {
    const at = fromPage(tab.id, m.x, m.y);
    return `${m.ref}: ${m.role}${m.name ? ' ' + JSON.stringify(m.name) : ''} at (${at[0]}, ${at[1]})${m.visible ? '' : ' offscreen'}`;
  };

  // An action may name its element in words ("target") instead of a ref or a coordinate,
  // which saves the separate find call. It is used only when one element clearly fits best;
  // otherwise the candidates are listed and nothing is done.
  const CONTROL_ROLES = ['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'file-input'];
  const isControl = (m) => CONTROL_ROLES.includes(m.role) || (m.attrs || []).includes('editable');

  async function resolveNamedTarget(tab, args, want) {
    metaFor(tab.id).targetNote = '';
    if (args.ref || args.coordinate || typeof args.target !== 'string' || !args.target.trim()) return args;
    const query = args.target.trim();
    let { matches } = await searchPage(tab, query);
    // Filling in a form means a form control: a heading that happens to carry the same
    // words ("Dropdown List" above the dropdown) is not what was meant.
    if (want === 'control' && matches.some(isControl)) matches = matches.filter(isControl);
    if (!matches.length) {
      // Say what came closest, with refs, so the next call can act on one of them at once.
      let closest = [];
      let loose = null;
      try { loose = await searchPage(tab, query, true); closest = loose.matches.slice(0, 5); } catch (e) { closest = []; }
      const sole = loose && loose.soleFit;
      if (sole && (want !== 'control' || CONTROL_ROLES.includes(sole.role))) {
        metaFor(tab.id).targetNote = `Nothing matches every word of "${query}"; used ${sole.role} "${sole.name}", the only one on screen of that kind with a word of it.`;
        return Object.assign({}, args, { ref: sole.ref });
      }
      const listed = closest.length ? ' Closest, by ref:\n' + closest.map((m) => describeMatch(tab, m)).join('\n') : ' Try other words, or use find or read_page to see what is there.';
      const message = `Nothing on the page matches all of "${query}", so nothing was done.${listed}`;
      throw closest.length ? pageError(message) : new ToolError(message);
    }
    const best = matches[0].score || 0;
    let top = matches.filter((m) => (m.score || 0) >= best - 0.25); // names of similar length score within hundredths of each other
    if (top.length > 1 && top.some((m) => m.visible)) top = top.filter((m) => m.visible); // what is on screen wins a tie
    if (top.length > 1 && top.some((m) => m.inDialog) && top.some((m) => !m.inDialog)) top = top.filter((m) => m.inDialog); // then an open dialog is in front of the rest (a drawer parked off screen is not)
    if (top.length > 1) {
      throw new ToolError(`${top.length} elements fit "${query}" equally well, so nothing was done. Name one by ref:\n` + top.slice(0, 6).map((m) => describeMatch(tab, m)).join('\n'));
    }
    return Object.assign({}, args, { ref: top[0].ref });
  }

  // ---------------------------------------------------------------- the computer tool

  // What changed after an action (docs/design/change-notes.md): the top frame watches from right
  // before the action until the page has settled, then names what changed in a few lines.
  async function watchFor(tab, kind) {
    const meta = metaFor(tab.id);
    meta.watching = null;
    meta.lastActed = Date.now(); // wait_for counts announcements from here
    try { await page(tab.id, 'watchChanges', {}, 1500, 0); meta.watching = kind; } catch (e) { /* no note this time */ }
  }

  async function changeLines(tab) {
    const meta = metaFor(tab.id);
    const kind = meta.watching;
    meta.watching = null;
    if (!kind) return [];
    let lines = [];
    try {
      const out = await page(tab.id, 'changes', { typing: kind === 'type', full: meta.fullText === true }, 1500, 0);
      meta.fullText = false;
      lines = out && Array.isArray(out.lines) ? out.lines.filter((l) => typeof l === 'string' && l) : [];
    } catch (e) { return []; }
    return lines.length ? ['What changed on the page:'].concat(lines.map((l) => '- ' + l)) : [];
  }

  // Stops a watch that no summary has collected (the action failed, or the page was replaced).
  function stopWatch(tab) {
    const meta = metaFor(tab.id);
    if (!meta.watching) return;
    meta.watching = null;
    page(tab.id, 'unwatch', {}, 1500, 0).catch(() => {});
  }

  async function afterAction(client, tab, seqBefore, lines, opened, point, pointerKind) {
    const notes = [];
    const picked = metaFor(tab.id).targetNote;
    if (picked) { metaFor(tab.id).targetNote = ''; lines = [picked].concat(lines); }
    // Show the person watching where Claude just pointed. Not waited for.
    if (point) page(tab.id, 'pointerShow', { x: point[0], y: point[1], kind: pointerKind || 'click', style: settings.pointer }, 1500, 0).catch(() => {});
    if (opened && perms.isNever(PERM.hostKey(opened))) {
      notes.push(`The link wanted a new tab on ${PERM.hostKey(opened)}, which is on the person's never-list for Claude, so it was not opened.`);
    } else if (opened) {
      try {
        const created = await B.tabs.create({ windowId: tab.windowId, url: opened, active: true });
        if (!state.shared.has(tab.id) || ownerOf(tab.id)) adopt(ownerOf(tab.id) || client, created.id);
        else adopt(client, created.id);
        await waitForLoad(created.id, 20000, -1);
        const fresh = await tabOrNull(created.id);
        notes.push(`The link opens in a new tab: tab ${created.id} is now ${fresh ? fresh.url : opened}.`);
      } catch (e) {
        notes.push(`The link wanted a new tab (${opened}) but Safari did not open it: ${(e && e.message) || e}`);
      }
    }
    const moved = await settle(tab.id, seqBefore, tab.url, tab.windowId);
    if (moved) notes.push(moved);
    // Asked even after a navigation: a single-page app changing its route is the same document
    // and worth describing, and a page that really loaded anew has no watcher and says nothing.
    for (const line of await changeLines(tab)) notes.push(line);
    const bounced = takeBounce(tab.id);
    if (bounced) notes.push(bounced);
    const found = await drain(tab.id);
    for (const n of dialogNotes(found)) notes.push(n);
    for (const n of changeNotes(tab.id)) notes.push(n);
    if (metaFor(tab.id).recording) {
      const current = await tabOrNull(tab.id);
      if (current) await recordFrame(current, lines[0], point || null);
    }
    return done(lines.concat(notes).filter(Boolean).join('\n'));
  }

  async function computer(client, args) {
    const action = String(args.action || '');
    if (action === 'wait') {
      const asked = Number(args.duration);
      const seconds = Math.min(Math.max(Number.isFinite(asked) && args.duration !== '' && args.duration !== null ? asked : 1, 0), 10);
      await sleep(seconds * 1000);
      return done(`Waited ${seconds} s.`);
    }
    const tab = await scopedTab(client, args.tabId);
    const meta = metaFor(tab.id);
    const seq = meta.nav.seq;
    if (['left_click', 'right_click', 'double_click', 'triple_click', 'hover', 'scroll_to', 'screenshot'].includes(action)) args = await resolveNamedTarget(tab, args);
    // Moving the pointer or the page does not navigate: no need to wait and watch for it.
    if (action === 'hover' || action === 'scroll' || action === 'scroll_to') meta.noNavigation = true;
    const watched = { left_click: 'click', right_click: 'click', double_click: 'click', triple_click: 'click', left_click_drag: 'click', hover: 'hover', type: 'type', key: 'type' }[action];
    if (!watched) return runComputer(client, tab, action, args, meta, seq);
    await watchFor(tab, watched);
    meta.fullText = args.full_text === true;
    try {
      return await runComputer(client, tab, action, args, meta, seq);
    } finally {
      stopWatch(tab); // an action that failed leaves no watcher behind
    }
  }

  async function runComputer(client, tab, action, args, meta, seq) {
    switch (action) {
      case 'screenshot': return screenshot(tab, args);
      case 'zoom': return zoom(tab, args);

      case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
        const params = targetParams(tab.id, args);
        params.button = action === 'right_click' ? 'right' : 'left';
        params.count = action === 'double_click' ? 2 : action === 'triple_click' ? 3 : 1;
        params.modifiers = args.modifiers || '';
        const holdMs = (action === 'left_click' || action === 'right_click') ? Math.round(Math.max(0, Math.min(10, Number(args.hold) || 0)) * 1000) : 0;
        if (holdMs) params.holdMs = holdMs;
        if (settings.realClicks && !client.noRealClicks && action === 'left_click' && !params.modifiers && !holdMs) params.real = true;
        let r = await act(tab, 'click', params, holdMs ? 15000 + holdMs : undefined, 'pointer');
        let how = r.heldMs ? ` (pressed and held ${(r.heldMs / 1000).toFixed(1)} s)` : '';
        if (r.pending) {
          // The element is marked: have it pressed for real, then let the page-side script finish.
          const frameId = r.frame ? (await entryForKey(tab.id, r.frame)).frameId : 0;
          const pressed = await axAct(tab, { marker: r.pending.marker });
          const finished = await page(tab.id, 'finishClick', { marker: r.pending.marker, ok: !!pressed.ok, reason: pressed.reason || '' }, undefined, frameId);
          r = Object.assign({}, r, finished);
          how = finished.real ? ' (real click)' : ` (simulated click${axWhy(client, pressed.reason, finished.hidden)})`;
        }
        const at = fromPage(tab.id, r.x, r.y);
        const verb = { left_click: 'Clicked', right_click: 'Right-clicked', double_click: 'Double-clicked', triple_click: 'Triple-clicked' }[action];
        const lines = [`${verb} ${r.target} at (${at[0]}, ${at[1]})${how}.`];
        if (r.prevented) lines.push('The page handled the click itself (it cancelled the default action).');
        return afterAction(client, tab, seq, lines.concat(r.notes || []), r.opened, [r.x, r.y]);
      }

      case 'hover': {
        const r = await act(tab, 'hover', targetParams(tab.id, args));
        const at = fromPage(tab.id, r.x, r.y);
        return afterAction(client, tab, seq, [`Hovering over ${r.target} at (${at[0]}, ${at[1]}).`].concat(r.notes || []), null, [r.x, r.y], 'move');
      }

      case 'type': {
        if (typeof args.text !== 'string' || !args.text) throw new ToolError('type needs non-empty "text".');
        const r = await act(tab, 'type', { text: args.text }, 60000, 'keyboard');
        const lines = r.across > 1
          ? [`Typed ${r.typed} character(s), starting in ${r.into}; the focus moved on through ${r.across} fields.${r.values ? ' They now read: ' + r.values.map((v) => JSON.stringify(v)).join(', ') + '.' : ''}`]
          : [`Typed ${r.typed} character(s) into ${r.into}.`];
        if (r.value !== undefined) lines.push(`The field now reads: ${JSON.stringify(r.value)}`);
        return afterAction(client, tab, seq, lines.concat(r.notes || []));
      }

      case 'key': {
        const keys = String(args.text || '').trim();
        if (!keys) throw new ToolError('key needs "text", for example "Enter" or "cmd+a".');
        const chord = keys.toLowerCase().replace(/\s+/g, '');
        if (['cmd+r', 'meta+r', 'ctrl+r', 'f5', 'cmd+shift+r'].includes(chord)) {
          await B.tabs.reload(tab.id);
          await waitForLoad(tab.id, 30000, seq);
          const fresh = await tabOrNull(tab.id);
          return done(`Reloaded ${fresh ? fresh.url : 'the page'}.`);
        }
        if (/^(cmd|meta|ctrl)\+(=|\+|-|0|plus|minus)$/.test(chord)) throw new ToolError('Page zoom shortcuts are not available. Use the zoom action to look closer.');
        if (/^(cmd|meta)\+(w|q|t|n|l|,)$/.test(chord)) throw new ToolError('That is a Safari shortcut, not a page key. Use tabs_create, tabs_close and navigate instead.');
        const r = await act(tab, 'key', { keys, repeat: args.repeat }, 60000, 'keyboard');
        return afterAction(client, tab, seq, [`Pressed ${r.pressed} (focus: ${r.focus}).`].concat(r.notes || []));
      }

      case 'scroll': {
        const amount = Math.min(Math.max(Number(args.scroll_amount) || 3, 1), 10) * 100;
        const direction = args.scroll_direction || 'down';
        const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
        const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
        let point = args.coordinate ? toPage(tab.id, args.coordinate) : null;
        if (!point && !args.ref) {
          const info = await page(tab.id, 'info');
          point = [info.width / 2, info.height / 2];
        }
        const r = await act(tab, 'scroll', args.ref ? { ref: String(args.ref), dx, dy } : { point, dx, dy });
        const lines = [];
        if (r.handledByPage) lines.push('The page handled the wheel event itself.');
        else if (!r.moved.x && !r.moved.y) lines.push(`Nothing scrolled ${direction}: ${r.inside} is already at its ${direction === 'down' ? 'bottom' : direction === 'up' ? 'top' : direction + ' edge'}.`);
        else lines.push(`Scrolled ${r.inside} ${direction} by ${Math.abs(Math.round(r.moved.x || r.moved.y))} px.`);
        lines.push(`Page position: ${r.page.y} of ${r.page.maxY} px down` + (r.page.maxX ? `, ${r.page.x} of ${r.page.maxX} px across.` : '.'));
        return afterAction(client, tab, seq, lines);
      }

      case 'scroll_to': {
        if (!args.ref) throw new ToolError('scroll_to needs "ref".');
        const r = await act(tab, 'scrollTo', { ref: String(args.ref) });
        const at = fromPage(tab.id, r.x, r.y);
        return done(`Scrolled to ${r.target}; it is now at (${at[0]}, ${at[1]})` + (r.visible ? '.' : ', still outside the viewport.'));
      }

      case 'left_click_drag': {
        let startRef = args.start_coordinate ? '' : String(args.start_ref || '');
        let endRef = args.coordinate ? '' : String(args.ref || '');
        if (!startRef && !args.start_coordinate && args.start_target) startRef = (await resolveNamedTarget(tab, { target: String(args.start_target) })).ref;
        if (!endRef && !args.coordinate && args.target) endRef = (await resolveNamedTarget(tab, { target: String(args.target) })).ref;
        if ((!startRef && !args.start_coordinate) || (!endRef && !args.coordinate)) throw new ToolError('left_click_drag needs where it starts ("start_coordinate", "start_ref" or "start_target") and where it ends ("coordinate", "ref" or "target").');
        const holdMs = Math.round(Math.max(0, Math.min(10, Number(args.hold) || 0)) * 1000);
        const r = await act(tab, 'drag', { from: startRef ? null : toPage(tab.id, args.start_coordinate), fromRef: startRef, to: endRef ? null : toPage(tab.id, args.coordinate), toRef: endRef, modifiers: args.modifiers || '', holdMs }, 15000 + holdMs);
        const held = r.heldMs ? `, held ${(r.heldMs / 1000).toFixed(1)} s before release` : '';
        const lines = [`Dragged from ${r.from} to ${r.to}` + (r.htmlDragAndDrop ? ` (HTML drag-and-drop${held}).` : ` (mouse events${held}).`)];
        return afterAction(client, tab, seq, lines.concat(r.notes || []));
      }

      default:
        throw new ToolError(`Unknown computer action "${action}".`);
    }
  }

  // ---------------------------------------------------------------- javascript_tool

  // Runs inside the page. Must be self-contained: it is serialized and injected.
  async function pageEval(code, limit, runId) {
    // The same names and shapes page-hook.js hides in network bodies (keep the two in step): a
    // secret word as a whole word of the name, so "apiToken" and "pin" count, and "author",
    // "passengers" and "compass" do not. Numbers only under names for numbers people keep secret.
    const STRONG = new RegExp([
      'pass(word|wd|phrase|code)', '(^|_)pass(_|$)', 'passport_?(number|num|no)', '(^|_)pwd?(_|$)', 'secret', 'token(?!s(_|$))', 'cookie',
      'credential', 'csrf', 'xsrf', 'jwt', 'bearer', '(api|access|secret|private|signing|encryption|client|master|license)_?key',
      'signature', '(^|_)sig(_|$)', 'assertion', 'code_?verifier', '(^|_)(otp|totp|hotp|mfa|2fa)(_|$)', 'one_?time',
      '(verification|recovery|backup|security)_?code', '(^|_)pin(_?code)?(_|$)', 'cvc', 'cvv', 'cvn', '(^|_)csc(_|$)',
      '(^|_)cvd(_|$)', '(^|_)cid(_|$)', '(^|_)cv2(_|$)', 'verification_?value', 'card_?(verification|security)',
      'card_?(number|num|no|code)(_|$)', '(^|_)cc_?(num|number)(_|$)', '(^|_)pan(_|$)', '(^|_)ssn(_|$)', 'social_?security', 'iban',
      'routing_?number', 'account_?(number|num|no)(_|$)',
    ].join('|'));
    const WEAK = /session|(^|_)sid(_|$)|auth(?!or(?!i[sz]))/;
    const NUMERIC = /pass|(^|_)pwd?(_|$)|(^|_)pin(_|$)|pin_?code|otp|cvc|cvv|cvn|csc|cvd|(^|_)cid(_|$)|cv2|verification|card|(^|_)cc_|(^|_)pan(_|$)|ssn|iban|routing|account|code/;
    const normal = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const secretName = (name) => { const n = normal(name); return STRONG.test(n) || WEAK.test(n); };
    const HIDDEN = '[hidden: looks like a credential]';
    // A token's look: long, mixing both cases with digits, or long hex. Paths and file names are not tokens.
    const secretish = (s) => {
      if (/^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}$/.test(s)) return true;
      if (s.length < 40 || (s.match(/\//g) || []).length > 1 || /\.(m?js|css|png|jpe?g|gif|svg|webp|avif|woff2?|ttf|json|html?|map|pdf)$/i.test(s)) return false;
      return (s.length <= 4096 && /^[A-Za-z0-9+/_=.-]+$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) || /^[0-9a-f]+$/i.test(s);
    };
    const cookieish = (s) => s.length > 12 && /^\s*[\w.%~-]+=[^;]*(;\s*[\w.%~-]+=[^;]*)+;?\s*$/.test(s);
    const clean = (s) => {
      if (secretish(s)) return HIDDEN;
      if (cookieish(s)) return '[cookie values hidden; names: ' + s.split(';').map((p) => p.split('=')[0].trim()).filter(Boolean).join(', ') + ']';
      return s.length > 20000 ? s.slice(0, 20000) + '\u2026' : s;
    };
    const seen = new WeakSet();
    const plain = (v, depth, key) => {
      if (key && v != null && typeof v !== 'object' && typeof v !== 'boolean' && typeof v !== 'function' && String(v) !== '' && secretName(key)) {
        if (typeof v !== 'number' && typeof v !== 'bigint') return HIDDEN;
        if (NUMERIC.test(normal(key))) return HIDDEN;
      }
      if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
      if (v === undefined) return undefined;
      if (typeof v === 'bigint') return v.toString() + 'n';
      if (typeof v === 'string') return clean(v);
      if (typeof v === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
      if (typeof v === 'symbol') return v.toString();
      if (v instanceof Error) return { error: v.name, message: v.message };
      if (typeof Node !== 'undefined' && v instanceof Node) {
        if (v.nodeType === 1) { const html = v.outerHTML || ''; return '[element] ' + (html.length > 400 ? html.slice(0, 400) + '\u2026' : html); }
        return '[' + v.nodeName + '] ' + String(v.nodeValue || '').slice(0, 200);
      }
      if (typeof Window !== 'undefined' && v instanceof Window) return '[Window]';
      if (depth > 6) return '[deeper levels left out]';
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
      if (v instanceof RegExp) return v.toString();
      if (v instanceof Map) return { Map: plain(Array.from(v.entries()).slice(0, 100), depth + 1) };
      if (v instanceof Set) return { Set: plain(Array.from(v.values()).slice(0, 200), depth + 1) };
      const listLike = Array.isArray(v) || (typeof v.length === 'number' && typeof v.item === 'function') || ArrayBuffer.isView(v);
      if (listLike) {
        const arr = Array.from(v);
        const out = arr.slice(0, 200).map((x) => { const p = plain(x, depth + 1); return p === undefined ? null : p; });
        if (arr.length > 200) out.push('\u2026' + (arr.length - 200) + ' more');
        return out;
      }
      const out = {};
      let n = 0;
      for (const k in v) {
        if (++n > 200) { out['\u2026'] = 'more keys'; break; }
        let val;
        try { val = v[k]; } catch (e) { val = '[threw]'; }
        const p = plain(val, depth + 1, k);
        if (p !== undefined) out[k] = p;
      }
      if (n === 0) { try { const s = String(v); if (s !== '[object Object]') return clean(s); } catch (e) { /* fall through */ } }
      return out;
    };

    // Places in the code where a new statement can begin at the top level (after a ";", a
    // line break or a block's "}" that is not inside brackets, a string, a template or a comment).
    const cutPoints = (src) => {
      const cuts = [0];
      const templates = [];
      let depth = 0;
      let mode = '';
      for (let i = 0; i < src.length; i++) {
        const c = src[i];
        const d = src[i + 1];
        if (mode === 'line') { if (c === '\n') { mode = ''; if (depth === 0) cuts.push(i + 1); } continue; }
        if (mode === 'block') { if (c === '*' && d === '/') { mode = ''; i++; } continue; }
        if (mode === '"' || mode === "'") { if (c === '\\') i++; else if (c === mode) mode = ''; continue; }
        if (mode === '`') {
          if (c === '\\') i++;
          else if (c === '`') mode = '';
          else if (c === '$' && d === '{') { templates.push(depth); depth++; mode = ''; i++; }
          continue;
        }
        if (c === '/' && d === '/') { mode = 'line'; i++; continue; }
        if (c === '/' && d === '*') { mode = 'block'; i++; continue; }
        if (c === '"' || c === "'" || c === '`') { mode = c; continue; }
        if (c === '(' || c === '[' || c === '{') { depth++; continue; }
        if (c === ')' || c === ']' || c === '}') {
          depth--;
          if (templates.length && templates[templates.length - 1] === depth) { templates.pop(); mode = '`'; continue; }
          // A block that ends at the top level ("for (...) { ... } out.join()") ends a statement too.
          if (c === '}' && depth === 0) cuts.push(i + 1);
          continue;
        }
        if ((c === ';' || c === '\n') && depth === 0) cuts.push(i + 1);
      }
      return cuts;
    };
    const NOT_A_VALUE = /^(const|let|var|if|for|while|do|switch|try|throw|return|function|class|break|continue|import|export|debugger)\b/;

    // Which scripts are still running, so a script past the time limit can be told apart from
    // one that has just ended.
    const RUNNING = Symbol.for('claufari.running');
    const running = window[RUNNING] || (window[RUNNING] = new Set());
    running.add(runId);
    let value;
    try {
      const run = (0, eval);
      try {
        value = run(code); // plain code: eval already yields the value of the last statement
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        // Probably "await" (or "return") at the top level: run it as an async function body,
        // returning the value of the last statement like the plain case does.
        let fn = null;
        const cuts = cutPoints(code);
        for (let k = cuts.length - 1; k >= 0 && k >= cuts.length - 20 && !fn; k--) {
          const tail = code.slice(cuts[k]).trim().replace(/;+$/, '').trim();
          if (!tail || NOT_A_VALUE.test(tail)) continue;
          try { fn = run('(async () => {' + code.slice(0, cuts[k]) + '\nreturn (' + tail + '\n);\n})'); } catch (e2) { if (!(e2 instanceof SyntaxError)) throw e2; }
        }
        if (!fn) fn = run('(async () => {' + code + '\n})');
        value = fn();
      }
      if (value && typeof value.then === 'function') value = await value;
    } catch (e) {
      if (e && e.name === 'EvalError') return { csp: true };
      return { threw: true, text: e && e.name ? e.name + ': ' + e.message : String(e) };
    } finally {
      running.delete(runId);
    }
    let out;
    if (value === undefined) out = 'undefined';
    else if (typeof value === 'string') out = value === '' ? '"" (an empty string)' : clean(value);
    else {
      try { const p = plain(value, 0); out = typeof p === 'string' ? p : JSON.stringify(p, null, 2); } catch (e) { out = undefined; }
      if (out === undefined) { try { out = String(value); } catch (e) { out = '[unprintable value]'; } }
    }
    if (out.length > limit) out = out.slice(0, limit) + '\n\u2026[cut at ' + limit + ' characters]';
    return { ok: true, text: out };
  }

  // emulate_media. Runs in the page twice per change: in the extension's own world ('css'),
  // to rewrite the media queries of every stylesheet, and in the page's world ('js'), so the
  // page's own matchMedia answers and its change listeners agree. Each media list keeps the
  // text the site wrote, so a query is always rewritten from that and "back to normal"
  // restores it exactly. A stylesheet from another site that the page may not read (no CORS)
  // is fetched by the extension and given as `copies`: a copy with absolute links takes its
  // place while emulation is on. The 'css' run answers with the stylesheets it could not read.
  function mediaPage(opts, mode, copies) {
    const K = Symbol.for('claufari.media');
    const YES = '(min-width: 0px)';
    const NO = '(not (min-width: 0px))';
    const rewrite = (q, o) => {
      let out = q;
      if (o.colorScheme) out = out.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (m, v) => (v.toLowerCase() === o.colorScheme ? YES : NO));
      // "tv" is a media type that never matches.
      if (o.media === 'print') out = out.replace(/\bprint\b/gi, 'all').replace(/\bscreen\b/gi, 'tv');
      return out;
    };
    const wanted = !!(opts.colorScheme || opts.media);
    if (!window[K] && !wanted) return { missing: [] };
    const S = window[K] || (window[K] = { opts: {} });

    if (mode === 'js') {
      const MP = window.MediaQueryList && window.MediaQueryList.prototype;
      if (!MP) return { missing: [] };
      if (!S.matches) {
        const desc = Object.getOwnPropertyDescriptor(MP, 'matches');
        const realMatches = desc.get;
        const realMatchMedia = window.matchMedia;
        S.realMatches = realMatches;
        S.matches = function matches() {
          if (!(S.opts.colorScheme || S.opts.media)) return realMatches.call(this);
          return realMatches.call(realMatchMedia.call(window, rewrite(this.media, S.opts)));
        };
        Object.defineProperty(MP, 'matches', { configurable: true, enumerable: desc.enumerable, get: S.matches });
        // Without the early hook (it notes the lists the page listened to while loading),
        // note the ones it listens to from now on.
        if (!(window.__cisHook && window.__cisHook.mediaLists)) {
          S.lists = new Set();
          const seen = new WeakSet();
          const keep = (l) => { if (!seen.has(l)) { seen.add(l); S.lists.add(new WeakRef(l)); } };
          const nativeAdd = EventTarget.prototype.addEventListener;
          Object.defineProperty(MP, 'addEventListener', { configurable: true, writable: true, value: function addEventListener(type) { if (type === 'change') keep(this); return nativeAdd.apply(this, arguments); } });
          const nativeAddListener = MP.addListener;
          if (nativeAddListener) MP.addListener = function addListener() { keep(this); return nativeAddListener.apply(this, arguments); };
        }
      }
      const lists = [];
      for (const set of [window.__cisHook && window.__cisHook.mediaLists, S.lists]) {
        if (!set) continue;
        for (const ref of Array.from(set)) { const l = ref.deref(); if (l) lists.push(l); else set.delete(ref); }
      }
      const before = lists.map((l) => l.matches);
      S.opts = opts;
      lists.forEach((l, i) => {
        const m = l.matches;
        if (m !== before[i]) { try { l.dispatchEvent(new MediaQueryListEvent('change', { media: l.media, matches: m })); } catch (e) { /* the page's listener threw */ } }
      });
      return { missing: [] };
    }

    S.opts = opts;
    if (!S.orig) { S.orig = new WeakMap(); S.copies = new Map(); }
    const missing = [];
    const absolute = (text, base) => {
      const abs = (u) => { try { return new URL(u, base).href; } catch (e) { return u; } };
      return text
        .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, q, u) => (/^(data:|#|[a-z][a-z0-9+.-]*:)/i.test(u) ? m : `url("${abs(u)}")`))
        .replace(/@import\s+(['"])(.*?)\1/gi, (m, q, u) => `@import "${abs(u)}"`);
    };
    const readable = (sheet) => { try { return !!sheet.cssRules; } catch (e) { return false; } };
    if (wanted) {
      for (const link of Array.from(document.querySelectorAll('link[rel~="stylesheet"]'))) {
        const sheet = link.sheet;
        if (!sheet || S.copies.has(link) || readable(sheet)) continue;
        const text = copies && sheet.href ? copies[sheet.href] : undefined;
        if (typeof text !== 'string') { if (sheet.href) missing.push(sheet.href); continue; }
        const copy = document.createElement('style');
        copy.setAttribute('data-claufari', 'copy');
        if (link.media) copy.media = link.media;
        copy.textContent = absolute(text, sheet.href);
        link.after(copy);
        sheet.disabled = true;
        S.copies.set(link, copy);
      }
    } else {
      for (const [link, copy] of S.copies) { copy.remove(); if (link.sheet) link.sheet.disabled = false; }
      S.copies.clear();
    }
    const fix = (list) => {
      if (!list) return;
      let base = S.orig.get(list);
      if (base === undefined) { base = list.mediaText; S.orig.set(list, base); }
      if (!base) return;
      const next = rewrite(base, S.opts);
      if (list.mediaText !== next) list.mediaText = next;
    };
    const visit = (sheet) => {
      if (!sheet) return;
      fix(sheet.media);
      let rules;
      try { rules = sheet.cssRules; } catch (e) { return; }
      walk(rules);
    };
    const walk = (rules) => {
      for (const r of rules) {
        if (r.media) fix(r.media); // @media, @import
        if (r.styleSheet) visit(r.styleSheet); // the sheet an @import brings in
        if (r.cssRules) walk(r.cssRules); // @supports, @layer, @container, nesting
      }
    };
    // Form controls and system colors follow the real setting unless the page's root says
    // which scheme to use; on a page that supports both, say the emulated one.
    const scheme = () => {
      let tag = S.tag;
      if (tag && tag.sheet) tag.sheet.disabled = true;
      const meta = document.querySelector('meta[name="color-scheme"]');
      const declared = getComputedStyle(document.documentElement).colorScheme + ' ' + (meta ? meta.content : '');
      const both = /\bdark\b/.test(declared) && /\blight\b/.test(declared);
      const css = S.opts.colorScheme && both ? `:root{color-scheme:${S.opts.colorScheme} !important}` : '';
      if (!css) { if (tag) tag.textContent = ''; return; }
      if (!tag || !tag.isConnected) {
        tag = S.tag = document.createElement('style');
        tag.setAttribute('data-claufari', 'color-scheme');
        (document.head || document.documentElement).appendChild(tag);
      }
      tag.textContent = css;
      if (tag.sheet) tag.sheet.disabled = false;
    };
    const all = () => {
      for (const s of Array.from(document.styleSheets)) if (!S.tag || s.ownerNode !== S.tag) visit(s);
      for (const s of document.adoptedStyleSheets || []) visit(s);
      scheme();
    };
    S.all = all;
    if (!S.observer) {
      // Styles the page adds later: a <style> is ready at once, a <link> when it has loaded.
      let queued = false;
      const later = () => { if (queued) return; queued = true; Promise.resolve().then(() => { queued = false; S.all(); }); };
      S.observer = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) {
          if ((n.nodeName === 'STYLE' || n.nodeName === 'LINK') && n !== S.tag) { later(); return; }
        }
      });
      S.observer.observe(document, { childList: true, subtree: true });
      document.addEventListener('load', (e) => { if (e.target && e.target.nodeName === 'LINK') later(); }, true);
    }
    all();
    return { missing };
  }

  // A stylesheet the page may not read, fetched by the extension (it may fetch any site).
  async function fetchStylesheet(href) {
    try {
      const r = await withTimeout(fetch(href, { credentials: 'omit', cache: 'force-cache' }), 5000, 'timeout');
      if (!r.ok) return null;
      const t = await r.text();
      return t.length > 3000000 ? null : t;
    } catch (e) { return null; }
  }

  async function applyMedia(tabId, opts) {
    const run = async (mode, copies) => {
      const call = (target) => B.scripting.executeScript(Object.assign({ target, func: mediaPage, args: [opts, mode, copies || null] }, mode === 'js' ? { world: 'MAIN' } : {}));
      try { return (await withTimeout(call({ tabId, allFrames: true }), 5000, 'timeout')) || []; } catch (e) {
        try { return (await withTimeout(call({ tabId }), 5000, 'timeout')) || []; } catch (e2) { if (mode === 'css') throw e2; return []; }
      }
    };
    const first = await run('css');
    const missing = Array.from(new Set([].concat(...first.map((r) => (r && r.result && r.result.missing) || []))))
      .filter((h) => /^https?:/i.test(h)).slice(0, 30);
    if (missing.length) {
      const copies = {};
      await Promise.all(missing.map(async (h) => { const t = await fetchStylesheet(h); if (t != null) copies[h] = t; }));
      if (Object.keys(copies).length) await run('css', copies);
    }
    await run('js');
  }

  // A script past javascript_tool's time limit goes on running in the page: one that never
  // ended grew a tab to 35.8 GB and froze the Mac (7 Dec 2026). A page cannot stop a script
  // from outside it, so the tab is reloaded. Returns the error to give Claude.
  async function stopRunaway(tab, world, runId) {
    const still = (id) => { const r = window[Symbol.for('claufari.running')]; return !!(r && r.has(id)); };
    let running = true; // no answer at all: the page is stuck in the script
    try {
      running = firstResult(await withTimeout(B.scripting.executeScript(Object.assign({ target: { tabId: tab.id }, func: still, args: [runId] }, world === 'page' ? { world: 'MAIN' } : {})), 5000, 'timeout')) !== false;
    } catch (e) { running = true; }
    if (!running) return new ToolError('The script did not finish within 40 s. It has ended since, but its value was not kept: run it again with less to do.');
    try {
      const seq = metaFor(tab.id).nav.seq;
      await B.tabs.reload(tab.id);
      await waitForLoad(tab.id, 30000, seq);
    } catch (e) {
      return new ToolError(`The script did not finish within 40 s and is still running in the page, using its memory and processor. Reloading the tab to stop it failed (${(e && e.message) || e}): reload or close the tab.`);
    }
    const shared = state.shared.has(tab.id) ? ' This is a tab the person shared with you: tell them it was reloaded.' : '';
    // A loop with no pause holds the page itself, and Safari cannot reload a page that never
    // lets go: say so rather than claim it stopped.
    let answers = false;
    try { answers = Array.isArray(await withTimeout(B.scripting.executeScript({ target: { tabId: tab.id }, func: () => true }), 3000, 'timeout')); } catch (e) { answers = false; }
    if (!answers) {
      return new ToolError('The script did not finish within 40 s and still holds the page (a loop with no pause), so it does not answer and Safari could not reload it. Close the tab with tabs_close to stop it' + (state.shared.has(tab.id) ? ' (this is a tab the person shared with you: ask them first)' : '') + '.');
    }
    return new ToolError('The script did not finish within 40 s and was still running in the page, where a script that never ends keeps using memory and the processor, so Claufari reloaded the tab to stop it. Anything not saved on the page is gone.' + shared + ' Check that loops end, and split long work into shorter calls.');
  }

  // The PDF a page shows, as bytes for the bridge to read, when the page's own text is short
  // (a PDF opened as the page, or a portal page around one). null when there is none.
  async function pdfForPage(tab, r) {
    if ((r.total || 0) > 1500) return null;
    let found = null;
    try { found = await page(tab.id, 'pdfSource', {}); } catch (e) { return null; }
    if (!found || !found.src) return null;
    const parts = []; // 3 MB pieces, a multiple of 3 bytes, so their base64 joins cleanly
    let offset = 0;
    for (let i = 0; i < 20; i++) {
      const c = await page(tab.id, 'pdfBytes', { src: found.src, offset }, 60000);
      if (c.error) return done(`Title: ${r.title}\nURL: ${r.url}\n\nThis page shows a PDF (${found.src.slice(0, 200)}), but its text could not be read: ${c.error} Take a screenshot to see it.`);
      parts.push(c.data);
      offset = c.end;
      if (c.end >= c.total) break;
    }
    const name = (found.src.startsWith('blob:') ? 'document' : decodeURIComponent(found.src.split(/[?#]/)[0].split('/').pop() || 'document')).replace(/[^\w.-]+/g, '_').slice(0, 80);
    const pageOwn = found.whole ? '' : (r.text || '').trim().slice(0, 300);
    return {
      content: [text('Reading the PDF.')], // replaced by the bridge with the PDF's text
      pdf: { head: `Title: ${r.title}\nURL: ${r.url}`, data: parts.join(''), name: /\.pdf$/i.test(name) ? name : name + '.pdf', src: found.src.startsWith('blob:') ? 'a blob: link in the page' : found.src.slice(0, 300), pageText: pageOwn },
    };
  }

  // ---------------------------------------------------------------- save_download
  //
  // Saves a file the page offers to this Mac, without Safari's own download (which waits on
  // Safari's per-site "allow downloads?" question, a prompt Claude cannot see). Either a link
  // ("url"), fetched in the page with the person's sign-in, or a Download button: page-hook.js
  // is armed, the button is clicked, and the file the page then makes is caught and read.

  const DOWNLOAD_MAX = 50 * 1024 * 1024;
  const DOWNLOAD_PIECE = 3 * 1024 * 1024;

  async function inFrames(tab, func, args, frameIds) {
    const target = frameIds ? { tabId: tab.id, frameIds } : { tabId: tab.id, allFrames: true };
    let results = [];
    try { results = await B.scripting.executeScript({ target, world: 'MAIN', func, args: args || [] }); } catch (e) {
      if (frameIds) throw e;
      try { results = await B.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func, args: args || [] }); } catch (e2) { results = []; }
    }
    return (Array.isArray(results) ? results : []).filter((r) => r && typeof r === 'object');
  }

  const DOWNLOAD_TYPES = {
    'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac', 'audio/webm': '.weba',
    'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg',
    'application/pdf': '.pdf', 'application/zip': '.zip', 'application/json': '.json', 'text/csv': '.csv', 'text/plain': '.txt', 'text/html': '.html',
  };

  // A file name the page or the site suggested, made safe: no folders, no leading dots, no
  // control characters, and an extension from the file's type when it has none.
  function downloadName(given, src, type) {
    let name = String(given || '');
    if (!name) {
      try {
        const u = new URL(src);
        if (u.protocol === 'http:' || u.protocol === 'https:') name = decodeURIComponent(u.pathname.split('/').pop() || '');
      } catch (e) { name = ''; }
    }
    name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f:]/g, '').replace(/^[.\s]+/, '').trim().slice(0, 120);
    if (!name) name = 'download';
    const ext = DOWNLOAD_TYPES[String(type || '').split(';')[0].trim().toLowerCase()];
    if (ext && !/\.[A-Za-z0-9]{1,6}$/.test(name)) name += ext;
    return name;
  }

  function dispositionName(disposition) {
    const d = String(disposition || '');
    const star = d.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
    if (star) { try { return decodeURIComponent(star[1].trim()); } catch (e) { /* fall through */ } }
    const plain = d.match(/filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/);
    return plain ? (plain[1] || plain[2] || '').trim() : '';
  }

  function dataUrlBytes(src) {
    const m = String(src).match(/^data:([^,]*?),(.*)$/s);
    if (!m) throw new ToolError('That data: link is not readable.');
    const meta = m[1] || '';
    const type = meta.split(';')[0] || 'text/plain';
    let data;
    if (/;base64$/i.test(meta)) data = m[2].replace(/\s+/g, '');
    else {
      const bin = unescape(encodeURIComponent(decodeURIComponent(m[2])));
      data = btoa(bin);
    }
    const size = Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
    if (size > DOWNLOAD_MAX) throw new ToolError(`The file is ${Math.round(size / 1048576)} MB; save_download saves files up to 50 MB.`);
    return { data, type, size };
  }

  // A link, read in the page with the person's sign-in.
  async function linkBytes(tab, src, frameId) {
    const parts = [];
    let offset = 0;
    let type = '';
    let disposition = '';
    let total = 0;
    for (let i = 0; i < 40; i++) {
      const c = await page(tab.id, 'downloadBytes', { src, offset }, 60000, frameId);
      if (c.error) throw new ToolError(c.error);
      parts.push(c.data);
      type = type || c.type || '';
      disposition = disposition || c.disposition || '';
      offset = c.end;
      total = c.total;
      if (c.end >= c.total) break;
    }
    return { data: parts.join(''), type, disposition, size: total };
  }

  // A file the page made in memory and save_download caught, read from the page's world.
  async function heldBytes(tab, frameId, size) {
    if (size > DOWNLOAD_MAX) throw new ToolError(`The file is ${Math.round(size / 1048576)} MB; save_download saves files up to 50 MB.`);
    const parts = [];
    let offset = 0;
    for (let i = 0; i < 40 && offset < size; i++) {
      const [r] = await inFrames(tab, (o, n) => (window.__cisHook && window.__cisHook.downloadPiece ? window.__cisHook.downloadPiece(o, n) : { error: 'The page changed before the file could be read.' }), [offset, DOWNLOAD_PIECE], [frameId]);
      const c = r && r.result;
      if (!c || c.error) throw new ToolError((c && c.error) || 'The file the page made could not be read.');
      parts.push(c.data);
      offset = c.end;
    }
    return parts.join('');
  }

  async function saveDownload(client, args) {
    const tab = await scopedTab(client, args.tabId);
    const seq = metaFor(tab.id).nav.seq;
    await page(tab.id, 'info'); // reachable and prepared, with a clear error if not
    let src = '';
    let givenName = typeof args.filename === 'string' ? args.filename : '';
    let file = null;
    let how = '';
    if (typeof args.url === 'string' && args.url.trim()) {
      src = args.url.trim();
      if (!/^(https?|blob|data):/i.test(src)) throw new ToolError('"url" must be an http(s), blob: or data: link.');
      await recheck(tab);
      if (/^data:/i.test(src)) file = dataUrlBytes(src);
      else {
        const got = await linkBytes(tab, src, 0);
        file = got;
        givenName = givenName || dispositionName(got.disposition);
      }
      how = 'from the link';
    } else {
      const named = await resolveNamedTarget(tab, args);
      const params = Object.assign(targetParams(tab.id, named), { button: 'left', count: 1 });
      const waitS = Math.min(Math.max(Number(args.wait) || 15, 1), 30);
      const armed = await inFrames(tab, (ms) => !!(window.__cisHook && window.__cisHook.armDownload && window.__cisHook.armDownload(ms)), [(waitS + 5) * 1000]);
      if (!armed.some((r) => r.result === true)) throw new ToolError('Claufari\'s page script is not in this tab yet, so a download cannot be caught. Reload the tab (navigate to its address) and try again, or give "url" with the file\'s link.');
      let caught = null;
      let clicked = null;
      try {
        clicked = await act(tab, 'click', params, undefined, 'pointer');
        const until = Date.now() + waitS * 1000;
        while (!caught && Date.now() < until) {
          const found = await inFrames(tab, () => (window.__cisHook && window.__cisHook.caughtDownload ? window.__cisHook.caughtDownload() : null));
          const hit = found.find((r) => r.result && typeof r.result.href === 'string');
          if (hit) { caught = Object.assign({ frameId: typeof hit.frameId === 'number' ? hit.frameId : 0 }, hit.result); break; }
          await sleep(200);
        }
      } finally {
        await inFrames(tab, () => (window.__cisHook && window.__cisHook.disarmDownload ? window.__cisHook.disarmDownload() : false));
      }
      if (!caught) {
        throw new ToolError(`Clicked ${clicked && clicked.target ? clicked.target : 'it'}, but the page made no download within ${waitS} s. If the file takes longer to prepare, raise "wait" (up to 30). If the button is a plain link to the file, give "url" with its address (read_page shows links).`);
      }
      src = caught.href;
      givenName = givenName || caught.name;
      try {
        if (caught.held) {
          file = { data: await heldBytes(tab, caught.frameId, caught.size), type: caught.type, size: caught.size };
        } else if (/^data:/i.test(src)) {
          file = dataUrlBytes(src);
        } else {
          const got = await linkBytes(tab, src, caught.frameId);
          file = got;
          givenName = givenName || dispositionName(got.disposition);
        }
      } finally {
        await inFrames(tab, () => (window.__cisHook && window.__cisHook.forgetDownload ? window.__cisHook.forgetDownload() : false), [], [caught.frameId]).catch(() => []);
      }
      how = `after clicking ${clicked && clicked.target ? clicked.target : 'it'}`;
    }
    const name = downloadName(givenName, src, file.type);
    const where = /^blob:/i.test(src) ? 'a file the page made' : /^data:/i.test(src) ? 'a data: link' : src.slice(0, 300);
    const type = String(file.type || '').split(';')[0] || 'type not given';
    const res = await afterAction(client, tab, seq, [`Got ${name} (${file.size} bytes, ${type}) ${how}: ${where}.`]);
    res.files = [{ name, data: file.data, download: true }];
    return res;
  }

  async function javascriptTool(client, args) {
    if (args.action && args.action !== 'javascript_exec') throw new ToolError('javascript_tool only supports action "javascript_exec".');
    const code = String(args.text || '');
    if (!code.trim()) throw new ToolError('javascript_tool needs "text": the code to run.');
    const tab = await scopedTab(client, args.tabId);
    const seq = metaFor(tab.id).nav.seq;
    await page(tab.id, 'info'); // makes sure the page is reachable and prepared, with a clear error if not
    const LONG = 'The script did not finish within 40 s.';
    await recheck(tab);
    let world = 'page';
    let res;
    const runId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    try {
      res = firstResult(await withTimeout(B.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: pageEval, args: [code, 50000, runId] }), 40000, LONG));
      if (res && res.csp) {
        world = 'isolated';
        res = firstResult(await withTimeout(B.scripting.executeScript({ target: { tabId: tab.id }, func: pageEval, args: [code, 50000, runId] }), 40000, LONG));
      }
    } catch (e) {
      if (e instanceof ToolError && e.message === LONG) throw await stopRunaway(tab, world, runId);
      if (e instanceof ToolError) throw e;
      throw await accessProblem(tab.id, e);
    }
    if (!res) throw new ToolError('The page returned nothing: it may have navigated away while the script ran.');
    if (res.csp) throw new ToolError('This page forbids evaluating code, even from the extension. Use read_page, find and form_input instead.');
    const note = world === 'isolated'
      ? '\n(This site\'s Content-Security-Policy forbids eval in the page, so the code ran in the extension\'s isolated world: the DOM is the same, but variables defined by the page\'s own scripts are not visible.)'
      : '';
    if (res.threw) throw pageError('The script threw ' + res.text + note);
    // Said in full once per site in this tab; after that a word is enough.
    const meta = metaFor(tab.id);
    let site = '';
    try { site = new URL(tab.url).origin; } catch (e) { site = ''; }
    const said = note && meta.cspNoted === site;
    if (note) meta.cspNoted = site;
    return afterAction(client, tab, seq, [res.text + (said ? '\n(isolated world, as before)' : note)]);
  }

  // read_network_requests with bodies: what the page's own scripts sent and got back, kept by
  // page-hook.js in each frame. Shown only for frames on a site the person allowed, with
  // credential-like values already hidden in the page.
  async function networkBodies(client, tab, needle, limit) {
    const host = PERM.hostKey(tab.url);
    if (!host) throw new ToolError('This tab is not on a website.');
    const ask = (n, l) => (window.__cisHook && window.__cisHook.requestsFor ? window.__cisHook.requestsFor(n, l) : []);
    let results = [];
    try { results = await B.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: 'MAIN', args: [needle, limit], func: ask }); } catch (e) {
      try { results = await B.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', args: [needle, limit], func: ask }); } catch (e2) { results = []; }
    }
    // Which site each frame is on comes from Safari, never from the page.
    const frameUrl = new Map([[0, tab.url]]);
    try { for (const f of (await B.webNavigation.getAllFrames({ tabId: tab.id })) || []) if (f && typeof f.frameId === 'number') frameUrl.set(f.frameId, f.url); } catch (e) { /* the top frame only */ }
    const lists = (Array.isArray(results) ? results : []).filter((item) => item && typeof item === 'object' && Array.isArray(item.result) && item.result.length);
    const entries = [];
    let withheld = 0;
    for (const item of lists) {
      // A frame Safari does not name is treated as a site nobody allowed.
      const frameId = typeof item.frameId === 'number' ? item.frameId : (lists.length === 1 && results.length === 1 ? 0 : -1);
      const ok = perms.dataAllowed(PERM.hostKey(frameUrl.get(frameId) || ''), client.id, host);
      for (const e of item.result) {
        if (!e || typeof e !== 'object' || typeof e.url !== 'string') continue;
        if (!ok) { withheld++; continue; }
        // A request the page made to a never-listed site is listed without what it carried.
        const to = PERM.hostKey(e.url);
        entries.push(to && perms.isNever(to) ? Object.assign({}, e, { sent: null, got: null, never: true }) : e);
      }
    }
    entries.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
    const shown = entries.slice(-limit);
    const head = 'What the page\'s own scripts sent and got back (fetch and XMLHttpRequest made since Claude started using the tab; credential-like values and card numbers hidden):';
    const others = withheld ? `${withheld} from frames of sites the person has not allowed ${withheld === 1 ? 'is' : 'are'} not shown.` : '';
    if (!shown.length) {
      if (!perms.dataAllowed(host, client.id)) return done(`Bodies are shown only on sites the person allowed for Claude, and ${host} is not one of them. Read the request list without bodies, or ask the person to allow the site.`);
      return done(`${head}\n(none${needle ? ' matching' : ''} recorded yet.${others ? ' ' + others : ''} Not seen: requests from workers or sendBeacon, and any made before Claude's recorder started on this page.)`);
    }
    const body = (label, b) => {
      if (!b) return null;
      const more = b.cut ? ` \u2026 (cut at 4,000 characters${typeof b.total === 'number' ? ` of ${b.total.toLocaleString('en-US')}` : ''})` : '';
      return `  ${label}: ${b.text}${more}`;
    };
    const lines = [head];
    if (entries.length > shown.length) lines.push(`(the last ${shown.length} of ${entries.length})`);
    for (const e of shown) {
      lines.push(`${e.method} ${e.url} \u2192 ${e.error ? 'FAILED ' + e.error : e.status == null ? 'pending' : e.status}${e.type ? ' ' + e.type.split(';')[0] : ''}${e.ms != null ? ' ' + e.ms + 'ms' : ''}${e.kind === 'xhr' ? ' (XMLHttpRequest)' : ''}`);
      if (e.never) { lines.push('  (what it sent and got back is not shown: the site is on the never-list)'); continue; }
      for (const l of [body('sent', e.sent), body('got', e.got)]) if (l) lines.push(l);
    }
    if (others) lines.push(`(${others})`);
    return done(lines.join('\n'));
  }

  // ---------------------------------------------------------------- tools

  const TOOLS = {
    async tabs_context(client, args) {
      let tabs = await listTabs(client);
      if (!tabs.length && args.createIfEmpty) {
        await ensureWindow(client);
        tabs = await listTabs(client);
      }
      const note = tabs.length
        ? 'These are the only tabs you can see or act on. Tabs marked "shared" belong to the person and were shared with you.'
        : 'You have no tabs. Call tabs_context with createIfEmpty: true, or tabs_create.';
      return done(JSON.stringify({ tabs, note }, null, 1));
    },

    async tabs_create(client, args) {
      const url = args.url ? normalizeUrl(args.url) : START_URL;
      refuseNever(url);
      let tab = await ensureWindow(client, url);
      if (!tab) {
        tab = await B.tabs.create({ windowId: client.windowId, url, active: true });
        adopt(client, tab.id);
      }
      if (args.url) {
        await waitForLoad(tab.id, 30000, -1, tab.windowId);
        let fresh = (await followTab(tab.id, tab.windowId)) || tab;
        // Stopped on a never-listed page (a sign-in it did not pass through): home now, and say so.
        if (bounceIfNever(fresh.id, fresh.url)) {
          await waitForLoad(fresh.id, 10000, metaFor(fresh.id).nav.seq, tab.windowId);
          fresh = (await followTab(tab.id, tab.windowId)) || fresh;
        }
        const bounced = takeBounce(fresh.id);
        if (bounced) throw new ToolError(`Opened tab ${fresh.id}, but ${PERM.hostKey(url) || 'the page'} did not open. ${bounced} (Sign-in pages such as accounts.google.com are on it by default: a page that stops on one cannot be opened.)`);
        return done(`Opened tab ${fresh.id}: ${fresh.url}\nTitle: ${fresh.title || ''}`);
      }
      return done(`Opened tab ${tab.id} (blank). Use navigate to load a page.`);
    },

    async tabs_close(client, args) {
      const tab = await scopedTab(client, args.tabId);
      if (state.shared.has(tab.id) && !client.tabs.has(tab.id)) {
        state.shared.delete(tab.id);
        state.sharedHosts.delete(tab.id);
        hideMarker(tab.id);
        state.tabs.delete(tab.id);
        updateBadge();
        return done(`Tab ${tab.id} was shared by the person, so it was released rather than closed. You can no longer act on it.`);
      }
      await B.tabs.remove(tab.id);
      forgetTab(tab.id);
      return done(`Closed tab ${tab.id}. ` + await availableText(client));
    },

    async navigate(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const meta = metaFor(tab.id);
      const seq = meta.nav.seq;
      const target = String(args.url || '').trim();
      if (!target) throw new ToolError('navigate needs "url".');
      const earlier = takeBounce(tab.id); // from before this call: said as a note, not as this page's outcome
      const lower = target.toLowerCase();
      if (lower === 'back' || lower === 'forward') {
        const to = meta.at + (lower === 'back' ? -1 : 1);
        const wanted = to >= 0 && to < meta.trail.length ? meta.trail[to] : null;
        if (wanted) refuseNever(wanted);
        if (!wanted) {
          return done(`There is nothing to go ${lower} to in this tab.\nStill at ${tab.url}\nTitle: ${tab.title || ''}`);
        }
        // Try the page's own history first (it restores scroll position and form state)...
        meta.traversing = { to };
        try {
          await B.scripting.executeScript({ target: { tabId: tab.id }, args: [lower], func: (d) => { if (d === 'back') history.back(); else history.forward(); } });
        } catch (e) { /* page not scriptable: fall through to loading the address */ }
        await waitForLoad(tab.id, 20000, seq);
        const moved = await tabOrNull(tab.id);
        if (!moved) throw new ToolError('The tab closed during navigation.');
        if (!sameAddress(moved.url, wanted)) {
          // ...and when WebKit skipped or dropped the entry, load the address directly.
          meta.traversing = { to };
          const seq2 = meta.nav.seq;
          await B.tabs.update(tab.id, { url: wanted });
          await waitForLoad(tab.id, 45000, seq2);
        }
        meta.traversing = null;
        meta.at = to;
        const fresh = await tabOrNull(tab.id);
        if (!fresh) throw new ToolError('The tab closed during navigation.');
        const found = await drain(fresh.id);
        return done([`Went ${lower}. Now at ${fresh.url}`, `Title: ${fresh.title || ''}`].concat(dialogNotes(found)).join('\n'));
      }
      if (lower === 'reload') {
        await B.tabs.reload(tab.id);
      } else {
        const wanted = normalizeUrl(target);
        refuseNever(wanted);
        const updated = await B.tabs.update(tab.id, { url: wanted });
        note('navigate-requested', { tab: tab.id, returned: updated ? updated.id : null, status: updated ? updated.status : null });
        // Safari sometimes ignores a navigation (for example while the tab is still busy
        // with an earlier load). If nothing started, ask once more.
        const first = await waitForLoad(tab.id, 45000, seq, tab.windowId);
        const now = await followTab(tab.id, tab.windowId);
        if (now && first !== 'timeout' && metaFor(now.id).nav.seq === seq && now.url !== wanted && !sameAddress(now.url, wanted)) {
          note('navigate-retry', { tab: now.id });
          await sleep(250);
          await B.tabs.update(now.id, { url: wanted });
        }
      }
      const outcome = await waitForLoad(tab.id, 45000, seq, tab.windowId);
      let fresh = await followTab(tab.id, tab.windowId);
      if (!fresh) throw new ToolError('The tab closed during navigation.');
      // It loaded and stopped on a never-listed page (a sign-in it did not pass through): home now.
      if (bounceIfNever(fresh.id, fresh.url)) {
        await waitForLoad(fresh.id, 10000, metaFor(fresh.id).nav.seq, tab.windowId);
        fresh = (await followTab(tab.id, tab.windowId)) || fresh;
      }
      const lines = [`Now at ${fresh.url}`, `Title: ${fresh.title || ''}`];
      if (earlier) lines.push(`(Before this: ${earlier.charAt(0).toLowerCase() + earlier.slice(1)})`);
      if (fresh.id !== tab.id) {
        // Said in full once per session; the old id keeps working, so later it is one short line.
        if (!client.toldNewIds) lines.push(`Safari gave this tab a new id: use tabId ${fresh.id} from now on (${tab.id} still works as an alias, and so will later ones).`);
        else lines.push(`(tab id now ${fresh.id})`);
        client.toldNewIds = true;
      }
      if (outcome === 'timeout') lines.push('The page is still loading after 45 s; you can keep going or wait.');
      const bounced = takeBounce(fresh.id);
      // Landing back on the start page is not a page that opened: say so as an error.
      if (bounced) throw new ToolError(`${target === 'reload' ? 'The reload' : PERM.hostKey(normalizeUrl(target)) || 'The page'} did not open. ${bounced} (Sign-in pages such as accounts.google.com are on it by default: a page that stops on one cannot be opened.)`);
      const found = await drain(fresh.id);
      await recordFrame(fresh, 'Opened ' + fresh.url, null);
      return done(lines.concat(dialogNotes(found)).join('\n'));
    },

    computer,
    gif_creator: gifCreator,

    async read_page(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const maxChars = Math.max(500, Math.min(Number(args.max_chars) || 50000, 400000));
      let frameId = 0;
      if (args.ref_id && keyOfRef(args.ref_id)) frameId = (await entryForKey(tab.id, keyOfRef(args.ref_id))).frameId;
      const r = await page(tab.id, 'readPage', { filter: args.filter, depth: args.depth, maxChars, refId: args.ref_id, scope: args.scope === 'viewport' ? 'viewport' : 'page' }, 30000, frameId);
      let body = r.body == null ? r.text : r.body;
      const notes = (r.notes || []).slice();
      if (body.includes('{{cis-frame:')) {
        await mapFrames(tab.id);
        body = await expandFrames(tab.id, body, args, 0);
        if (body.length > maxChars) {
          body = body.slice(0, Math.max(0, body.lastIndexOf('\n', maxChars)));
          notes.unshift(`[output cut at ${maxChars} characters: narrow it with ref_id, filter "interactive", or raise max_chars]`);
        }
      }
      return done(r.body == null ? body : body + '\n\n' + notes.join('\n'));
    },

    async find(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const query = String(args.query || '').trim();
      if (!query) throw new ToolError('find needs "query".');
      const { matches, total, closest } = await searchPage(tab, query, true);
      if (!matches.length) {
        return done(`Nothing on the page matches "${query}". Try fewer or different words, scroll, or use read_page to see what is there.`);
      }
      const lines = matches.map((m) => {
        const at = fromPage(tab.id, m.x, m.y);
        return `${m.ref}: ${m.role}${m.name ? ' ' + JSON.stringify(m.name) : ''}${m.attrs.length ? ' ' + m.attrs.join(' ') : ''} at (${at[0]}, ${at[1]})${m.visible ? '' : ' offscreen'}${m.inFrame ? ' (in an embedded frame)' : ''}`;
      });
      const head = closest ? `Nothing on the page matches all of "${query}". Closest:`
        : total > matches.length ? `${total} matches for "${query}", best ${matches.length}:` : `${matches.length} match(es) for "${query}":`;
      return done(head + '\n' + lines.join('\n'));
    },

    async form_input(client, args) {
      const tab = await scopedTab(client, args.tabId);
      args = await resolveNamedTarget(tab, args, 'control');
      if (!args.ref) throw new ToolError('form_input needs "ref" (or "target": the field described in words).');
      if (args.value === undefined || args.value === null) throw new ToolError('form_input needs "value".');
      const seq = metaFor(tab.id).nav.seq;
      await watchFor(tab, 'type');
      try {
        if (settings.realClicks && !client.noRealClicks && keyOfRef(String(args.ref))) {
          // A field inside a frame from another site: Safari refuses focus from script there
          // until the frame has had a real click. Give it one first, so the text then goes in as
          // genuine input. Elsewhere script can focus the field itself and nothing is pressed.
          const begun = await act(tab, 'beginInput', { ref: String(args.ref) }, undefined, 'pointer');
          if (begun.pending) {
            const frameId = begun.frame ? (await entryForKey(tab.id, begun.frame)).frameId : 0;
            await axAct(tab, { marker: begun.pending.marker });
            await page(tab.id, 'finishInput', { marker: begun.pending.marker }, undefined, frameId);
          }
        }
        const r = await act(tab, 'formInput', { ref: String(args.ref), value: args.value });
        const lines = [`Set ${r.target}` + (r.now !== undefined ? ` to ${JSON.stringify(r.now)}.` : '.')];
        if (r.exact === true && /\u2026$/.test(r.now || '')) lines.push(`It shows all ${r.length} characters given, exactly (spacing aside).`);
        else if (r.exact === false && r.now) lines.push('What the editor shows is not exactly the text given (beyond spacing): read the field back to see the difference.');
        if (r.note) lines.push(r.note);
        return await afterAction(client, tab, seq, lines);
      } finally {
        stopWatch(tab); // a failed form_input leaves no watcher behind
      }
    },

    async get_page_text(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const r = await page(tab.id, 'pageText', { maxChars: args.max_chars, from: args.from, offset: args.offset, refId: args.ref_id }, 30000);
      // A page that is mostly a PDF: fetch the file in the page and let the bridge read its text.
      if (!args.ref_id) {
        const pdf = await pdfForPage(tab, r);
        if (pdf) return pdf;
      }
      const where = r.start > 0 ? `From character ${r.start} of ${r.total}\n` : '';
      const head = `Title: ${r.title}\nURL: ${r.url}\nSource: <${r.source}>\n${where}\n`;
      if (r.notFound) return done(head + `"${r.notFound}" is not in the page's readable text (${r.total} characters). Try a shorter phrase, or find to look for it.`);
      const cont = args.ref_id ? `ref_id ${args.ref_id} and offset ${r.end}` : `offset ${r.end}`;
      const cut = r.truncated ? `\n\n[cut at the character limit, at character ${r.end} of ${r.total}: continue with ${cont}, raise max_chars, or start elsewhere with from]` : '';
      return done(head + (r.text || '(no readable text)') + cut);
    },

    javascript_tool: javascriptTool,

    async read_console_messages(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const meta = metaFor(tab.id);
      try { await page(tab.id, 'info'); } catch (e) { /* show what we already have */ }
      await drain(tab.id);
      let pattern = null;
      if (args.pattern) { try { pattern = new RegExp(String(args.pattern), 'i'); } catch (e) { throw new ToolError('"pattern" is not a valid regular expression: ' + e.message); } }
      const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 1000);
      const chosen = meta.console.filter((m) => (!args.onlyErrors || m.level === 'error') && (!pattern || pattern.test(m.text)));
      const shown = chosen.slice(-limit);
      if (args.clear) meta.console = meta.console.filter((m) => !chosen.includes(m));
      if (!shown.length) return done(meta.console.length ? 'No console messages match.' : 'No console messages recorded for this tab yet. Recording starts when you first use the tab and restarts after each navigation; reload the page to capture its startup output.');
      const lines = shown.map((m) => `[${new Date(m.time).toISOString().slice(11, 23)}] ${m.level.toUpperCase()}${m.source ? ' (' + m.source + ')' : ''}: ${m.text}`);
      return done((chosen.length > shown.length ? `Showing the last ${shown.length} of ${chosen.length}:\n` : '') + lines.join('\n'));
    },

    async read_network_requests(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const meta = metaFor(tab.id);
      const needle = args.urlPattern ? String(args.urlPattern).toLowerCase() : '';
      const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 1000);
      const chosen = meta.network.filter((r) => !needle || r.url.toLowerCase().includes(needle));
      const shown = chosen.slice(-limit);
      if (args.clear) meta.network = meta.network.filter((r) => !chosen.includes(r));
      if (args.bodies) return networkBodies(client, tab, needle, Math.min(limit, 50));
      if (!shown.length) return done(meta.network.length ? 'No requests match.' : 'No network requests recorded for this tab yet. Recording covers requests made after the tab entered your scope; reload to capture the page load.');
      const lines = shown.map((r) => `${r.method} ${r.url} \u2192 ${r.error ? 'FAILED ' + r.error : r.status == null ? 'pending' : r.status}${r.type ? ' [' + r.type + ']' : ''}${r.ms != null ? ' ' + r.ms + 'ms' : ''}`);
      return done((chosen.length > shown.length ? `Showing the last ${shown.length} of ${chosen.length}:\n` : '') + lines.join('\n'));
    },

    async resize_window(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const width = Math.round(Number(args.width));
      const height = Math.round(Number(args.height));
      if (!(width >= 200 && width <= 7680 && height >= 200 && height <= 4320)) throw new ToolError('Give a width between 200 and 7680 and a height between 200 and 4320.');
      if (state.shared.has(tab.id) && !client.tabs.has(tab.id)) throw new ToolError('This tab is in the person\'s own window; resizing it is left to them.');
      await B.windows.update(tab.windowId, { width, height });
      await sleep(250);
      metaFor(tab.id).shot = null;
      let viewport = '';
      try { const info = await page(tab.id, 'info'); viewport = ` The page viewport is now ${info.width}x${info.height}.`; } catch (e) { /* page not scriptable */ }
      return done(`Resized the window to ${width}x${height}.${viewport} Take a new screenshot before clicking by coordinate.`);
    },

    async emulate_media(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const cs = args.colorScheme;
      const md = args.media;
      if (cs === undefined && md === undefined) throw new ToolError('emulate_media needs colorScheme ("dark", "light" or "system") or media ("print" or "screen"), or both.');
      if (cs !== undefined && !['dark', 'light', 'system'].includes(cs)) throw new ToolError('colorScheme is "dark", "light" or "system".');
      if (md !== undefined && !['print', 'screen'].includes(md)) throw new ToolError('media is "print" or "screen".');
      const meta = metaFor(tab.id);
      const next = Object.assign({ colorScheme: null, media: null }, meta.media);
      if (cs !== undefined) next.colorScheme = cs === 'system' ? null : cs;
      if (md !== undefined) next.media = md === 'print' ? 'print' : null;
      await page(tab.id, 'info'); // reachable and prepared, with a clear error if not
      try { await applyMedia(tab.id, next); } catch (e) {
        if (e instanceof ToolError) throw e;
        throw await accessProblem(tab.id, e);
      }
      meta.media = next.colorScheme || next.media ? next : null;
      if (!meta.media) return done('Back to normal: the page follows the Mac\'s own light or dark setting and shows its screen styles.');
      const how = [next.colorScheme ? `in ${next.colorScheme} mode` : 'in the Mac\'s own light or dark mode', next.media ? 'with its print styles' : 'with its screen styles'];
      return done(`The page now shows ${how.join(', ')}. This stays on in this tab across page loads; colorScheme "system" and media "screen" put it back. Take a new screenshot to see it.`);
    },

    async file_upload(client, args) {
      const tab = await scopedTab(client, args.tabId);
      if (args.staged) return stagedUpload(client, tab, args);
      const files = Array.isArray(args.files) ? args.files : [];
      if (!files.length) throw new ToolError('file_upload needs files.');
      return sendFiles(client, tab, await resolveNamedTarget(tab, args, 'control'), files);
    },

    save_download: saveDownload,

    async upload_image(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const shot = state.screenshots.get(String(args.imageId || ''));
      if (!shot) throw new ToolError(`No screenshot with id "${args.imageId}". Recent ids: ${Array.from(state.screenshots.keys()).join(', ') || 'none'}.`);
      const ext = shot.mimeType === 'image/png' ? 'png' : 'jpg';
      return sendFiles(client, tab, args, [{ data: shot.data, name: args.filename || `screenshot.${ext}`, mimeType: shot.mimeType }]);
    },

    async browser_dialogs(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const meta = metaFor(tab.id);
      const action = String(args.action || 'list');
      await drain(tab.id).catch(() => {});
      if (action === 'list') {
        if (!meta.dialogs.length) return done('This tab has shown no JavaScript dialogs since you started using it.');
        return done(meta.dialogs.slice(-20).map((d) => `${new Date(d.time).toISOString().slice(11, 19)} ${d.type}: ${JSON.stringify(d.message)} \u2192 ${d.answer}`).join('\n'));
      }
      if (action === 'accept_next' || action === 'dismiss_next') {
        const policy = action === 'accept_next' ? { accept: true, text: args.promptText == null ? null : String(args.promptText) } : null;
        meta.dialogPolicy = policy;
        await page(tab.id, 'info');
        try { await armDialog(tab.id, policy); } catch (e) { throw await accessProblem(tab.id, e); }
        return done(policy
          ? 'The next confirm or prompt dialog on this tab will be answered OK' + (policy.text != null ? ` with ${JSON.stringify(policy.text)}` : '') + '. Now repeat the action that triggers it.'
          : 'Dialogs on this tab will be answered Cancel again.');
      }
      throw new ToolError('browser_dialogs action must be "list", "accept_next" or "dismiss_next".');
    },

    // Waits until some text is on the page, or has left it. The waiting loop runs here, in
    // the background page, and looks into every frame of the tab.
    async wait_for(client, args) {
      const tab = await scopedTab(client, args.tabId);
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      const gone = typeof args.textGone === 'string' ? args.textGone.trim() : '';
      if (!text && !gone) throw new ToolError('wait_for needs "text" (wait until it is on the page) or "textGone" (wait until it has left the page).');
      const seconds = Math.min(Math.max(Number(args.timeout) || 10, 0.5), 30);
      const began = Date.now();
      // A toast can come and go between the action and this call: what the page announced since
      // the last action counts too (at most a minute back).
      const lastAction = metaFor(tab.id).lastActed || 0;
      const since = Math.max(lastAction && began - lastAction < 60000 ? lastAction : began, began - 60000);
      let announced = null;
      const present = async (tabId, needle, ask) => {
        let frames = [{ frameId: 0 }];
        try { const all = await B.webNavigation.getAllFrames({ tabId }); if (Array.isArray(all) && all.length) frames = all; } catch (e) { /* top frame only */ }
        for (const frame of frames) {
          try {
            const r = await page(tabId, 'hasText', { text: needle, since: ask ? since : 0 }, 3000, frame.frameId);
            if (r.found) return true;
            if (ask && r.announced && !announced) announced = r;
          } catch (e) { /* a frame that cannot be asked has no text for us */ }
        }
        return false;
      };
      for (;;) {
        const current = (await followTab(tab.id, tab.windowId)) || tab;
        const here = !text || await present(current.id, text, true);
        const left = !gone || !(await present(current.id, gone, false));
        const took = ((Date.now() - began) / 1000).toFixed(1);
        if (!here && announced && left) {
          const ago = ((Date.now() - announced.at) / 1000).toFixed(1);
          return done(`${JSON.stringify(text)} was announced by the page ${ago} s ago ("${announced.announced}") and is no longer showing.\nNow at ${current.url}`);
        }
        if (here && left) {
          const parts = [];
          if (text) parts.push(`${JSON.stringify(text)} appeared`);
          if (gone) parts.push(`${JSON.stringify(gone)} is gone`);
          return done(`${parts.join(' and ')} after ${took} s.\nNow at ${current.url}`);
        }
        if (Date.now() - began >= seconds * 1000) {
          const parts = [];
          if (!here) parts.push(`${JSON.stringify(text)} did not appear within ${seconds} s`);
          if (!left) parts.push(`${JSON.stringify(gone)} was still there after ${seconds} s`);
          let heardLines = '';
          try {
            const h = (await page(current.id, 'announcements', { since }, 3000, 0)).heard || [];
            if (h.length) heardLines = '\nThe page announced meanwhile: ' + h.slice(-5).map((a) => JSON.stringify(a.text)).join(', ') + '.';
          } catch (e) { /* nothing to add */ }
          throw pageError(`${parts.join(', and ')}. The page is at ${current.url}. Read it to see what it shows instead.${heardLines}`);
        }
        await shortWait(200);
      }
    },

    async safari_status(client, args) {
      if (args && args.trace) return done(trace.slice(-120).map((e) => JSON.stringify(e)).join('\n') || '(no events yet)');
      if (state.paused) tellBridge({ type: 'stop-ask' }); // the quick start asks the person in a window of its own
      const tabs = await listTabs(client);
      let access = 'unknown';
      try {
        const all = await B.permissions.getAll();
        const origins = (all && all.origins) || [];
        access = origins.some((o) => o === '<all_urls>' || o === '*://*/*') ? 'every website' : origins.length ? origins.slice(0, 12).join(', ') + (origins.length > 12 ? ', \u2026' : '') : 'no websites yet';
      } catch (e) { /* not reported */ }
      return done([
        !B.notHere && `Extension ${MANIFEST.version} in ${navigator.userAgent.replace(/^.*?\((.*?)\).*?(Version\/[\d.]+)?.*$/, (m, os, v) => (v ? v.replace('Version/', 'Safari ') + ', ' : '') + os)}.`,
        !B.notHere && `Website access granted in Safari: ${access}.`,
        state.paused ? `Claude is STOPPED: the person pressed Stop. They can resume from ${B.notHere ? 'a small window that has just been shown on their Mac' : 'the toolbar button'}.` : 'Not stopped.',
        perms.summary().allowAll
          ? 'Site permissions: the person switched on "Allow everything", so you may act on any site except those on their never-list.'
          : 'Site permissions: you may read any site, but click, type, upload or run script only on sites the person allowed. The first such action on a new site asks them' + (B.notHere ? '.' : ' in Safari.'),
        `Your tabs: ${tabs.length ? tabs.map((t) => `${t.tabId}${t.shared ? ' (shared)' : ''}`).join(', ') : 'none'}. Sessions attached: ${Array.from(state.clients.values()).filter((c) => c.attached).length}.`,
      ].filter(Boolean).join('\n'));
    },
  };

  // Where files for a tab go: the target's params and the frame it is in.
  async function uploadTarget(tab, args) {
    let params = {};
    if (args.ref) params.ref = String(args.ref);
    else if (args.coordinate) params.point = toPage(tab.id, args.coordinate);
    else throw new ToolError('Give "ref", "target" (the file input in words) or "coordinate" for where the files go.');

    // Work out which frame the target is in, so the file data is sent to that frame.
    let frameId = 0;
    if (params.ref && keyOfRef(params.ref)) {
      frameId = (await entryForKey(tab.id, keyOfRef(params.ref))).frameId;
    } else if (params.point) {
      for (let hop = 0; hop < 5; hop++) {
        try { await page(tab.id, 'locate', params, 8000, frameId); break; } catch (e) {
          if (!(e instanceof CrossFrame)) throw e;
          frameId = (await entryForToken(tab.id, e.info.token)).frameId;
          params = { point: [e.info.x, e.info.y] };
        }
      }
    }
    return { params, frameId };
  }

  // Sends one file's base64 data (or a piece of it) into the page, in pieces small enough
  // for one script call each.
  async function pushFileData(tab, frameId, id, file) {
    const CHUNK = 1 << 19; // base64 characters; a multiple of 4 so each piece decodes on its own
    const data = String(file.data || '');
    for (let offset = 0; offset < data.length || offset === 0; offset += CHUNK) {
      await page(tab.id, 'uploadChunk', { id, name: file.name, type: file.mimeType, data: data.slice(offset, offset + CHUNK) }, 30000, frameId);
      if (!data.length) break;
    }
  }

  async function commitFiles(client, tab, target, ids) {
    const seq = metaFor(tab.id).nav.seq;
    await recheck(tab);
    const r = await page(tab.id, 'uploadCommit', Object.assign({ ids }, target.params), 30000, target.frameId);
    const how = r.how === 'drop' ? `Dropped onto ${r.target}` : `Attached to ${r.target}`;
    return afterAction(client, tab, seq, [`${how}: ${r.files.join(', ')}.`]);
  }

  async function sendFiles(client, tab, args, files) {
    const target = await uploadTarget(tab, args);
    const ids = [];
    let n = 0;
    for (const file of files) {
      const id = 'u' + Date.now().toString(36) + '_' + (n++);
      ids.push(id);
      await pushFileData(tab, target.frameId, id, file);
    }
    return commitFiles(client, tab, target, ids);
  }

  // Big files come from the server in several calls: "begin" finds the target, each "part"
  // adds a piece of one file, and "commit" hands the files to the page.
  const stagedUploads = new Map();

  async function stagedUpload(client, tab, args) {
    const step = args.staged;
    if (step.step === 'begin') {
      const target = await uploadTarget(tab, await resolveNamedTarget(tab, args, 'control'));
      const token = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      for (const [key, old] of stagedUploads) if (Date.now() - old.began > 15 * 60000) stagedUploads.delete(key);
      stagedUploads.set(token, { tabId: tab.id, target, began: Date.now() });
      return { content: [{ type: 'text', text: 'Ready.' }], upload: { token } };
    }
    const entry = stagedUploads.get(String(step.token || ''));
    if (!entry || entry.tabId !== tab.id) throw new ToolError('The upload was interrupted; try file_upload again.');
    if (step.step === 'part') {
      await pushFileData(tab, entry.target.frameId, String(step.id), { data: step.data, name: step.name, mimeType: step.mimeType });
      return { content: [{ type: 'text', text: 'Sent.' }] };
    }
    if (step.step === 'commit') {
      stagedUploads.delete(step.token);
      return commitFiles(client, tab, entry.target, (step.ids || []).map(String));
    }
    throw new ToolError('Unknown upload step.');
  }


  // ---------------------------------------------------------------- real clicks
  //
  // The page-side script has marked an element; this asks the bridge to have the helper
  // press it through macOS Accessibility. Any failure simply means "simulate it instead".
  // Pressing is all the helper does: asking it to focus a field made Safari come to the front.

  const axWaiting = new Map();
  let axSeq = 1;

  async function axAct(tab, body) {
    if (!settings.realClicks) return { ok: false, reason: 'switched-off' };
    if (!bridge.ws || !bridge.authed) return { ok: false, reason: 'no-bridge' };
    let bounds = null;
    try { const win = await B.windows.get(tab.windowId); bounds = [win.left, win.top, win.width, win.height].map(Number); } catch (e) { bounds = null; }
    // Accessibility only sees the tab that is showing in its window.
    try { await makeActive(tab); } catch (e) { /* carry on: the helper will say if it cannot find the element */ }
    return new Promise((resolve) => {
      const id = axSeq++;
      const timer = setTimeout(() => { axWaiting.delete(id); resolve({ ok: false, reason: 'helper-timeout' }); }, 9000);
      axWaiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      try { bridge.ws.send(JSON.stringify({ type: 'ax', id, bounds, marker: body.marker, action: 'press' })); } catch (e) { clearTimeout(timer); axWaiting.delete(id); resolve({ ok: false, reason: 'no-bridge' }); }
    });
  }

  // Why a click that could have been real was simulated. Said once per reason in a row, not on
  // every click, and kept per chat: one chat hearing it must not leave another with no reason.
  function axWhy(client, reason, hidden) {
    const key = reason + '|' + (hidden || '');
    if (!reason || reason === 'switched-off' || key === client.axExplained) return '';
    client.axExplained = key;
    if (reason === 'element-not-found') {
      return `: Safari did not show that element to the helper${hidden ? ' (' + hidden + ')' : ''}. A simulated click works on most pages; the change report says what it did`;
    }
    const text = {
      'not-allowed': 'the helper is not allowed to use Accessibility yet (run: claufari doctor)',
      'helper-not-installed': 'the helper is not installed (run scripts/install.sh)',
      'helper-unavailable': 'the helper did not start (run: claufari doctor)',
      'safari-not-running': 'the helper could not find Safari',
      'element-not-found': 'Safari did not show that element to the helper',
      'press-refused': 'Safari refused the press',
      'helper-timeout': 'the real-click helper was slow to answer, so the page got a simulated click instead; the change report says what it did',
    }[reason] || `the real-click helper could not press it (${reason})`;
    return `: ${text}`;
  }

  // ---------------------------------------------------------------- site permissions
  //
  // Claude may read any site. Acting (click, type, key, drag, form_input, uploads,
  // javascript_tool) needs the person's yes for that site, given by a real click in a window
  // that belongs to the extension. Sites on the never-list are not opened at all.

  const PERM = globalThis.CISPermissions;
  const perms = PERM.create({ storage: B.storage.local, secret: CFG.token, subtle: crypto.subtle });
  const permsReady = perms.load().catch(() => false);
  // Where Safari offers it, keep page content scripts out of extension storage altogether.
  try { if (B.storage.local.setAccessLevel) Promise.resolve(B.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {}); } catch (e) { /* not offered */ }

  const APPROVE_URL = B.runtime.getURL('approve.html');
  const POPUP_URL = B.runtime.getURL('popup.html');
  const ACT_METHODS = new Set(['click', 'type', 'key', 'drag', 'formInput', 'beginInput']);
  const NO_TAB_TOOLS = new Set(['tabs_context', 'tabs_create', 'tabs_close', 'safari_status']);
  const approvals = new Map(); // site -> { id, host, windowId, waiters:Set<function> }
  const bounces = new Map(); // tab id -> note for the next tool result

  const keptText = (host) => `The person chose to keep ${host} read-only, so nothing was done. You can still read the page. Do not retry; tell them if this blocks the task.`;
  const waitingText = (host) => `${host} is read-only for you until the person at the Mac allows it. A window ${B.notHere ? 'on their Mac' : 'in Safari'} is asking them now and they have not answered yet, so nothing was done. ` +
    'Tell them, and try again when they say they have answered. ' + (B.notHere ? '' : '(They can also answer from the Claufari toolbar button.)');
  const neverText = (host) => `${host} is on the person's never-list for Claude, so it was not opened and nothing was done there. Do not look for another way in; tell them if the task needs it.`;

  function applySettings(incoming) {
    if (!incoming || typeof incoming !== 'object') return;
    const up = incoming.updated;
    if (up && typeof up.to === 'string' && /^[\w.-]{1,20}$/.test(up.to) && !notesShown.has(up.to + (up.safariOk === false ? '!' : ''))) updateNote = { to: up.to, safariOk: up.safariOk !== false };
    settings.keepAlive = incoming.keepAlive !== false;
    settings.keepWindows = !!incoming.keepWindows;
    settings.realClicks = incoming.realClicks === true;
    const wait = Number(incoming.approvalWaitMs);
    settings.approvalWaitMs = Number.isFinite(wait) && wait >= 500 && wait <= 120000 ? wait : 30000;
    const beat = Number(incoming.heartbeatMs);
    settings.heartbeatMs = Number.isFinite(beat) && beat >= 100 && beat <= 120000 ? beat : 20000;
    settings.testStuckTabs = incoming.testStuckTabs === true;
    // A new heartbeat applies at once on a live connection (the welcome starts the first one).
    if (bridge.pinger && bridge.ws && bridge.every !== settings.heartbeatMs) startPinger(bridge.ws);
    perms.setFileGrants(incoming.allowedSites);
    perms.setFileNever(incoming.neverSites);
  }

  function refuseNever(url) {
    const host = PERM.hostKey(url);
    if (host && perms.isNever(host)) throw new ToolError(neverText(host));
  }

  function takeBounce(tabId) {
    const id = currentId(tabId);
    const text = bounces.get(id) || bounces.get(tabId) || '';
    bounces.delete(id);
    bounces.delete(tabId);
    return text;
  }

  // A tab in Claude's scope has landed on a never-listed site (a redirect, a link, history).
  // Claude's own tab goes back to the start page. A tab the person shared is theirs: it stays
  // where it is and stops being shared.
  // `pass`: the page may only be passing through. Signed in to Google, a Google Form goes by
  // accounts.google.com for a moment and comes straight back (7 Dec 2026); sending the tab home
  // at once made such pages impossible to open. So the tab gets a few seconds to move on by
  // itself, with nothing of Claude's in it: no recorder is put in, and every tool refuses a
  // never-listed page (and sends it home at once). If it is still there after that, it goes home.
  const PASS_MS = 4000;
  function bounceIfNever(tabId, url, pass) {
    const host = PERM.hostKey(url);
    if (!host || !perms.isNever(host)) return false;
    if (pass && !(state.shared.has(tabId) && !ownerOf(tabId))) {
      note('never-pass', { tab: tabId });
      const meta = metaFor(tabId);
      const mark = meta.neverPass = {};
      (async () => {
        const until = Date.now() + PASS_MS;
        while (Date.now() < until) {
          await shortWait(250);
          if (meta.neverPass !== mark) return; // already sent home
          const t = await tabOrNull(tabId);
          if (!t) return;
          const now = PERM.hostKey(t.url);
          if (!now || !perms.isNever(now)) { meta.neverPass = null; return; } // it moved on by itself
        }
        if (meta.neverPass !== mark) return;
        const t = await tabOrNull(tabId);
        if (t) bounceIfNever(t.id, t.url);
      })().catch(() => {});
      return true;
    }
    metaFor(tabId).neverPass = null;
    note('never-list', { tab: tabId, shared: state.shared.has(tabId) && !ownerOf(tabId) });
    if (state.shared.has(tabId) && !ownerOf(tabId)) {
      state.shared.delete(tabId);
      state.sharedHosts.delete(tabId);
      hideMarker(tabId);
      state.tabs.delete(tabId);
      updateBadge();
      return true;
    }
    bounces.set(tabId, `The page went to ${host}, which is on the person's never-list for Claude, so the tab was sent back to Claude's start page.`);
    if (bounces.size > 50) bounces.delete(bounces.keys().next().value);
    B.tabs.update(tabId, { url: START_URL }).catch(() => {});
    return true;
  }

  const sharedHere = (tab, host) => state.shared.has(tab.id) && state.sharedHosts.get(tab.id) === host;

  async function openApproval(host) {
    let entry = approvals.get(host);
    if (entry) return entry;
    entry = { id: hex(crypto.getRandomValues(new Uint8Array(8))), host, windowId: null, native: false, waiters: new Set() };
    approvals.set(host, entry);
    // First choice: the app's own floating panel, which the person sees on the display they
    // are using even when another app is in front. The bridge says whether it could show it.
    if (await askNative(entry)) { entry.native = true; note('approval-opened', { native: true }); return entry; }
    const data = { url: `${APPROVE_URL}?id=${entry.id}`, type: 'popup', width: 460, height: 250, focused: true };
    // In Safari, put the question over the window the person used last, not next to Claude's.
    try {
      const last = await B.windows.getLastFocused();
      if (last && last.width && !Array.from(state.clients.values()).some((c) => c.windowId === last.id)) {
        data.left = Math.round(last.left + (last.width - 460) / 2);
        data.top = Math.round(last.top + 110);
      }
    } catch (e) { /* Safari places it */ }
    let win = null;
    try { win = await B.windows.create(data); } catch (e) {
      try { delete data.type; win = await B.windows.create(data); } catch (e2) { win = null; }
    }
    entry.windowId = win ? win.id : null;
    note('approval-opened', { window: entry.windowId });
    return entry;
  }

  const nativeWaiting = new Map(); // ask id -> resolver for "was the panel shown?"

  function askNative(entry) {
    if (!bridge.ws || !bridge.authed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { nativeWaiting.delete(entry.id); resolve(false); }, 1500);
      nativeWaiting.set(entry.id, (ok) => { clearTimeout(timer); nativeWaiting.delete(entry.id); resolve(!!ok); });
      try { bridge.ws.send(JSON.stringify({ type: 'approval-ask', id: entry.id, host: entry.host })); } catch (e) { clearTimeout(timer); nativeWaiting.delete(entry.id); resolve(false); }
    });
  }

  // The bridge reports what the person chose in the panel (or that it was closed).
  function nativeAnswer(msg) {
    const entry = Array.from(approvals.values()).find((e) => e.id === msg.id);
    if (!entry) return;
    entry.native = false; // the panel is gone: nothing to cancel
    if (['once', 'always', 'keep'].includes(msg.choice)) decide(entry.host, msg.choice).catch(() => {});
    else settleApproval(entry.host, 'none');
  }

  function settleApproval(host, choice) {
    const entry = approvals.get(host);
    if (!entry) return;
    approvals.delete(host);
    if (entry.native) { try { bridge.ws.send(JSON.stringify({ type: 'approval-cancel', id: entry.id })); } catch (e) { /* the bridge is away */ } }
    for (const waiter of Array.from(entry.waiters)) waiter(choice);
    if (entry.windowId != null) B.windows.remove(entry.windowId).catch(() => {});
  }

  function approvalWindowClosed(windowId) {
    for (const entry of approvals.values()) {
      if (entry.windowId !== windowId) continue;
      entry.windowId = null;
      settleApproval(entry.host, 'none'); // closed without a choice: that is not a no
      return;
    }
  }

  // The person's answer, from the approval window or from the toolbar popup.
  async function decide(host, choice) {
    if (!host) return;
    // The answer is for the sessions still waiting on this site, not for one already allowed.
    const clients = perms.askers(host).filter((id) => perms.mode(host, id) !== 'full');
    if (choice === 'always') await perms.grant(host, 'always', clients);
    else if (choice === 'once') await perms.grant(host, 'once', clients);
    else if (choice === 'keep') perms.keep(host, clients);
    else return;
    note('approval-answer', { choice });
    settleApproval(host, choice);
  }

  async function gate(client, tab, tool, args) {
    if (PERM.kindOf(tool, args) !== 'act') return;
    const host = PERM.hostKey(tab.url);
    if (!host) return;
    const meta = metaFor(tab.id);
    if (sharedHere(tab, host)) { meta.actHost = host; return; }
    let mode = perms.mode(host, client.id);
    if (mode === 'read') {
      perms.noteAsked(host, client.id);
      const entry = await openApproval(host);
      await new Promise((resolve) => {
        const waiter = () => { clearTimeout(timer); entry.waiters.delete(waiter); resolve(); };
        const timer = setTimeout(waiter, settings.approvalWaitMs);
        entry.waiters.add(waiter);
      });
      mode = perms.mode(host, client.id);
      if (mode === 'read') throw new ToolError(waitingText(host));
    }
    if (mode === 'kept') throw new ToolError(keptText(host));
    meta.actHost = host;
  }

  // Runs right before an action is handed to the page: the tab must still be on the site the
  // check was made for. A page that moves somewhere else in between is caught here.
  async function recheck(tab) {
    const id = currentId(tab.id);
    const now = await tabOrNull(id);
    const host = now ? PERM.hostKey(now.url) : '';
    if (!host) return;
    if (perms.isNever(host)) throw new ToolError(neverText(host));
    if (metaFor(id).actHost !== host) {
      throw new ToolError(`The tab is now on ${host}, not the site the action was allowed for, so nothing was done. Read the page again before acting.`);
    }
  }

  async function precheck(client, tool, args) {
    await permsReady;
    if (NO_TAB_TOOLS.has(tool)) return;
    if (tool === 'computer' && args.action === 'wait') return;
    let tab;
    try { tab = await scopedTab(client, args.tabId); } catch (e) { return; } // the tool explains its own tab errors
    metaFor(tab.id).actionStart = Date.now();
    if (tool !== 'navigate') {
      const host = PERM.hostKey(tab.url);
      if (host && perms.isNever(host)) { bounceIfNever(tab.id, tab.url); throw new ToolError(neverText(host)); }
    }
    await gate(client, tab, tool, args);
  }

  // The person's "close everything Claude has open": every window Claude opened is closed
  // now, shared tabs are handed back, and open questions are withdrawn. Sessions stay
  // connected and simply get a new window the next time they need one.
  async function closeEverything(opts) {
    note('close-everything', { sessions: state.clients.size, fromBridge: !!(opts && opts.fromBridge) });
    // Pressed here, it applies to Claude's windows in the person's other Safari profiles too.
    if (!(opts && opts.fromBridge)) tellBridge({ type: 'close-all' });
    for (const entry of Array.from(approvals.values())) settleApproval(entry.host, 'none');
    for (const tabId of Array.from(state.shared)) { state.shared.delete(tabId); state.sharedHosts.delete(tabId); hideMarker(tabId); if (!ownerOf(tabId)) state.tabs.delete(tabId); releaseHook(tabId); }
    for (const client of state.clients.values()) {
      const windowId = client.windowId;
      const mine = new Set(Array.from(client.tabs).map((id) => currentId(id)));
      for (const tabId of client.tabs) state.tabs.delete(tabId);
      client.tabs.clear();
      client.windowId = null;
      if (windowId == null) continue;
      try {
        const now = await B.tabs.query({ windowId });
        // A window the person put a tab of their own into keeps that tab.
        if (now.every((t) => mine.has(t.id))) await B.windows.remove(windowId);
        else await B.tabs.remove(now.filter((t) => mine.has(t.id)).map((t) => t.id));
      } catch (e) { /* already closed */ }
    }
    updateBadge();
  }

  // Messages from the extension's own pages. A web page's content script can also send
  // messages, so the sender's address decides what is accepted: only approve.html may answer
  // an approval, and only popup.html may change anything else.
  B.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || typeof msg.type !== 'string') return undefined;
    const from = String((sender && sender.url) || '');
    // A tab Claude can act in never speaks for the person, whatever page of ours it shows.
    // Claude's tools cannot reach the extension's pages (see page()); this holds even if a
    // later change opened a way.
    const claudeTab = !!(sender && sender.tab && inScope(sender.tab.id) && String(sender.tab.url || from).startsWith(B.runtime.getURL('')));
    if (msg.type === 'cis-approval-info' && from.startsWith(APPROVE_URL) && !claudeTab) {
      const entry = Array.from(approvals.values()).find((e) => e.id === msg.id);
      return Promise.resolve(entry ? { host: entry.host } : { host: '' });
    }
    if (msg.type === 'cis-approval-answer' && from.startsWith(APPROVE_URL) && !claudeTab) {
      const entry = Array.from(approvals.values()).find((e) => e.id === msg.id);
      if (!entry || !['once', 'always', 'keep'].includes(msg.choice)) return Promise.resolve({ ok: false });
      return decide(entry.host, msg.choice).then(() => ({ ok: true }));
    }
    if (msg.type === 'cis-perm' && (from.startsWith(POPUP_URL) || (msg.op === 'state' && from.startsWith(START_URL)))) {
      return (async () => {
        await permsReady;
        const host = PERM.hostKey('https://' + String(msg.host || '').replace(/^[a-z]+:\/\//i, ''));
        if (from.startsWith(POPUP_URL) && !claudeTab) {
          if (msg.op === 'decide') await decide(host, msg.choice);
          else if (msg.op === 'revoke' && host) await perms.revoke(host);
          else if (msg.op === 'allowAll') await perms.setAllowAll(!!msg.on);
          else if (msg.op === 'closeAll') await closeEverything();
          else if (msg.op === 'pointer' && typeof msg.name === 'string' && /^[a-z]{2,20}$/.test(msg.name)) { settings.pointer = msg.name; await B.storage.local.set({ cisPointer: msg.name }); }
          else if (msg.op === 'addNever' && host) await perms.addNever(host);
          else if (msg.op === 'removeNever' && host) await perms.removeNever(host);
        }
        let openTabs = state.shared.size;
        for (const client of state.clients.values()) openTabs += client.tabs.size;
        return Object.assign(perms.summary(), { openTabs, pointer: settings.pointer, profiles: state.profiles });
      })();
    }
    return undefined;
  });


  // ---------------------------------------------------------------- surviving a reload
  //
  // Safari can reload the extension (an update, a crash of the background page). Everything
  // above lives in memory, so without help the new background page would not know which
  // windows Claude had opened: live sessions would lose their tabs and the windows would
  // stay open for ever. A small signed record of "which session has which tabs" is kept in
  // extension storage; on start it is read back, sessions that are still alive carry on, and
  // sessions that never return are released, which closes their windows.

  const OPEN_KEY = 'cisOpen';
  const RESTORE_GRACE_MS = 45000;
  let openReady = false;
  let restored = null; // settles once the windows from before a reload have been looked for
  let openTimer = null;

  function touchOpen() {
    if (!openReady) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(() => { saveOpen().catch((e) => note('open-save-failed', { message: String((e && e.message) || e).slice(0, 120) })); }, 400);
  }

  // The record is kept in two places: extension storage (survives the bridge going away) and
  // the bridge's memory (survives when storage does not). Either is enough to pick up again.
  //
  // A reload gives every window and tab a new id, so ids alone cannot say which window was
  // Claude's. Each session's window is therefore described by what stays the same: where it
  // is on screen, its size, and the addresses of its tabs in order.
  async function saveOpen() {
    const clients = [];
    for (const client of state.clients.values()) {
      if (client.windowId == null || !client.tabs.size) continue;
      let win = null;
      try { win = await B.windows.get(client.windowId, { populate: true }); } catch (e) { win = null; }
      if (!win || !Array.isArray(win.tabs) || !win.tabs.length) continue;
      const tabs = win.tabs.slice().sort((x, y) => x.index - y.index);
      clients.push({
        id: client.id,
        name: client.name,
        shape: [win.left, win.top, win.width, win.height],
        urls: tabs.map((t) => t.url || ''),
        ids: tabs.map((t) => t.id),
        // Earlier ids of the same tabs. Safari replaces a tab's id when it leaves the start page
        // for a website, and a session may still be using the first id it was given.
        aliases: tabs.map((t) => Array.from(replacedBy.keys()).filter((old) => currentId(old) === t.id)),
        mine: tabs.map((t, i) => (client.tabs.has(t.id) ? i : -1)).filter((i) => i >= 0),
      });
    }
    const doc = JSON.stringify({ v: 2, clients });
    try { if (bridge.ws && bridge.authed) bridge.ws.send(JSON.stringify({ type: 'open-record', doc })); } catch (e) { /* the bridge is away */ }
    await B.storage.local.set({ [OPEN_KEY]: { doc, mac: await hmac(CFG.token, 'open|' + doc) } });
  }

  // Finds each recorded window again and gives its tabs back to its session. A window is
  // taken only when exactly one window matches the record in place, size and tab addresses;
  // if none or several do, nothing is touched. Old tab ids keep working as aliases.
  async function applyOpenRecord(doc, source) {
    let restored = 0;
    const seen = { source, recorded: 0, matched: 0, ambiguous: 0 };
    try {
      const data = JSON.parse(doc);
      const records = data && data.v === 2 && Array.isArray(data.clients) ? data.clients : [];
      const wins = records.length || B.notHere ? await B.windows.getAll({ populate: true }) : [];
      const urlsOf = (w) => (w.tabs || []).slice().sort((x, y) => x.index - y.index);
      const claimed = new Set();
      const taken = (w) => claimed.has(w.id) || Array.from(state.clients.values()).some((c) => c.windowId === w.id);
      // One the quick start opened that is in no session's record would stay for ever.
      const left = () => { if (!settings.keepWindows) for (const w of wins) if (w.kept && !taken(w)) B.windows.remove(w.id).catch(() => { /* closed already */ }); };
      if (wins.some((w) => w.kept)) setTimeout(left, RESTORE_GRACE_MS);
      for (const rec of records) {
        seen.recorded++;
        if (!Array.isArray(rec.urls) || !rec.urls.length || !Array.isArray(rec.mine) || !Array.isArray(rec.shape)) continue;
        const fits = wins.filter((w) => {
          if (taken(w)) return false;
          const tabs = urlsOf(w);
          // The quick start (server/quick) opened its windows itself and knows them by number
          // again (`kept`), so there the number decides. Safari's own mean nothing after a reload.
          if (w.kept) return Array.isArray(rec.ids) && tabs.some((t) => rec.ids.includes(t.id));
          if (tabs.length !== rec.urls.length || tabs.some((t, i) => (t.url || '') !== rec.urls[i])) return false;
          return [w.left, w.top, w.width, w.height].every((v, i) => Math.abs(Number(v) - Number(rec.shape[i])) <= 2);
        });
        if (fits.length !== 1) { if (fits.length > 1) seen.ambiguous++; continue; }
        const win = fits[0];
        const tabs = urlsOf(win);
        claimed.add(win.id);
        seen.matched++;
        const known = state.clients.has(String(rec.id)); // it may have announced itself already
        const client = clientFor(String(rec.id), rec.name);
        if (!known) client.attached = false;
        if (client.windowId == null) client.windowId = win.id;
        for (const i of win.kept ? tabs.keys() : rec.mine) {
          const tab = tabs[i];
          if (!tab) continue;
          const at = win.kept ? rec.ids.indexOf(tab.id) : i; // its place in the record
          const olds = [Array.isArray(rec.ids) ? rec.ids[at] : null].concat(Array.isArray(rec.aliases) && Array.isArray(rec.aliases[at]) ? rec.aliases[at] : []);
          for (const old of olds) if (Number.isInteger(old) && old !== tab.id) replacedBy.set(old, tab.id);
          adopt(client, tab.id);
        }
        restored++;
      }
    } catch (e) { /* an unreadable record is the same as none */ }
    if (seen.recorded) note('restored', Object.assign({ sessions: restored }, seen));
    if (restored) {
      // Whoever does not come back is released, which closes its window.
      setTimeout(() => {
        for (const client of Array.from(state.clients.values())) {
          if (!client.attached) { note('session-reaped', { tabs: client.tabs.size, after: 'reload' }); releaseClient(client.id); }
        }
      }, RESTORE_GRACE_MS);
    }
    return restored;
  }

  async function restoreOpen() {
    try {
      const stored = ((await B.storage.local.get(OPEN_KEY)) || {})[OPEN_KEY] || null;
      const genuine = !!(stored && typeof stored.doc === 'string' && CFG.token && stored.mac === await hmac(CFG.token, 'open|' + stored.doc));
      if (genuine) await applyOpenRecord(stored.doc, 'storage');
    } catch (e) { /* no record */ }
    openReady = true;
    touchOpen();
  }

  // ---------------------------------------------------------------- bridge connection

  // heard: when the bridge last sent anything; pinger: the heartbeat (see startPinger).
  const bridge = { ws: null, authed: false, attempt: 0, since: 0, tickKey: '', tickFailures: 0, heard: 0, pinger: null, every: 0 };

  // A wait between two looks at something: has the page gone quiet, has the tab finished
  // loading, is the text there yet. Safari can hold this page back (measured 2026-11-28): a
  // 25 ms timer fired after 125 to 225 ms, timers armed from a MessageChannel task or in a
  // worker were no better, and while such a short timer was pending nothing else got through
  // sooner either, not a message on the bridge's socket and not the answer to a request. With
  // no short timer pending, the answer to a request did arrive on time. So the bridge is asked
  // to answer after the same number of milliseconds, with only a long backstop timer beside
  // it. Without the bridge it is a plain timer. One-off grace periods stay plain timers.
  function shortWait(ms) {
    const key = bridge.tickKey;
    if (!(ms > 0) || !key || !bridge.authed) return sleep(ms);
    return new Promise((resolve) => {
      const began = Date.now();
      let timer = null;
      const finish = () => { clearTimeout(timer); resolve(); };
      // The answer never ends the wait before its time: what is left goes to a timer.
      const rest = () => { const left = ms - (Date.now() - began); clearTimeout(timer); if (left > 1) timer = setTimeout(finish, left); else finish(); };
      // A bridge that cannot answer (an older one, a refused or stuck request) is not asked
      // again until it reconnects, so a broken answer costs three waits, not every wait.
      const failed = (why) => {
        if (++bridge.tickFailures >= 3 && bridge.tickKey === key) { bridge.tickKey = ''; note('ticks-off', { why: String(why).slice(0, 80) }); }
      };
      // An answer that comes after the backstop is a failure too: a bridge that slow would make
      // every wait a second longer, so its late answers must not reset the count.
      let late = false;
      timer = setTimeout(() => { late = true; failed('no answer in time'); finish(); }, ms + 1000);
      fetch(`http://127.0.0.1:${CFG.port}/tick?ms=${Math.round(ms)}&k=${key}`, { cache: 'no-store' }).then((r) => {
        if (r.status !== 204) throw new Error(`status ${r.status}`);
        if (late) return;
        bridge.tickFailures = 0;
        rest();
      }).catch((e) => { if (!late) { failed((e && e.message) || e); rest(); } });
    });
  }

  // Safari runs a separate copy of this extension in every profile where it is turned on, each
  // with its own storage, windows and tab numbers. A random name kept in this copy's storage
  // lets the bridge keep the copies apart instead of letting them push each other off.
  const PROFILE_KEY = 'cisProfile';
  const profileName = B.storage.local.get(PROFILE_KEY).then(async (got) => {
    const kept = got && got[PROFILE_KEY];
    if (typeof kept === 'string' && /^[a-f0-9]{32}$/.test(kept)) return kept;
    const made = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    await B.storage.local.set({ [PROFILE_KEY]: made });
    return made;
  }).catch(() => '');

  function tellBridge(msg) {
    try { if (bridge.ws && bridge.authed) bridge.ws.send(JSON.stringify(msg)); } catch (e) { /* the bridge is away */ }
  }

  function applyProfileInfo(msg) {
    const text = (v, n) => String(v || '').slice(0, n);
    state.profiles = Math.max(1, Number.isInteger(msg.count) ? msg.count : 1);
    state.profileInfo = {
      count: state.profiles,
      name: text(msg.name, 60),
      isDefault: !!msg.isDefault,
      asks: (Array.isArray(msg.asks) ? msg.asks : []).slice(0, 5).map((a) => ({ id: text(a && a.id, 64), session: text(a && a.session, 60) })),
    };
    updateBadge();
  }

  // Stop and Resume from the bridge: pressed in another profile, or before the bridge restarted.
  function applyStop(s) {
    const at = Number(s && s.at);
    if (!Number.isFinite(at) || at < state.pausedAt) return;
    if (s.askAgain) for (const host of [].concat(perms.summary().always, perms.summary().once, perms.summary().kept)) perms.revoke(host).catch(() => {});
    state.pausedAt = at;
    if (!!s.on === state.paused) return;
    state.paused = !!s.on;
    updateBadge();
    refreshMarkers();
  }
  const PAUSED_TEXT = 'The person at the Mac pressed Stop in Safari, so Claufari is paused and nothing was done. Do not retry: tell them, and continue only after they resume it ' +
    (B.notHere ? 'in the small window on their Mac. Closed by now? safari_status shows it again.' : 'from the extension\'s toolbar button.');

  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  async function hmac(secret, message) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message))));
  }

  function reply(ws, id, ok, payload) {
    try { ws.send(JSON.stringify(ok ? { type: 'response', id, ok: true, result: payload } : { type: 'response', id, ok: false, error: payload })); } catch (e) { /* the socket closed meanwhile */ }
  }

  const READ_ONLY_TOOLS = new Set(['wait_for', 'read_page', 'find', 'get_page_text', 'read_console_messages', 'read_network_requests', 'safari_status', 'browser_dialogs', 'gif_creator', 'resize_window', 'emulate_media']);

  async function handleRequest(ws, msg) {
    try {
      const client = clientFor(String(msg.client), null);
      const fn = TOOLS[msg.tool];
      if (!fn) throw new ToolError(`The Safari extension has no tool named "${msg.tool}".`);
      if (state.paused && msg.tool !== 'safari_status' && msg.tool !== 'tabs_context') throw new ToolError(PAUSED_TEXT);
      state.lastActivity = Date.now();
      await precheck(client, msg.tool, msg.args || {});
      if (!READ_ONLY_TOOLS.has(msg.tool)) await armEarly();
      const result = await fn(client, msg.args || {});
      reply(ws, msg.id, true, result);
    } catch (e) {
      const message = e instanceof ToolError ? e.message : 'Safari extension error: ' + ((e && e.message) || String(e));
      note('tool-error', { tool: msg.tool, message: message.slice(0, 160), internal: !(e instanceof ToolError) });
      reply(ws, msg.id, false, e && e.fromPage ? { message, fromPage: true } : { message });
    }
  }

  function scheduleReconnect() {
    const delay = Math.min(700 * Math.pow(1.5, bridge.attempt++), 4000);
    setTimeout(connect, delay);
  }

  // The connection is gone: closed by either side, or given up on after it went silent.
  function dropped(ws) {
    if (bridge.ws !== ws) return;
    clearInterval(bridge.pinger);
    bridge.pinger = null;
    bridge.ws = null;
    bridge.authed = false;
    bridge.tickKey = '';
    for (const client of state.clients.values()) detach(client);
    scheduleReconnect();
  }

  // A connection can stall and still look open: on 2026-11-28 nothing got through for four
  // hours. Ping the bridge every heartbeat; when nothing at all has come back for three, give
  // the connection up without waiting for a close that may never come, and connect afresh.
  function startPinger(ws) {
    clearInterval(bridge.pinger);
    const every = Number(settings.heartbeatMs) >= 100 ? Number(settings.heartbeatMs) : 20000;
    bridge.every = every;
    bridge.pinger = setInterval(() => {
      if (bridge.ws !== ws) { clearInterval(bridge.pinger); return; }
      if (Date.now() - bridge.heard > 3 * every) {
        note('bridge-silent', { ms: Date.now() - bridge.heard });
        try { ws.close(4000, 'no answer'); } catch (e) { /* already closing */ }
        dropped(ws);
        return;
      }
      try { ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch (e) { /* closing */ }
    }, every);
  }

  function connect() {
    if (bridge.ws || !CFG.port || !CFG.token) return;
    let ws;
    try { ws = new WebSocket(`ws://127.0.0.1:${CFG.port}/bridge`); } catch (e) { scheduleReconnect(); return; }
    bridge.ws = ws;
    bridge.authed = false;
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));

    // Messages are handled strictly one after another. Checking the bridge's proof takes a
    // moment, and a call that arrives during that moment (the bridge sends queued calls the
    // instant we connect) used to be judged "not authenticated yet" and silently dropped.
    let inbox = Promise.resolve();
    ws.onmessage = (event) => { inbox = inbox.then(() => onMessage(event)).catch(() => {}); };
    const onMessage = async (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      bridge.heard = Date.now();
      if (msg.type === 'challenge') {
        // Calls start coming in right after this. First find the windows open from before a
        // reload, or a session's first call would hear that it has no tabs. Not for ever: when
        // Safari hangs, the bridge has to be able to ask about that.
        await Promise.race([restored, sleep(2000)]);
        ws.send(JSON.stringify({
          type: 'hello', proof: await hmac(CFG.token, 'ext|' + msg.nonce), nonce, version: MANIFEST.version, userAgent: navigator.userAgent, browser: 'Safari',
          profile: await profileName, stopped: state.paused, stoppedAt: state.pausedAt, heartbeat: true, probe: true,
        }));
        return;
      }
      if (msg.type === 'welcome') {
        // The bridge has to prove it knows the secret too: a stray program on this port gets nothing.
        if (msg.proof !== await hmac(CFG.token, 'hub|' + nonce)) { ws.close(); return; }
        bridge.authed = true;
        bridge.attempt = 0;
        bridge.since = Date.now();
        bridge.tickKey = msg.ticks === true ? await hmac(CFG.token, 'tick') : ''; // an older bridge does not answer ticks
        bridge.tickFailures = 0;
        applySettings(msg.settings);
        startPinger(ws);
        applyStop(msg.stop);
        if (Number.isInteger(msg.profiles) && msg.profiles > 0) state.profiles = msg.profiles;
        // The bridge hands back the record this copy last sent it (see saveOpen), and gets the
        // current one at once: after a restart it uses it to send each session to its own copy.
        if (typeof msg.open === 'string' && msg.open) await applyOpenRecord(msg.open, 'bridge');
        if (openReady) saveOpen().catch(() => {});
        scheduleReap();
        return;
      }
      if (!bridge.authed) return;
      if (msg.type === 'settings') { applySettings(msg.settings); return; }
      if (msg.type === 'stop') { applyStop(msg.stop); return; }
      if (msg.type === 'close-all') { closeEverything({ fromBridge: true }).catch(() => {}); return; }
      if (msg.type === 'profile-info') { applyProfileInfo(msg); return; }
      if (msg.type === 'approval-shown') { const waiter = nativeWaiting.get(msg.id); if (waiter) waiter(msg.ok); return; }
      if (msg.type === 'approval-answer') { nativeAnswer(msg); return; }
      if (msg.type === 'ax-result') { const waiter = axWaiting.get(msg.id); if (waiter) { axWaiting.delete(msg.id); waiter(msg); } return; }
      if (msg.type === 'probe') { probeTabs().then((r) => { try { ws.send(JSON.stringify(Object.assign({ type: 'probe-result', id: msg.id }, r))); } catch (e) { /* closed */ } }); return; }
      if (msg.type === 'request') handleRequest(ws, msg);
      else if (msg.type === 'client-here') { const c = clientFor(String(msg.client), msg.name); if ('noRealClicks' in msg) c.noRealClicks = !!msg.noRealClicks; }
      else if (msg.type === 'client-gone') releaseClient(String(msg.client));
    };
    ws.onerror = () => { /* onclose follows */ };
    ws.onclose = () => dropped(ws);
  }

  // A quick check the bridge asks for when a call took too long: does Safari still answer the
  // extension's tab and window requests? Twice on 30 Nov the connection stayed up while every
  // tab request hung until Safari was quit and reopened; this tells that apart from a slow page.
  async function probeTabs() {
    const began = Date.now();
    const answer = Promise.all([B.tabs.query({}), B.windows.getAll({})]).then(() => true, () => true);
    const late = new Promise((resolve) => setTimeout(() => resolve(false), 3000));
    const tabs = settings.testStuckTabs ? await late : await Promise.race([answer, late]);
    return { tabs, ms: Date.now() - began };
  }

  // After the bridge comes back it announces every session that is still alive. A session
  // that is not announced within a short while is gone for good (its bridge died with it, so
  // nobody will ever report it): release it, so its window does not stay open for ever.
  const REAP_AFTER_MS = 20000;
  let reapTimer = null;
  function scheduleReap() {
    clearTimeout(reapTimer);
    reapTimer = setTimeout(() => {
      if (!bridge.authed) return;
      for (const client of Array.from(state.clients.values())) {
        if (!client.attached) { note('session-reaped', { tabs: client.tabs.size }); releaseClient(client.id); }
      }
    }, REAP_AFTER_MS);
  }

  function detach(client) {
    client.attached = false;
    for (const tabId of client.tabs) hideMarker(tabId);
  }

  // The Claude session ended. Its window is closed a few seconds later so finished sessions
  // do not pile up as stray Safari windows, unless the person has put a tab of their own in
  // it, or settings say to keep windows ({ "keepWindows": true } in the bridge's config.json).
  function releaseClient(id) {
    const client = state.clients.get(id);
    if (!client) return;
    detach(client);
    perms.dropClient(id);
    // A question nobody is waiting on any more is closed rather than left on screen.
    for (const entry of Array.from(approvals.values())) if (!perms.askers(entry.host).length) settleApproval(entry.host, 'none');
    const windowId = client.windowId;
    const tabs = new Set(client.tabs);
    for (const tabId of client.tabs) if (!state.shared.has(tabId)) state.tabs.delete(tabId);
    state.clients.delete(id);
    updateBadge();
    if (windowId == null || settings.keepWindows) return;
    setTimeout(async () => {
      try {
        const now = await B.tabs.query({ windowId });
        if (!now.length) return;
        if (now.every((t) => tabs.has(t.id) || tabs.has(currentId(t.id)) || Array.from(tabs).some((old) => currentId(old) === t.id))) {
          note('window-closed-with-session', { window: windowId, tabs: now.length });
          await B.windows.remove(windowId);
        }
      } catch (e) { /* the window is already gone */ }
    }, 6000);
  }

  // ---------------------------------------------------------------- browser events

  if (B.tabs.onReplaced) {
    B.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
      note('tab-replaced', { added: addedTabId, removed: removedTabId, scoped: inScope(removedTabId) });
      moveTab(removedTabId, addedTabId);
    });
  }

  B.tabs.onRemoved.addListener((tabId, info) => {
    const scoped = state.tabs.has(tabId) || inScope(tabId);
    if (scoped) note('tab-removed', { tab: tabId, windowClosing: !!(info && info.isWindowClosing) });
    if (!scoped) return;
    // Give a replacement a moment to be announced before treating the tab as gone.
    setTimeout(() => { if (!replacedBy.has(tabId) && (state.tabs.has(tabId) || inScope(tabId))) forgetTab(tabId); }, 900);
  });

  B.windows.onRemoved.addListener((windowId) => {
    for (const client of state.clients.values()) if (client.windowId === windowId) client.windowId = null;
    approvalWindowClosed(windowId);
    touchOpen();
  });

  // A tab that appears inside one of Claude's windows (a link the page opened, or one the
  // person added there) joins that window's session.
  B.tabs.onCreated.addListener((tab) => {
    for (const client of state.clients.values()) {
      if (client.windowId != null && tab.windowId === client.windowId && !client.tabs.has(tab.id)) {
        note('tab-created-in-claude-window', { tab: tab.id, window: tab.windowId, opener: tab.openerTabId == null ? null : tab.openerTabId });
        adopt(client, tab.id);
      }
    }
  });

  const topFrame = (d) => d.frameId === 0 && inScope(d.tabId);

  // Address changes without a new document (single-page apps, #anchors).
  B.tabs.onUpdated.addListener((tabId, change) => {
    if (change && change.url && inScope(tabId)) noteVisit(tabId, change.url);
  });

  B.webNavigation.onBeforeNavigate.addListener((d) => {
    if (!topFrame(d)) return;
    note('nav-before', { tab: d.tabId });
    const meta = metaFor(d.tabId);
    drain(d.tabId).catch(() => {}); // keep what the outgoing page logged
    meta.nav.seq++;
    meta.nav.loading = true;
  });

  B.webNavigation.onCommitted.addListener((d) => {
    if (!topFrame(d)) return;
    note('nav-committed', { tab: d.tabId });
    const meta = metaFor(d.tabId);
    meta.prepared = false;
    meta.frames = null;
    meta.focusToken = null;
    meta.shot = meta.shot; // the frame size survives a navigation; a resize clears it
    let host = '';
    try { host = new URL(d.url).host; } catch (e) { /* keep empty */ }
    if (host !== meta.host) { meta.console = []; meta.network = []; meta.dialogs = []; meta.dialogPolicy = null; meta.host = host; }
    if (bounceIfNever(d.tabId, d.url, true)) return;
    noteVisit(d.tabId, d.url);
    touchOpen();
    // Get the recorder in as early as Safari allows, so startup logs and dialogs are caught.
    if (/^https?:/i.test(d.url)) {
      injectHook(d.tabId)
        .then(() => { if (meta.dialogPolicy) return armDialog(d.tabId, meta.dialogPolicy); })
        .catch(() => {});
      if (meta.media) applyMedia(d.tabId, meta.media).catch(() => {}); // emulate_media stays on
    }
  });

  const finished = (d) => {
    if (!topFrame(d)) return;
    note('nav-finished', { tab: d.tabId, error: d.error || undefined });
    const meta = metaFor(d.tabId);
    meta.nav.loading = false;
    if (meta.media && !d.error) applyMedia(d.tabId, meta.media).catch(() => {});
    const owner = ownerOf(d.tabId);
    if (/^https?:/i.test(d.url || '') && (state.shared.has(d.tabId) || (owner && owner.attached))) showMarker(d.tabId);
  };
  B.webNavigation.onCompleted.addListener(finished);
  B.webNavigation.onErrorOccurred.addListener(finished);

  // Network log, only for tabs in scope. Requests from every other tab are ignored here.
  const netIndex = new Map(); // requestId -> entry
  function netEntry(d) {
    if (d.tabId == null || d.tabId < 0 || !inScope(d.tabId)) return null;
    let entry = netIndex.get(d.requestId);
    if (!entry) {
      entry = { url: d.url, method: d.method || 'GET', type: d.type || '', status: null, error: null, started: d.timeStamp || Date.now(), ms: null };
      netIndex.set(d.requestId, entry);
      if (netIndex.size > 4000) netIndex.delete(netIndex.keys().next().value);
      const meta = metaFor(d.tabId);
      meta.network.push(entry);
      if (meta.network.length > 1000) meta.network.splice(0, meta.network.length - 1000);
    }
    return entry;
  }
  try {
    const all = { urls: ['<all_urls>'] };
    B.webRequest.onBeforeRequest.addListener((d) => { netEntry(d); }, all);
    B.webRequest.onBeforeRedirect.addListener((d) => { const e = netEntry(d); if (e) { e.status = d.statusCode; e.redirectedTo = d.redirectUrl; netIndex.delete(d.requestId); } }, all);
    B.webRequest.onCompleted.addListener((d) => { const e = netEntry(d); if (e) { e.status = d.statusCode; e.ms = Math.max(0, Math.round((d.timeStamp || Date.now()) - e.started)); netIndex.delete(d.requestId); } }, all);
    B.webRequest.onErrorOccurred.addListener((d) => { const e = netEntry(d); if (e) { e.error = d.error || 'failed'; netIndex.delete(d.requestId); } }, all);
  } catch (e) { /* this Safari does not offer webRequest here: read_network_requests will be empty */ }

  // Stop button in the page marker. Only honoured from a tab that is actually in scope.
  B.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.type !== 'cis-stop') return;
    if (!sender || !sender.tab || !inScope(sender.tab.id)) return;
    setPaused(true);
  });

  // The person pressed Stop (on the page or in the popup) or Resume (in the popup). It applies
  // to every Safari profile Claude works in, so the bridge passes it on to the other copies.
  function setPaused(value) {
    state.paused = !!value;
    state.pausedAt = Math.max(Date.now(), state.pausedAt + 1);
    updateBadge();
    refreshMarkers();
    tellBridge({ type: 'stop', on: state.paused, at: state.pausedAt });
  }

  // ---------------------------------------------------------------- toolbar popup

  globalThis.cisPopup = {
    async status() {
      const [active] = await B.tabs.query({ active: true, currentWindow: true });
      const owner = active ? ownerOf(active.id) : null;
      return {
        connected: bridge.authed,
        configured: !!(CFG.port && CFG.token),
        paused: state.paused,
        profiles: state.profiles,
        profile: state.profileInfo,
        version: MANIFEST.version,
        sessions: Array.from(state.clients.values()).filter((c) => c.attached).map((c) => ({ name: c.name, tabs: c.tabs.size })),
        sharedCount: state.shared.size,
        tab: active ? { id: active.id, title: active.title || '', shared: state.shared.has(active.id), claudes: !!owner, scriptable: /^https?:/i.test(active.url || ''), never: perms.isNever(PERM.hostKey(active.url || '')) } : null,
      };
    },
    setPaused,
    // Naming this profile, choosing it for new sessions, and answering a session that asked the
    // person to pick a profile. The bridge keeps the answers; the popup calls these only on a
    // real click or key press.
    nameProfile(label) { tellBridge({ type: 'profile-label', label: String(label || '').slice(0, 80) }); },
    setDefaultProfile(on) { tellBridge({ type: 'profile-default', on: !!on }); },
    pickProfile(askId) { tellBridge({ type: 'picked', ask: String(askId || '').slice(0, 64) }); },
    async share(tabId) {
      const tab = await tabOrNull(tabId);
      const host = tab ? PERM.hostKey(tab.url) : '';
      if (!host || perms.isNever(host)) return false;
      // Nothing left from an earlier share comes along: what the person did since is theirs.
      // The hook then starts afresh (Claude's scripts stay in a tab after it is unshared, so
      // nothing else would put it back before the page reloads).
      if (!ownerOf(tabId) && !state.shared.has(tabId)) { await releaseHook(tabId); try { await injectHook(tabId); } catch (e) { /* the next navigation brings it */ } }
      state.shared.add(tabId);
      // Sharing is the person's own click: Claude may act in this tab on the site it shows now.
      state.sharedHosts.set(tabId, host);
      metaFor(tabId);
      updateBadge();
      showMarker(tabId);
      return true;
    },
    unshare(tabId) {
      state.shared.delete(tabId);
      state.sharedHosts.delete(tabId);
      if (!ownerOf(tabId)) { hideMarker(tabId); state.tabs.delete(tabId); releaseHook(tabId); }
      updateBadge();
    },
  };

  updateBadge();
  restored = restoreOpen();
  connect();
})();
