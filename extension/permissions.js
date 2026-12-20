// Claufari: which sites Claude may act on.
//
// Claude may read any site. It may act (click, type, upload, run script) only on a site the
// person at the Mac allowed, and may not open sites on the never-list at all. This file holds
// those decisions; background.js asks it before every tool call. Nothing here can be reached
// through an MCP tool.
(function (root) {
  'use strict';

  // Site kinds Claude should not be in at all. An entry covers the host and its subdomains.
  // The person can add and remove entries from the toolbar popup.
  const DEFAULT_NEVER = [
    'paypal.com', 'venmo.com', 'wise.com', 'cash.app', 'klarna.com',
    'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'capitalone.com',
    'americanexpress.com', 'usbank.com', 'discover.com', 'schwab.com', 'fidelity.com',
    'vanguard.com', 'robinhood.com', 'coinbase.com', 'binance.com', 'kraken.com',
    '1password.com', 'bitwarden.com', 'lastpass.com', 'dashlane.com', 'keepersecurity.com',
    'appleid.apple.com', 'account.apple.com', 'accounts.google.com', 'myaccount.google.com',
    'account.microsoft.com', 'login.microsoftonline.com', 'login.live.com',
  ];

  const ACT_ACTIONS = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'type', 'key', 'left_click_drag']);
  const ACT_TOOLS = new Set(['form_input', 'file_upload', 'upload_image', 'save_download', 'javascript_tool']);
  const KEY = 'cisPermissions';

  // "https://www.Example.com:8443/x" -> "example.com:8443". Empty for anything but http(s).
  function hostKey(url) {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.host.toLowerCase().replace(/^www\./, '');
    } catch (e) { return ''; }
  }

  function cleanEntry(entry) {
    return String(entry || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  }

  // Reading never changes a page; acting does, or does something as the person.
  function kindOf(tool, args) {
    if (ACT_TOOLS.has(tool)) return 'act';
    if (tool === 'computer') return ACT_ACTIONS.has(String((args && args.action) || '')) ? 'act' : 'read';
    if (tool === 'browser_dialogs') return String((args && args.action) || '') === 'accept_next' ? 'act' : 'read';
    return 'read';
  }

  // An entry without a port covers every port of that name and its subdomains; an entry with
  // a port covers exactly that host and port.
  function covers(entry, host) {
    if (!entry || !host) return false;
    if (/:\d+$/.test(entry)) return host === entry;
    const name = host.replace(/:\d+$/, '');
    return name === entry || name.endsWith('.' + entry);
  }

  const hex = (buffer) => Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');

  function create(options) {
    const storage = options.storage;
    const secret = String(options.secret || '');
    const subtle = options.subtle;

    const always = new Set();
    const neverAdded = new Set();
    const neverRemoved = new Set();
    let allowAll = false;
    const once = new Map(); // host -> Set of client ids
    const kept = new Map(); // host -> Set of client ids that were told "keep read-only"
    const asked = new Map(); // host -> Set of client ids that asked this run
    let fileGrants = new Set();
    let fileNever = new Set();

    // What is stored carries a keyed hash made with the bridge secret, which only the
    // background page holds. A script in a web page's content world can write to extension
    // storage, but cannot produce the hash, so what it writes is ignored.
    async function mac(doc) {
      const enc = new TextEncoder();
      const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return hex(await subtle.sign('HMAC', key, enc.encode('permissions|' + doc)));
    }

    async function save() {
      const doc = JSON.stringify({
        always: Array.from(always).sort(),
        never: { added: Array.from(neverAdded).sort(), removed: Array.from(neverRemoved).sort() },
        allowAll,
      });
      await storage.set({ [KEY]: { doc, mac: await mac(doc) } });
    }

    async function load() {
      always.clear(); neverAdded.clear(); neverRemoved.clear(); allowAll = false;
      let stored = null;
      try { stored = ((await storage.get(KEY)) || {})[KEY] || null; } catch (e) { stored = null; }
      if (!stored || typeof stored.doc !== 'string' || typeof stored.mac !== 'string') return false;
      if (!secret || stored.mac !== await mac(stored.doc)) return false;
      let data;
      try { data = JSON.parse(stored.doc); } catch (e) { return false; }
      for (const h of Array.isArray(data.always) ? data.always : []) if (typeof h === 'string' && h) always.add(h);
      const never = data.never || {};
      for (const h of Array.isArray(never.added) ? never.added : []) if (typeof h === 'string' && h) neverAdded.add(h);
      for (const h of Array.isArray(never.removed) ? never.removed : []) if (typeof h === 'string' && h) neverRemoved.add(h);
      allowAll = data.allowAll === true;
      return true;
    }

    function neverEntries() {
      const out = new Set();
      for (const e of DEFAULT_NEVER) if (!neverRemoved.has(e)) out.add(e);
      for (const e of neverAdded) out.add(e);
      for (const e of fileNever) out.add(e);
      return out;
    }

    function isNever(host) {
      if (!host) return false;
      for (const entry of neverEntries()) if (covers(entry, host)) return true;
      return false;
    }

    const has = (map, host, clientId) => { const set = map.get(host); return !!set && set.has(String(clientId)); };
    const put = (map, host, clientId) => { if (!map.has(host)) map.set(host, new Set()); map.get(host).add(String(clientId)); };
    const drop = (map, host, clientId) => { const set = map.get(host); if (set) { set.delete(String(clientId)); if (!set.size) map.delete(host); } };

    function mode(host, clientId) {
      if (!host) return 'read';
      if (allowAll || always.has(host) || fileGrants.has(host) || has(once, host, clientId)) return 'full';
      if (has(kept, host, clientId)) return 'kept';
      return 'read';
    }

    // What a site's own requests sent and got back may be shown only for a site Claude may act
    // on, and never for one on the never-list. A frame from another site than the page's own (a
    // hosted card form inside a shop, say) needs that site allowed by name: "Allow everything"
    // is not enough for it.
    function dataAllowed(host, clientId, pageHost) {
      if (!host || isNever(host)) return false;
      const name = (h) => String(h).replace(/:\d+$/, '');
      if (!pageHost || host === pageHost || name(host).endsWith('.' + name(pageHost))) return mode(host, clientId) === 'full';
      return always.has(host) || fileGrants.has(host) || has(once, host, clientId);
    }

    async function grant(host, duration, clientIds) {
      if (!host) return;
      if (duration === 'always') {
        always.add(host);
        kept.delete(host);
        await save();
        return;
      }
      for (const id of clientIds || []) { put(once, host, id); drop(kept, host, id); }
    }

    function keep(host, clientIds) {
      if (!host) return;
      for (const id of clientIds || []) { put(kept, host, id); drop(once, host, id); }
    }

    async function revoke(host) {
      once.delete(host);
      kept.delete(host);
      if (always.delete(host)) await save();
    }

    function dropClient(clientId) {
      for (const map of [once, kept, asked]) for (const host of Array.from(map.keys())) drop(map, host, clientId);
    }

    async function addNever(entry) {
      const e = cleanEntry(entry);
      if (!e) return;
      neverRemoved.delete(e);
      if (!DEFAULT_NEVER.includes(e)) neverAdded.add(e);
      await save();
    }

    async function removeNever(entry) {
      const e = cleanEntry(entry);
      if (!e) return;
      neverAdded.delete(e);
      if (DEFAULT_NEVER.includes(e)) neverRemoved.add(e);
      await save();
    }

    // Entries from the bridge's settings file. Exact hosts only: no wildcards, no paths.
    function setFileGrants(hosts) {
      fileGrants = new Set((Array.isArray(hosts) ? hosts : []).map(cleanEntry).filter((h) => h && !/[*\s]/.test(h)));
    }
    function setFileNever(entries) {
      fileNever = new Set((Array.isArray(entries) ? entries : []).map(cleanEntry).filter((h) => h && !/[*\s]/.test(h)));
    }

    async function setAllowAll(on) {
      allowAll = !!on;
      await save();
    }

    function noteAsked(host, clientId) { if (host) put(asked, host, clientId); }
    function askers(host) { return Array.from(asked.get(host) || []); }

    function summary() {
      const open = [];
      for (const host of asked.keys()) if (!always.has(host) && !fileGrants.has(host)) open.push(host);
      return {
        allowAll,
        always: Array.from(always).sort(),
        once: Array.from(once.keys()).sort(),
        kept: Array.from(kept.keys()).sort(),
        file: Array.from(fileGrants).sort(),
        asked: open.sort(),
        never: Array.from(neverEntries()).sort(),
        fileNever: Array.from(fileNever).sort(),
      };
    }

    return { load, mode, dataAllowed, grant, keep, revoke, dropClient, isNever, addNever, removeNever, setFileGrants, setFileNever, setAllowAll, noteAsked, askers, summary };
  }

  // A request to another site that was cancelled is nearly always an analytics ping cut short
  // by the page moving on. Such an entry stays in the network log but is not reported as a
  // failure after an action. "Another site" is judged loosely (the last two labels of the
  // host), so that anything that might be the page's own is still reported.
  function cancelledElsewhere(entry, tabHost) {
    if (!entry || !tabHost || !/abort|cancel/i.test(String(entry.error || ''))) return false;
    const site = (host) => String(host).split(':')[0].split('.').slice(-2).join('.');
    try { return site(new URL(entry.url).host) !== site(tabHost); } catch (e) { return false; }
  }

  // Ad and tracking services: their failed requests and console errors are noise in the
  // report after an action (they still show in read_console_messages and read_network_requests).
  const AD_HOSTS = ['doubleclick.net', 'googlesyndication.com', 'googletagservices.com', 'googleadservices.com', 'google-analytics.com',
    'googletagmanager.com', 'adservice.google.com', 'amazon-adsystem.com', 'rubiconproject.com', 'pubmatic.com', 'openx.net', '3lift.com',
    'criteo.com', 'criteo.net', 'quantserve.com', 'quantcount.com', 'id5-sync.com', 'adnxs.com', 'casalemedia.com', 'indexww.com',
    'taboola.com', 'outbrain.com', 'scorecardresearch.com', 'moatads.com', 'adsrvr.org', 'smartadserver.com', 'sharethrough.com',
    'teads.tv', 'yieldmo.com', 'media.net', 'lijit.com', 'sovrn.com', 'bidswitch.net', 'gumgum.com', '33across.com', 'onetag-sys.com',
    'adform.net', 'contextweb.com', 'rlcdn.com', 'liadm.com', 'crwdcntrl.net', 'adsafeprotected.com', 'doubleverify.com', 'yahoo.net',
    'connatix.com', 'kargo.com', 'districtm.io', 'sonobi.com', 'nativo.com', 'trustx.org', 'richaudience.com', 'seedtag.com', 'hotjar.com'];
  const AD_WORDS = /\b(prebid|pbjs|googletag|apstag|sodar|id5)\b/i;
  function isAdHost(host) {
    const h = String(host || '').split(':')[0].toLowerCase();
    return !!h && (AD_HOSTS.some((d) => h === d || h.endsWith('.' + d)) || /(^|[.-])prebid([.-]|$)/.test(h));
  }
  // True when the text (a request's address, or a console error) is about ad services only.
  function adNoise(text, tabHost) {
    const t = String(text || '');
    if (isAdHost(tabHost)) return false;
    const hosts = [];
    for (const u of t.match(/https?:\/\/[^\/\s'"<>)]+/gi) || []) { try { hosts.push(new URL(u).hostname); } catch (e) { /* not an address */ } }
    if (hosts.length) return hosts.every(isAdHost);
    return AD_WORDS.test(t);
  }

  const api = { hostKey, kindOf, covers, create, cancelledElsewhere, adNoise, DEFAULT_NEVER, KEY };
  root.CISPermissions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
