// Toolbar popup: shows whether a Claude session is attached, lets the person stop or
// resume it, and share (or stop sharing) the tab they are looking at.
(async () => {
  const B = globalThis.browser || globalThis.chrome;
  const $ = (id) => document.getElementById(id);
  const background = await B.runtime.getBackgroundPage();
  const api = background && background.cisPopup;
  if (!api) { $('line').textContent = 'The extension is still starting.'; return; }

  async function render() {
    const s = await api.status();
    const dot = $('dot');
    dot.className = 'dot' + (s.paused ? ' stop' : s.connected ? ' on' : '');
    const tabs = s.sessions.reduce((n, c) => n + c.tabs, 0);
    if (!s.configured) {
      $('line').textContent = 'Not set up';
      $('detail').textContent = 'This build has no bridge settings. Rebuild it with scripts/install.sh.';
    } else if (s.paused) {
      $('line').textContent = 'Stopped';
      $('detail').textContent = 'Claude cannot act in Safari until you resume.';
    } else if (s.connected) {
      $('line').textContent = s.sessions.length ? `Connected: ${s.sessions.length} Claude session${s.sessions.length === 1 ? '' : 's'}` : 'Connected, idle';
      $('detail').textContent = tabs + s.sharedCount ? `${tabs} tab${tabs === 1 ? '' : 's'} in Claude's windows, ${s.sharedCount} shared by you.` : 'Claude has no tabs right now.';
    } else {
      $('line').textContent = 'Waiting for Claude';
      $('detail').textContent = 'No Claude session is using Safari. The bridge starts when one does.';
    }

    const pause = $('pause');
    pause.hidden = !s.configured;
    pause.textContent = s.paused ? 'Resume Claude' : 'Stop Claude';
    pause.onclick = async () => { api.setPaused(!s.paused); await render(); };

    const share = $('share');
    if (s.tab && !s.tab.claudes && s.tab.scriptable) {
      share.hidden = false;
      share.textContent = s.tab.shared ? 'Stop sharing this tab' : 'Share this tab with Claude';
      share.onclick = async () => { if (s.tab.shared) api.unshare(s.tab.id); else api.share(s.tab.id); await render(); };
    } else {
      share.hidden = true;
    }
  }

  await render();
})();
