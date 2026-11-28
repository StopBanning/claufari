// Toolbar popup: shows whether a Claude session is attached, lets the person stop or resume
// it, share the tab they are looking at, and decide which sites Claude may act on.
// Every control answers only to a real click or key press from the person.
(async () => {
  const B = globalThis.browser || globalThis.chrome;
  const $ = (id) => document.getElementById(id);
  const background = await B.runtime.getBackgroundPage().catch(() => null);
  const api = background && background.cisPopup;
  const perm = (message) => B.runtime.sendMessage(Object.assign({ type: 'cis-perm' }, message)).catch(() => null);

  function siteRow(host, tag, actions) {
    const row = document.createElement('div');
    row.className = 'site';
    row.dataset.host = host;
    const name = document.createElement('span');
    name.textContent = host;
    name.title = host;
    row.appendChild(name);
    if (tag) { const em = document.createElement('em'); em.textContent = tag; row.appendChild(em); }
    for (const [label, run] of actions) {
      const button = document.createElement('button');
      button.textContent = label;
      button.dataset.action = label;
      button.addEventListener('click', async (event) => { if (!event.isTrusted) return; await run(); await renderSites(); });
      row.appendChild(button);
    }
    return row;
  }

  function fill(box, rows, emptyText) {
    box.textContent = '';
    if (!rows.length && emptyText) { const p = document.createElement('div'); p.className = 'empty'; p.textContent = emptyText; box.appendChild(p); }
    for (const row of rows) box.appendChild(row);
  }

  async function renderSites() {
    const s = await perm({ op: 'state' });
    if (!s) return;
    const closeAll = $('closeAll');
    // With Claufari on in several Safari profiles, Claude may have windows in another one.
    closeAll.hidden = !s.openTabs && !(s.profiles > 1);
    closeAll.onclick = async (event) => { if (!event.isTrusted) return; await perm({ op: 'closeAll' }); await render(); await renderSites(); };
    const decide = (host, choice) => () => perm({ op: 'decide', host, choice });
    $('askedBox').hidden = !s.asked.length;
    fill($('asked'), s.asked.filter((h) => !s.once.includes(h)).map((host) => siteRow(host, s.kept.includes(host) ? 'kept read-only' : '', [
      ['Once', decide(host, 'once')], ['Always', decide(host, 'always')], ['No', decide(host, 'keep')],
    ])));
    if (!$('asked').children.length) $('askedBox').hidden = true;
    const rows = [];
    for (const host of s.always) rows.push(siteRow(host, '', [['Remove', () => perm({ op: 'revoke', host })]]));
    for (const host of s.once) if (!s.always.includes(host)) rows.push(siteRow(host, 'this session', [['Remove', () => perm({ op: 'revoke', host })]]));
    for (const host of s.file) rows.push(siteRow(host, 'from the settings file', []));
    fill($('allowed'), rows, s.allowAll ? 'Every site (except the never-list).' : 'None yet. Claude asks the first time it needs one.');
    // The pointer styles, each drawn as it will look; the chosen one is outlined.
    const looks = globalThis.CISPointers;
    const box = $('pointers');
    box.textContent = '';
    for (const name of looks.names) {
      const button = document.createElement('button');
      button.dataset.pointerChoice = name;
      if (name === (looks.has(s.pointer) ? s.pointer : looks.DEFAULT)) button.className = 'chosen';
      const look = document.createElement('span');
      look.className = 'look' + (name === 'orb' || name === 'reticle' ? ' center' : '');
      look.appendChild(looks.make(document, looks.STYLES[name].body));
      const label = document.createElement('span');
      label.textContent = looks.STYLES[name].label;
      button.append(look, label);
      button.addEventListener('click', async (event) => { if (!event.isTrusted) return; await perm({ op: 'pointer', name }); await renderSites(); });
      box.appendChild(button);
    }
    $('allowAll').checked = !!s.allowAll;
    $('neverCount').textContent = String(s.never.length);
    fill($('never'), s.never.map((host) => siteRow(host, s.fileNever.includes(host) ? 'settings file' : '', s.fileNever.includes(host) ? [] : [['Remove', () => perm({ op: 'removeNever', host })]])));
  }

  $('profileName').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.isTrusted || !api) return;
    api.nameProfile(event.target.value.trim());
    event.target.value = '';
    setTimeout(render, 500);
  });
  // When a script clicks a checkbox, WebKit marks the click untrusted but the "change" event
  // that follows trusted (measured), so switches answer the click itself, and a click the
  // person did not make is cancelled, which also undoes the tick.
  function onRealToggle(box, run) {
    box.addEventListener('click', (event) => {
      if (!event.isTrusted) { event.preventDefault(); return; }
      run(event.target.checked);
    });
  }
  onRealToggle($('profileDefault'), (on) => { if (!api) return; api.setDefaultProfile(on); setTimeout(render, 500); });
  onRealToggle($('allowAll'), async (on) => { await perm({ op: 'allowAll', on }); await renderSites(); });
  $('neverAdd').addEventListener('keydown', async (event) => {
    if (event.key !== 'Enter' || !event.isTrusted) return;
    const host = event.target.value.trim();
    if (!host) return;
    event.target.value = '';
    await perm({ op: 'addNever', host });
    await renderSites();
  });

  async function render() {
    if (!api) { $('line').textContent = 'The extension is still starting.'; return; }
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
      $('detail').textContent = (tabs + s.sharedCount ? `${tabs} tab${tabs === 1 ? '' : 's'} in Claude's windows, ${s.sharedCount} shared by you.` : 'Claude has no tabs right now.')
        + (s.profiles > 1 ? ` Claufari is on in ${s.profiles} Safari profiles; each Claude session works in one of them, and Stop applies to all.` : '');
    } else {
      $('line').textContent = 'Waiting for Claude';
      $('detail').textContent = 'No Claude session is using Safari. The bridge starts when one does.';
    }

    // A Claude session asked the person to pick the Safari profile it should work in.
    const prof = s.profile || { count: 1, asks: [] };
    const ask = prof.asks && prof.asks[0];
    $('pickBox').hidden = !ask;
    if (ask) {
      $('pickText').textContent = `A Claude session${ask.session ? ' (' + ask.session + ')' : ''} asks which Safari profile to work in.`;
      $('pickHere').onclick = (event) => { if (!event.isTrusted) return; api.pickProfile(ask.id); setTimeout(render, 500); };
    }
    // With Claufari on in several profiles: what Claude calls this one, and where it starts.
    $('profileBox').hidden = !(prof.count > 1);
    $('profileNow').textContent = prof.name ? `Claude calls this profile "${prof.name}".` : '';
    $('profileDefault').checked = !!prof.isDefault;

    const pause = $('pause');
    pause.hidden = !s.configured;
    pause.textContent = s.paused ? 'Resume Claude' : 'Stop Claude';
    pause.onclick = async (event) => { if (!event.isTrusted) return; api.setPaused(!s.paused); await render(); };

    const share = $('share');
    if (s.tab && !s.tab.claudes && s.tab.scriptable) {
      share.hidden = false;
      share.disabled = !!s.tab.never && !s.tab.shared;
      share.textContent = s.tab.shared ? 'Stop sharing this tab' : s.tab.never ? 'This site is on the never-list' : 'Share this tab with Claude';
      share.onclick = async (event) => { if (!event.isTrusted) return; if (s.tab.shared) api.unshare(s.tab.id); else await api.share(s.tab.id); await render(); };
    } else {
      share.hidden = true;
    }
  }

  await render();
  await renderSites();
})();
