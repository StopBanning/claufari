// Claufari: Claude's start page. Shows a warning while "Allow everything" is switched on.
(async () => {
  const B = globalThis.browser || globalThis.chrome;
  try {
    const state = await B.runtime.sendMessage({ type: 'cis-perm', op: 'state' });
    if (state && state.allowAll) document.getElementById('allowAll').hidden = false;
  } catch (e) { /* the background page is still starting */ }
})();
