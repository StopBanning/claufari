// Claufari: the window that asks the person whether Claude may act on a site.
//
// This page belongs to the extension. Web pages cannot open it, reach into it or script it,
// and Claude's tools never get its tab. The buttons answer only to a real click from the
// person: a click made by any script is not "trusted" and is ignored.
(async () => {
  const B = globalThis.browser || globalThis.chrome;
  const $ = (id) => document.getElementById(id);
  const id = new URLSearchParams(location.search).get('id') || '';
  const buttons = ['keep', 'once', 'always'];
  let armed = false;
  let sent = false;

  let info = null;
  try { info = await B.runtime.sendMessage({ type: 'cis-approval-info', id }); } catch (e) { info = null; }
  if (!info || !info.host) {
    $('host').textContent = 'Nothing is waiting';
    $('hint').textContent = 'This request was already answered. You can close this window.';
    return;
  }
  $('host').textContent = info.host;
  document.title = 'Claufari: allow Claude on ' + info.host + '?';

  // A short pause before the buttons work, so a click meant for something else that lands
  // here as the window appears does not grant anything.
  setTimeout(() => { armed = true; for (const name of buttons) $(name).disabled = false; }, 500);

  for (const name of buttons) {
    $(name).addEventListener('click', async (event) => {
      if (!event.isTrusted || !armed || sent) return;
      sent = true;
      for (const other of buttons) $(other).disabled = true;
      try { await B.runtime.sendMessage({ type: 'cis-approval-answer', id, choice: name }); } catch (e) { /* the background page closes this window */ }
      $('hint').textContent = name === 'keep' ? 'Kept read-only.' : 'Allowed.';
      setTimeout(() => { try { window.close(); } catch (e) { /* closed already */ } }, 150);
    });
  }
})();
