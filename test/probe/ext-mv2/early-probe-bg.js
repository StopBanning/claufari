// Probe: can a MAIN-world script be registered dynamically so it runs before page scripts?
// Not loaded by run-probe.js: to run it, put early-probe-bg.js in place of probe-bg.js in
// ext-mv2/manifest.json. It registers early.js.
(() => {
  const B = globalThis.browser || globalThis.chrome;
  const report = (kind, data) => { try { const p = B.runtime.sendNativeMessage('probe', { kind, data }); if (p && p.catch) p.catch(() => {}); } catch (e) {} };
  const attempt = async (fn) => { try { return { ok: await fn() }; } catch (e) { return { err: String(e && e.message || e) }; } };
  (async () => {
    const out = {};
    out.has = { register: typeof B.scripting.registerContentScripts, unregister: typeof B.scripting.unregisterContentScripts, get: typeof B.scripting.getRegisteredContentScripts };
    out.register = await attempt(() => B.scripting.registerContentScripts([{ id: 'early', js: ['early.js'], matches: ['<all_urls>'], runAt: 'document_start', world: 'MAIN', allFrames: false }]));
    out.listed = await attempt(async () => (await B.scripting.getRegisteredContentScripts()).map((s) => ({ id: s.id, world: s.world, runAt: s.runAt })));
    report('registered', out);
    B.tabs.onUpdated.addListener(async (tabId, info, tab) => {
      if (info.status !== 'complete' || !/plain\.html/.test(tab.url || '')) return;
      const r = await attempt(async () => (await B.scripting.executeScript({ target: { tabId }, func: () => document.documentElement.getAttribute('data-early') }))[0].result);
      report('early-result', r);
      const un = await attempt(() => B.scripting.unregisterContentScripts({ ids: ['early'] }));
      report('unregistered', un);
    });
  })();
})();
