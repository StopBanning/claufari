// Background probe, shared by the MV2 (persistent page) and MV3 (service worker) variants.
(() => {
  const B = globalThis.browser || globalThis.chrome;
  const CFG = globalThis.PROBE_CONFIG || { port: 0 };
  const MV = B.runtime.getManifest().manifest_version;
  const started = Date.now();
  let ws = null;

  function report(kind, data) {
    const msg = { kind, mv: MV, data, t: Date.now() - started };
    try { const p = B.runtime.sendNativeMessage('probe', msg); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); } catch (e) {}
  }
  const attempt = async (fn) => { try { return { ok: await fn() }; } catch (e) { return { err: (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : String(e)) }; } };

  report('boot', {
    hasWindow: typeof window !== 'undefined',
    hasDocument: typeof document !== 'undefined',
    offscreenCanvas: typeof OffscreenCanvas,
    createImageBitmap: typeof createImageBitmap,
    webSocket: typeof WebSocket,
    subtle: !!(globalThis.crypto && crypto.subtle),
    ua: navigator.userAgent,
    location: String(location.href),
    browserGlobal: typeof globalThis.browser,
    chromeGlobal: typeof globalThis.chrome,
  });

  const spaces = {};
  for (const k of Object.keys(B).sort()) {
    let keys = [];
    try { keys = Object.keys(B[k] || {}).sort(); } catch (e) { keys = ['<threw>']; }
    spaces[k] = keys;
  }
  report('apis', spaces);

  // --- transport to a local server ---
  (async () => {
    report('fetch-localhost', await attempt(async () => {
      const r = await fetch(`http://127.0.0.1:${CFG.port}/ping`);
      return r.status + ':' + (await r.text());
    }));
  })();
  try {
    ws = new WebSocket(`ws://127.0.0.1:${CFG.port}/ws?mv=${MV}`);
    ws.onopen = () => report('ws', { state: 'open' });
    ws.onerror = () => report('ws', { state: 'error' });
    ws.onclose = (e) => report('ws', { state: 'close', code: e.code });
    ws.onmessage = (e) => report('ws', { state: 'message', data: String(e.data).slice(0, 80) });
  } catch (e) { report('ws', { state: 'throw', err: String(e) }); }

  let beats = 0;
  setInterval(() => { beats++; report('heartbeat', { beats, uptimeMs: Date.now() - started }); }, 5000);

  // --- network observation ---
  const seen = { before: 0, completed: 0, sample: [] };
  try {
    B.webRequest.onBeforeRequest.addListener((d) => { seen.before++; if (seen.sample.length < 6) seen.sample.push(d.type + ' ' + d.method + ' ' + d.url.replace(/^https?:\/\/[^/]+/, '')); }, { urls: ['<all_urls>'] });
    B.webRequest.onCompleted.addListener((d) => { seen.completed++; }, { urls: ['<all_urls>'] });
    report('webRequest-listeners', { ok: true });
  } catch (e) { report('webRequest-listeners', { err: String(e) }); }

  // --- per-tab tests once the test page has loaded ---
  const done = new Set();
  async function testTab(tabId, url) {
    if (done.has(tabId + url)) return;
    done.add(tabId + url);
    const r = { url: url.replace(/^https?:\/\/[^/]+/, '') };
    r.tabsGet = await attempt(async () => { const t = await B.tabs.get(tabId); return { id: t.id, windowId: t.windowId, active: t.active, status: t.status, w: t.width, h: t.height, title: t.title }; });
    r.query = await attempt(async () => (await B.tabs.query({})).length);
    r.windows = await attempt(async () => (await B.windows.getAll({ populate: true })).map((w) => ({ id: w.id, focused: w.focused, tabs: (w.tabs || []).length, w: w.width, h: w.height, state: w.state })));
    if (B.tabs.executeScript) {
      r.mv2ExecCode = await attempt(() => B.tabs.executeScript(tabId, { code: 'document.title + "|" + typeof window.pageGlobal + "|" + (function(){try{return eval("5+5")}catch(e){return "evalerr:"+e.name}})()' }));
    } else r.mv2ExecCode = 'tabs.executeScript missing';
    if (B.scripting && B.scripting.executeScript) {
      const unwrap = (x) => Array.isArray(x) ? x.map((y) => (y && 'result' in y ? y.result : y)) : x;
      r.scriptingIsolated = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, func: () => document.title + '|' + typeof window.pageGlobal })));
      r.scriptingMain = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => document.title + '|' + typeof window.pageGlobal })));
      r.scriptingMainEval = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', args: ['6*7'], func: (code) => { try { return 'eval=' + (0, eval)(code); } catch (e) { return 'evalerr:' + e.name + ':' + e.message; } } })));
      r.scriptingMainFunction = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', args: ['return 6*8'], func: (code) => { try { return 'fn=' + new Function(code)(); } catch (e) { return 'fnerr:' + e.name + ':' + e.message; } } })));
      r.scriptingIsolatedEval = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, args: ['6*9'], func: (code) => { try { return 'eval=' + (0, eval)(code); } catch (e) { return 'evalerr:' + e.name + ':' + e.message; } } })));
      r.scriptingMainAsync = await attempt(async () => unwrap(await B.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: async () => { await new Promise((res) => setTimeout(res, 50)); return 'async-ok'; } })));
    } else r.scripting = 'scripting.executeScript missing';
    if (B.userScripts) r.userScriptsKeys = Object.keys(B.userScripts);
    r.contentScript = await attempt(() => B.tabs.sendMessage(tabId, { cmd: 'probe-run' }));
    r.capturePng = await attempt(async () => { const u = await B.tabs.captureVisibleTab(undefined, { format: 'png' }); return u.slice(0, 30) + '… len=' + u.length; });
    r.captureJpeg = await attempt(async () => { const u = await B.tabs.captureVisibleTab(undefined, { format: 'jpeg', quality: 70 }); return u.slice(0, 30) + '… len=' + u.length; });
    // Can the background turn a capture into a scaled JPEG itself?
    r.rescale = await attempt(async () => {
      const u = await B.tabs.captureVisibleTab(undefined, { format: 'png' });
      const blob = await (await fetch(u)).blob();
      const bmp = await createImageBitmap(blob);
      const info = { w: bmp.width, h: bmp.height };
      if (typeof OffscreenCanvas !== 'undefined') {
        const c = new OffscreenCanvas(Math.round(bmp.width / 2), Math.round(bmp.height / 2));
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        info.offscreenJpegBytes = out.size;
      } else if (typeof document !== 'undefined') {
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width / 2); c.height = Math.round(bmp.height / 2);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        info.canvasJpegLen = c.toDataURL('image/jpeg', 0.8).length;
      }
      return info;
    });
    r.webRequestSeen = { ...seen };
    r.zoom = await attempt(() => B.tabs.getZoom ? B.tabs.getZoom(tabId) : 'no getZoom');
    report('tab-tests', r);

    // Window / tab creation without stealing focus.
    const more = {};
    more.createTab = await attempt(async () => { const t = await B.tabs.create({ url: url.replace(/[^/]*$/, 'plain.html?second'), active: false }); return { id: t.id, active: t.active, windowId: t.windowId }; });
    more.createWindow = await attempt(async () => { const w = await B.windows.create({ url: url.replace(/[^/]*$/, 'plain.html?window'), focused: false, width: 900, height: 700 }); return { id: w.id, focused: w.focused, tabs: (w.tabs || []).length }; });
    more.windowsAfter = await attempt(async () => (await B.windows.getAll({ populate: true })).map((w) => ({ id: w.id, focused: w.focused, tabs: (w.tabs || []).length })));
    report('create-tests', more);
  }

  const maybe = (tabId, info, tab) => {
    const url = (tab && tab.url) || '';
    if (info.status === 'complete' && /\/(plain|csp)\.html$/.test(url)) testTab(tabId, url);
  };
  B.tabs.onUpdated.addListener(maybe);
  // The page may already be loaded by the time the background starts.
  setTimeout(async () => {
    const r = await attempt(async () => {
      const tabs = await B.tabs.query({});
      for (const t of tabs) if (t.status === 'complete' && /\/(plain|csp)\.html$/.test(t.url || '')) testTab(t.id, t.url);
      return tabs.map((t) => ({ id: t.id, status: t.status, url: (t.url || '').replace(/^https?:\/\/[^/]+/, '') }));
    });
    report('initial-tabs', r);
  }, 1500);
})();
