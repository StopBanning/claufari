'use strict';
// Live check against the REAL Safari through the installed bridge and extension.
//
//   node test/live.js
//   node test/live.js --real-clicks     also checks real clicks (after: claufari real-clicks on)
//
// It opens its own Safari window (in the background), drives pages from a local test
// site, and closes its tabs at the end. It never looks at or touches your own tabs.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const site = require('./site.js');
const { unwrap } = require('../server/lib/untrusted.js');
const { paths } = require('../server/lib/config.js');

// Claude may act only on sites the person allowed. A test has nobody to click the approval
// window, so it puts its own throwaway test-site hosts into the bridge's settings file for the
// length of the run and takes exactly those out again at the end.
function editAllowedSites(add, hosts) {
  const file = paths().config;
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const set = new Set(Array.isArray(cfg.allowedSites) ? cfg.allowedSites : []);
  for (const h of hosts) { if (add) set.add(h); else set.delete(h); }
  if (set.size) cfg.allowedSites = Array.from(set); else delete cfg.allowedSites;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}

const ROOT = path.join(__dirname, '..');
const SERVER = process.env.MCP_SERVER || path.join(ROOT, 'server', 'mcp-server.js');
const OUT = process.env.OUT_DIR || path.join(ROOT, 'build', 'live');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Without --real-clicks this session asks for simulated clicks only, whatever the settings
// say, so that running the suite never sends real clicks into Safari unasked.
const REAL_CLICKS = process.argv.includes('--real-clicks');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : '\n      ' + String(detail).replace(/\n/g, '\n      ').slice(0, 1500)}`);
  return !!ok;
}

class Mcp {
  constructor() {
    this.proc = spawn(process.execPath, [SERVER], { env: Object.assign({}, process.env, { CIS_NO_LAUNCH: '1' }, REAL_CLICKS ? {} : { CIS_NO_REAL_CLICKS: '1' }), stdio: ['pipe', 'pipe', 'pipe'] });
    this.pending = new Map();
    this.nextId = 1;
    let buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); p(msg); }
      }
    });
  }
  rpc(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`no answer to ${method} in 120 s`)); }, 120000);
      this.pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-check', version: '1' } });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }
  async tool(name, args) {
    const started = Date.now();
    const r = await this.rpc('tools/call', { name, arguments: args || {} });
    const result = r.result || { content: [{ type: 'text', text: JSON.stringify(r.error) }], isError: true };
    return {
      text: unwrap((result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')),
      raw: (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
      images: (result.content || []).filter((c) => c.type === 'image'),
      isError: !!result.isError,
      ms: Date.now() - started,
    };
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const web = await site.start();
  const U = (p) => web.origin + p;
  const testHosts = [new URL(web.origin).host, new URL(web.innerOrigin).host];
  editAllowedSites(true, testHosts);
  const mcp = new Mcp();
  const mine = [];
  const refOf = (r) => { const m = /(ref_\d+)/.exec(r.text); return m ? m[1] : null; };
  const pointOf = (r) => { const m = /at \((\d+), (\d+)\)/.exec(r.text); return m ? [Number(m[1]), Number(m[2])] : null; };
  const findRef = async (tabId, q) => refOf(await mcp.tool('find', { tabId, query: q }));
  const js = async (tabId, code) => (await mcp.tool('javascript_tool', { action: 'javascript_exec', tabId, text: code })).text.split('\n(')[0].trim();
  const save = (r, name) => { if (r.images[0]) fs.writeFileSync(path.join(OUT, name), Buffer.from(r.images[0].data, 'base64')); };
  const only = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;
  const section = async (name, fn) => {
    if (only && !only.test(name) && name !== 'connect') return;
    console.log(`\n# ${name}`);
    try { await fn(); } catch (e) { check(`${name}: no exception`, false, (e && e.stack) || e); }
  };
  let tab = null;

  try {
    await mcp.init();
    await section('connect', async () => {
      const status = await mcp.tool('safari_status');
      console.log('      ' + status.text.replace(/\n/g, '\n      '));
      if (!check('the extension in real Safari is connected', !status.isError && /Connected\./.test(status.text), status.text)) throw new Error('not connected');
      // Either wording is right: asking per site, or "Allow everything" if the person switched that on.
      check('site permissions are reported', /Site permissions: (you may read any site|the person switched on "Allow everything")/.test(status.text), status.text);
      const ctx = JSON.parse((await mcp.tool('tabs_context', { createIfEmpty: true })).text);
      check('Claude gets its own window and tab', ctx.tabs.length >= 1, JSON.stringify(ctx));
      tab = ctx.tabs[0].tabId;
      mine.push(tab);
      const start = await mcp.tool('computer', { action: 'screenshot', tabId: tab });
      check('screenshot of the start page', start.images.length === 1, start.text);
      save(start, 'start.jpg');
      console.log(`      (${start.text}; ${start.ms} ms)`);
      const nav = await mcp.tool('navigate', { tabId: tab, url: U('/form.html') });
      check('navigate', !nav.isError && /Title: Test form/.test(nav.text), nav.text);
      console.log(`      (navigate took ${nav.ms} ms)`);
    });

    await section('read', async () => {
      const page = await mcp.tool('read_page', { tabId: tab });
      check('read_page', /heading "Test form"/.test(page.text) && /textbox "Email address"/.test(page.text) && !/hunter2/.test(page.text), page.text.slice(0, 1500));
      console.log(`      (read_page took ${page.ms} ms)`);
      const found = await mcp.tool('find', { tabId: tab, query: 'send button' });
      check('find', /button "Send form"/.test(found.text), found.text);
      const info = await js(tab, 'JSON.stringify({ focus: document.hasFocus(), vis: document.visibilityState, dpr: devicePixelRatio, inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight], ua: navigator.userAgent.replace(/^.*Version/, "Version") })');
      console.log('      page facts: ' + info);
      const text = await mcp.tool('get_page_text', { tabId: tab });
      check('get_page_text', /I agree to the terms/.test(text.text), text.text.slice(0, 400));
    });

    await section('type', async () => {
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'email address') });
      const typed = await mcp.tool('computer', { action: 'type', tabId: tab, text: 'ada@example.com' });
      check('type into a field', /The field now reads: "ada@example.com"/.test(typed.text), typed.text);
      check('input events are trusted', await js(tab, "document.documentElement.getAttribute('data-input-email')") === 'T:insertText', await js(tab, "document.documentElement.getAttribute('data-input-email')"));
      check('key events carry codes', await js(tab, "document.documentElement.getAttribute('data-key-email')") === 'm/KeyM/77', await js(tab, "document.documentElement.getAttribute('data-key-email')"));
      const sel = await mcp.tool('form_input', { tabId: tab, ref: await findRef(tab, 'plan dropdown'), value: 'Pro plan' });
      check('form_input select', /to "Pro plan"/.test(sel.text), sel.text);
      const chk = await mcp.tool('form_input', { tabId: tab, ref: await findRef(tab, 'agree terms'), value: true });
      check('form_input checkbox', /"checked"/.test(chk.text), chk.text);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'notes') });
      await mcp.tool('computer', { action: 'type', tabId: tab, text: 'line one\nline two' });
      check('textarea newline', await js(tab, "JSON.stringify(document.getElementById('notes').value)") === '"line one\\nline two"', await js(tab, "JSON.stringify(document.getElementById('notes').value)"));
      await mcp.tool('computer', { action: 'key', tabId: tab, text: 'cmd+a Backspace' });
      check('cmd+a Backspace', await js(tab, "document.getElementById('notes').value.length") === '0');
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'rich note') });
      await mcp.tool('computer', { action: 'type', tabId: tab, text: 'Hello rich text' });
      check('contenteditable', await js(tab, "document.getElementById('rich').innerText.trim()") === 'Hello rich text', await js(tab, "document.getElementById('rich').innerText"));
    });

    await section('look and click', async () => {
      const shot = await mcp.tool('computer', { action: 'screenshot', tabId: tab });
      check('screenshot of a real page', shot.images.length === 1 && shot.images[0].data.length > 8000, shot.text);
      save(shot, 'form.jpg');
      console.log(`      (${shot.text}; ${shot.ms} ms)`);
      const where = await mcp.tool('find', { tabId: tab, query: 'count clicks' });
      const pt = pointOf(where);
      const click = await mcp.tool('computer', { action: 'left_click', tabId: tab, coordinate: pt });
      const out = await js(tab, "document.getElementById('out').textContent");
      const m = /counter=1 trusted=(true|false) at=(\d+),(\d+)/.exec(out);
      check('click by screenshot coordinate lands on the button', /Clicked button "Count clicks"/.test(click.text) && m, click.text + '\n' + out);
      // With --real-clicks the page must have seen a genuine click; without it, a simulated one.
      check(REAL_CLICKS ? 'and the page saw a real click' : 'and the page saw a simulated click', m && m[1] === String(REAL_CLICKS), out);
      const zoom = await mcp.tool('computer', { action: 'zoom', tabId: tab, region: [0, 0, 400, 200] });
      check('zoom', zoom.images.length === 1, zoom.text);
      save(zoom, 'zoom.png');
    });

    await section('dialogs console network', async () => {
      const ask = await findRef(tab, 'delete everything');
      const first = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: ask });
      check('confirm() answered Cancel and reported', /answered "Cancel" automatically/.test(first.text), first.text);
      await mcp.tool('browser_dialogs', { tabId: tab, action: 'accept_next' });
      const second = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: ask });
      check('armed confirm answers OK', /Answered OK/.test(second.text), second.text);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'write to console') });
      const con = await mcp.tool('read_console_messages', { tabId: tab });
      check('console capture', /hello from the page/.test(con.text) && /something broke/.test(con.text), con.text);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'call the api') });
      await sleep(500);
      const net = await mcp.tool('read_network_requests', { tabId: tab, urlPattern: '/api/echo' });
      check('network capture', /\/api\/echo\?x=1/.test(net.text) && /200/.test(net.text), net.text);
    });

    await section('javascript', async () => {
      check('page world', await js(tab, 'window.pageSecretGlobal') === 'visible-only-in-page-world', await js(tab, 'window.pageSecretGlobal'));
      const awaited = await mcp.tool('javascript_tool', { action: 'javascript_exec', tabId: tab, text: 'await fetch("/api/echo").then((r) => r.json())' });
      check('top-level await', /"ok": true/.test(awaited.text), awaited.text);
    });

    await section('files', async () => {
      const file = path.join(OUT, 'cis-upload.txt');
      fs.writeFileSync(file, 'hello from the test file');
      const up = await mcp.tool('file_upload', { tabId: tab, ref: await findRef(tab, 'attachment'), paths: [file] });
      await sleep(300);
      check('file_upload', !up.isError && /file=cis-upload\.txt size=24/.test(await js(tab, "document.getElementById('out').textContent")), up.text);
    });

    await section('navigation', async () => {
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'full name') });
      const enter = await mcp.tool('computer', { action: 'key', tabId: tab, text: 'Enter' });
      check('Enter submits the form', /navigated to .*submitted\.html/.test(enter.text), enter.text);
      const back = await mcp.tool('navigate', { tabId: tab, url: 'back' });
      check('back', /form\.html/.test(back.text), back.text);
      const fwd = await mcp.tool('navigate', { tabId: tab, url: 'forward' });
      check('forward', /submitted\.html/.test(fwd.text), fwd.text);
      await mcp.tool('navigate', { tabId: tab, url: U('/form.html') });
      const link = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'opens elsewhere') });
      const m = /new tab: tab (\d+) is now/.exec(link.text);
      check('target=_blank link opens a tab in scope', !!m, link.text);
      if (m) mine.push(Number(m[1]));
    });

    await section('scroll and components', async () => {
      const other = mine[1] != null ? mine[1] : tab;
      if (other === tab) await mcp.tool('navigate', { tabId: tab, url: U('/long.html?from=blank') });
      const down = await mcp.tool('computer', { action: 'scroll', tabId: other, coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 5 });
      check('scroll', /down by 500 px/.test(down.text), down.text);
      const shot = await mcp.tool('computer', { action: 'screenshot', tabId: other });
      check('screenshot of the second tab (after switching)', shot.images.length === 1, shot.text);
      save(shot, 'long.jpg');
      await mcp.tool('navigate', { tabId: other, url: U('/components.html') });
      const page = await mcp.tool('read_page', { tabId: other });
      check('shadow root and frame are readable', /button "Shadow button"/.test(page.text) && /button "Frame button"/.test(page.text), page.text);
      await mcp.tool('computer', { action: 'left_click', tabId: other, ref: await findRef(other, 'shadow button') });
      await mcp.tool('computer', { action: 'left_click', tabId: other, coordinate: pointOf(await mcp.tool('find', { tabId: other, query: 'frame button' })) });
      const out = await js(other, "document.getElementById('out').textContent");
      check('clicks inside shadow root and frame', /shadow clicked/.test(out) && /frame clicked/.test(out), out);
      const from = pointOf(await mcp.tool('find', { tabId: other, query: 'drag me' }));
      const to = pointOf(await mcp.tool('find', { tabId: other, query: 'drop zone' }));
      const drag = await mcp.tool('computer', { action: 'left_click_drag', tabId: other, start_coordinate: from, coordinate: to });
      check('drag and drop', /dropped the draggable/.test(await js(other, "document.getElementById('out').textContent")), drag.text);
      const csp = await mcp.tool('navigate', { tabId: other, url: U('/csp.html') });
      const strict = await mcp.tool('javascript_tool', { action: 'javascript_exec', tabId: other, text: 'document.title + " / " + typeof window.strictGlobal' });
      check('strict CSP: js falls back to the isolated world', /Strict CSP page \/ undefined/.test(strict.text) && /isolated world/.test(strict.text), csp.text + '\n' + strict.text);
    });

    // Times only, no pass or fail: this suite often runs while the Mac is busy. Safari can hold
    // back the extension's own timers, which used to stretch every one of these (shortWait in
    // background.js is the answer to that).
    await section('how quickly actions answer', async () => {
      const times = { scroll: [], hover: [], click: [] };
      await mcp.tool('navigate', { tabId: tab, url: U('/long.html') });
      for (let i = 0; i < 4; i++) times.scroll.push((await mcp.tool('computer', { action: 'scroll', tabId: tab, coordinate: [400, 300], scroll_direction: i % 2 ? 'up' : 'down', scroll_amount: 1 })).ms);
      for (let i = 0; i < 4; i++) times.hover.push((await mcp.tool('computer', { action: 'hover', tabId: tab, coordinate: [300 + i * 20, 200] })).ms);
      await mcp.tool('navigate', { tabId: tab, url: U('/slow.html') });
      for (let i = 0; i < 4; i++) times.click.push((await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Plain button' })).ms);
      console.log(`      scroll ${times.scroll.join(', ')} ms; hover ${times.hover.join(', ')} ms; click ${times.click.join(', ')} ms`);
    });

    // The lines that say what an action changed, in real Safari (the harness checks every kind).
    await section('what changed after an action', async () => {
      await mcp.tool('navigate', { tabId: tab, url: U('/changes.html') });
      const opened = await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Open dialog' });
      check('a dialog that opens is named, with references to its controls', /A dialog opened: "Sign in", with textbox "Email" \[ref_\d+\], button "Continue" \[ref_\d+\]/.test(opened.text), opened.text);
      const saved = await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Save' });
      check('what the page announces is said', /The page announced: "Saved"/.test(saved.text), saved.text);
      const nothing = await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Do nothing' });
      check('a click that changes nothing claims nothing', !/What changed|Nothing on the page changed/.test(nothing.text), nothing.text);
    });

    // Typing as a keyboard does, in real Safari, where macOS corrects spelling as people type.
    await section('typing into editors like X\'s', async () => {
      const line = 'someone ported my app to iphone and i found out';
      await mcp.tool('navigate', { tabId: tab, url: U('/reactish.html') });
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Post text' });
      await mcp.tool('computer', { action: 'type', tabId: tab, text: line });
      await sleep(300);
      const got = JSON.parse(await js(tab, "JSON.stringify({ text: window.__draftish.text, crashed: window.__draftish.crashed, shown: document.getElementById('draftish').textContent })"));
      check('typed text comes out once and exactly as typed (no autocorrect: "iphone", "i")', got.text === line && got.shown === line && !got.crashed, JSON.stringify(got));
      const rich = refOf(await mcp.tool('find', { tabId: tab, query: 'Rich text editor' }));
      await mcp.tool('form_input', { tabId: tab, ref: rich, value: 'First paragraph.\n\nSecond paragraph,\nits second line.' });
      const paras = await js(tab, "JSON.stringify(Array.from(document.querySelectorAll('#rich p'), (p) => p.innerText))");
      // A blank line is one more Return, an empty paragraph, as a keyboard makes it (since PR 41: Threads lost the gap).
      check('form_input into a rich editor keeps the paragraphs, the blank line and line breaks', paras === JSON.stringify(['First paragraph.', '\n', 'Second paragraph,\nits second line.']), paras);
      // A drawn checkbox that wants a whole press, like Google Forms' (7 Dec 2026).
      const ticked = await mcp.tool('form_input', { tabId: tab, ref: await findRef(tab, 'Remote OK'), value: true });
      const boxState = await js(tab, "document.getElementById('gbox').getAttribute('aria-checked')");
      check('form_input ticks a drawn checkbox like Google Forms\'', !ticked.isError && boxState === 'true', `${ticked.text} | ${boxState}`);
      await mcp.tool('navigate', { tabId: tab, url: U('/draft.html') });
      await sleep(1500);
      if (!/true/.test(await js(tab, 'String(window.__draft.loaded)'))) { console.log('      the real Draft.js did not load from unpkg.com: not checked'); return; }
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Draft post text' });
      await mcp.tool('computer', { action: 'type', tabId: tab, text: line });
      await sleep(400);
      const draft = JSON.parse(await js(tab, "JSON.stringify({ text: window.__draft.text, shown: (document.querySelector('.public-DraftEditor-content') || {}).innerText || '' })"));
      check('the real Draft.js (X\'s post box) gets the text once, exactly', draft.text === line && draft.shown.trim() === line, JSON.stringify(draft));
      // TikTok's caption box (Draft.js) starts with the video's file name in it (7 Dec 2026).
      const draftState = async () => JSON.parse(await js(tab, "JSON.stringify({ text: window.__draft.text, shown: ((document.querySelector('.public-DraftEditor-content') || {}).innerText || '').trim() })"));
      const caption = 'close the frame, then the light goes out in the hall and the door creaks open #shortfilm #horror #fyp';
      await mcp.tool('navigate', { tabId: tab, url: U('/draft.html?text=my-video-final') });
      await sleep(1500);
      const draftBox = await findRef(tab, 'Draft post text');
      await mcp.tool('form_input', { tabId: tab, ref: draftBox, value: caption });
      await sleep(400);
      let st = await draftState();
      check('form_input replaces the text already in a Draft.js editor (TikTok\'s caption)', st.text === caption && st.shown === caption, JSON.stringify(st));
      await mcp.tool('form_input', { tabId: tab, ref: await findRef(tab, 'Draft post text'), value: '' });
      await sleep(400);
      st = await draftState();
      check('form_input "" empties a Draft.js editor\'s own text, not only what it shows', st.text === '' && st.shown === '', JSON.stringify(st));
      await mcp.tool('navigate', { tabId: tab, url: U('/draft.html?text=my-video-final') });
      await sleep(1500);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Draft post text' });
      await mcp.tool('computer', { action: 'key', tabId: tab, text: 'cmd+a' });
      await mcp.tool('computer', { action: 'key', tabId: tab, text: 'Backspace' });
      await sleep(300);
      st = await draftState();
      check('cmd+a then Backspace empties a Draft.js editor', st.text === '', JSON.stringify(st));
      const typed = await mcp.tool('computer', { action: 'type', tabId: tab, text: caption });
      await sleep(400);
      st = await draftState();
      check('a long caption typed into a Draft.js editor comes out whole', st.text === caption && !/blocked or ignored/.test(typed.text), JSON.stringify(st) + ' ' + typed.text);
    });

    // What the page's own requests returned, in real Safari (the harness checks the rest).
    await section('what the page\'s requests returned', async () => {
      await mcp.tool('navigate', { tabId: tab, url: U('/network.html') });
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Fetch data' });
      await sleep(300);
      const data = await mcp.tool('read_network_requests', { tabId: tab, bodies: true, urlPattern: '/api/data' });
      check('what a request returned is shown, with secrets hidden', /got: .*"name":"Ada"/.test(data.text) && /"token":"\[hidden\]"/.test(data.text) && !/eyJhbGciOiJIUzI1NiJ9/.test(data.text), data.text);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Stop a slow reply' });
      let said = '';
      for (let i = 0; i < 25 && !/stopped/.test(said); i++) { await sleep(200); said = String(await js(tab, "document.getElementById('out').textContent")); }
      check('the page stops a reply that never ends at once, with Claufari listening', /slow reply stopped in \d+ ms/.test(said) && Number(said.match(/(\d+) ms/)[1]) < 300, said);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Stop a slow reply late' });
      said = '';
      for (let i = 0; i < 25 && !/late reply stopped/.test(said); i++) { await sleep(200); said = String(await js(tab, "document.getElementById('out').textContent")); }
      check('... and one it began reading late, within the time a copy is read', /late reply stopped in \d+ ms/.test(said) && Number(said.match(/(\d+) ms/)[1]) < 2300, said);
      await mcp.tool('computer', { action: 'left_click', tabId: tab, target: 'Get declined' });
      await sleep(500);
      const declined = await mcp.tool('read_network_requests', { tabId: tab, bodies: true, urlPattern: '/api/declined' });
      check('a reply the page never read is recorded, with the card number in it hidden', /got: \{"error":"card declined","card":"\[hidden\]"\}/.test(declined.text), declined.text);
      await mcp.tool('navigate', { tabId: tab, url: U('/network.html?auto=1') });
      await sleep(400);
      const atLoad = await mcp.tool('read_network_requests', { tabId: tab, bodies: true, urlPattern: '/api/data' });
      check('a request the page made while it was loading is shown', /got: .*"name":"Ada"/.test(atLoad.text), atLoad.text);
    });

    // Measured more than judged: does the early start end after its few seconds? In the WebKit
    // test rig a registered script keeps running after it is unregistered (2026-11-28).
    await section('how long the early start lasts', async () => {
      await sleep(6000); // let the last action's early start end, so the next one registers afresh
      await mcp.tool('navigate', { tabId: tab, url: U('/early.html') });
      const armed = await js(tab, 'String(window.__early)');
      check('the early start is in a page Claude opens, before the page\'s own scripts', /object/.test(armed), armed);
      const trace = (await mcp.tool('safari_status', { trace: true })).text;
      const registered = trace.split('\n').filter((l) => /early-registered/.test(l)).pop() || '';
      const excludes = Number((registered.match(/"excludes":(\d+)/) || [])[1] || 0);
      check('Safari takes the early start with the never-list left out', excludes > 0, registered || 'no early-registered event in the trace');
      await mcp.tool('navigate', { tabId: tab, url: U('/later.html?wait=8000') });
      await sleep(11000);
      const after = await js(tab, 'location.pathname + " " + String(window.__early)');
      console.log(`      a page that loaded 8 s after Claude's last action had the early start: ${/object/.test(after) ? 'yes (it stays registered)' : 'no (it ended as designed)'} [${after}]`);
    });

    await section('stays alive in the background', async () => {
      await mcp.tool('navigate', { tabId: tab, url: U('/clock.html') });
      await sleep(3000);
      const report = JSON.parse(await js(tab, 'clockReport()'));
      console.log('      ' + JSON.stringify(report).slice(0, 600));
      const count = (s) => Number((/^(\d+) fires/.exec(s) || [0, 0])[1]);
      const really = await js(tab, 'window.__cisHook && window.__cisHook.keepAlive ? String(window.__cisHook.keepAlive.hidden()) : "no hook"');
      console.log('      window really hidden from Safari\'s point of view: ' + really);
      check('repeating timers keep firing (100 ms interval, 3 s)', count(report.interval100) >= 20, report.interval100);
      check('animation frames keep coming', count(report.raf) >= 20, report.raf);
      check('page believes it is visible', report.visibility === 'visible', report.visibility);
      const fade = await mcp.tool('javascript_tool', { action: 'javascript_exec', tabId: tab, text: `
        const box = document.createElement('div');
        box.style.cssText = 'width:10px;height:10px;opacity:0;transition:opacity 300ms';
        document.body.prepend(box);
        let ended = 0; box.addEventListener('transitionend', () => ended++);
        void box.offsetWidth; box.style.opacity = '1';
        await new Promise((r) => setTimeout(r, 900));
        JSON.stringify({ opacity: getComputedStyle(box).opacity, ended })` });
      check('a fade-in completes and reports its end', /"opacity":"1","ended":1/.test(fade.text), fade.text);
    });

    await section('alive', async () => {
      await mcp.tool('navigate', { tabId: tab, url: U('/alive.html') });
      await sleep(2000);
      console.log('      after 2 s idle:        ' + await js(tab, 'aliveReport()'));
      await mcp.tool('computer', { action: 'scroll', tabId: tab, coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 10 });
      await mcp.tool('computer', { action: 'scroll', tabId: tab, coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 10 });
      await mcp.tool('computer', { action: 'scroll', tabId: tab, coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 10 });
      await sleep(1500);
      console.log('      after scrolling down:  ' + await js(tab, 'aliveReport()'));
      await mcp.tool('computer', { action: 'screenshot', tabId: tab, scale: 0.2 });
      await sleep(300);
      console.log('      after a screenshot:    ' + await js(tab, 'aliveReport()'));
      check('alive page measured', true);
    });


    await section('frames from other sites', async () => {
      const t = tab;
      await mcp.tool('navigate', { tabId: t, url: U('/outer.html') });
      await sleep(400);
      const page = await mcp.tool('read_page', { tabId: t });
      check('read_page fills in a frame from another site', /iframe "Embedded widget" \[ref_\d+\]/.test(page.text) && /\n\s+textbox "Coupon code" \[ref_1\d{6}\]/.test(page.text) && /button "Apply coupon" \[ref_1\d{6}\]/.test(page.text) && !/cis-frame/.test(page.text), page.text);
      const inter = await mcp.tool('read_page', { tabId: t, filter: 'interactive' });
      check('the interactive listing includes the frame\'s controls', /button "Apply coupon" \[ref_1\d{6}\]/.test(inter.text) && /textbox "Outer field" \[ref_\d{1,5}\]/.test(inter.text), inter.text);
      const found = await mcp.tool('find', { tabId: t, query: 'coupon code' });
      check('find looks inside the frame', /ref_1\d{6}: textbox "Coupon code".*\(in an embedded frame\)/.test(found.text), found.text);
      const click = await mcp.tool('computer', { action: 'left_click', tabId: t, ref: refOf(found) });
      check('click by ref inside the frame', !click.isError && /Clicked textbox "Coupon code"/.test(click.text), click.text);
      const typed = await mcp.tool('computer', { action: 'type', tabId: t, text: 'SAVE10' });
      check('typing goes to the frame that has the focus', /The field now reads: "SAVE10"/.test(typed.text) && /code=SAVE10 [Tu]/.test(await js(tab, "document.getElementById('out').textContent")), typed.text + '\n' + await js(tab, "document.getElementById('out').textContent"));
      const apply = await mcp.tool('find', { tabId: t, query: 'apply coupon' });
      const pt = pointOf(apply);
      const byPoint = await mcp.tool('computer', { action: 'left_click', tabId: t, coordinate: pt });
      const said = await js(tab, "document.getElementById('out').textContent");
      check('click by coordinate lands inside the frame', /Clicked button "Apply coupon" at \(\d+, \d+\)/.test(byPoint.text) && /apply clicked code=SAVE10/.test(said), byPoint.text + '\n' + said);
      const back = /at \((\d+), (\d+)\)/.exec(byPoint.text);
      check('the reported position is in top-page pixels', back && Math.abs(Number(back[1]) - pt[0]) <= 2 && Math.abs(Number(back[2]) - pt[1]) <= 2, byPoint.text + ' vs ' + pt);
      const size = await mcp.tool('form_input', { tabId: t, ref: refOf(await mcp.tool('find', { tabId: t, query: 'size' })), value: 'Large' });
      const gift = await mcp.tool('form_input', { tabId: t, ref: refOf(await mcp.tool('find', { tabId: t, query: 'gift wrap' })), value: true });
      const said2 = await js(tab, "document.getElementById('out').textContent");
      check('form_input inside the frame', /size=Large/.test(said2) && /gift=true/.test(said2), size.text + gift.text + said2);
      await mcp.tool('computer', { action: 'left_click', tabId: t, ref: refOf(found) });
      const keys = await mcp.tool('computer', { action: 'key', tabId: t, text: 'cmd+a Backspace' });
      check('key presses reach the frame', !keys.isError && /key Backspace/.test(await js(tab, "document.getElementById('out').textContent")) && /code= /.test(await js(tab, "document.getElementById('out').textContent")), keys.text + await js(tab, "document.getElementById('out').textContent"));
      await mcp.tool('computer', { action: 'left_click', tabId: t, ref: refOf(await mcp.tool('find', { tabId: t, query: 'outer field' })) });
      await mcp.tool('computer', { action: 'type', tabId: t, text: 'top level' });
      check('focus comes back to the top page', await js(tab, "document.getElementById('outerInput').value") === 'top level', await js(tab, "document.getElementById('outerInput').value"));
      const far = await mcp.tool('computer', { action: 'left_click', tabId: t, ref: refOf(await mcp.tool('find', { tabId: t, query: 'far button' })) });
      check('a ref deep inside the frame is scrolled into view and clicked', !far.isError && /far clicked/.test(await js(tab, "document.getElementById('out').textContent")), far.text);
      const wheel = await mcp.tool('computer', { action: 'scroll', tabId: t, coordinate: pt, scroll_direction: 'up', scroll_amount: 5 });
      check('the wheel scrolls inside the frame', /Scrolled the page up by \d+ px/.test(wheel.text), wheel.text);
      await sleep(900);
      check('timers inside the frame are kept alive too', /inner timer alive/.test(await js(tab, "document.getElementById('out').textContent")), await js(tab, "document.getElementById('out').textContent"));
      const con = await mcp.tool('read_console_messages', { tabId: t, pattern: 'inner frame' });
      check('console output from the frame is captured', /inner frame ready/.test(con.text), con.text);
    });

    if (REAL_CLICKS) await section('real clicks in your Safari', async () => {
      const { execFileSync } = require('child_process');
      // The name of the app in front, e.g. "Claude". Real clicks must never change it.
      const frontApp = () => {
        try {
          const asn = execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim();
          const info = execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'name', asn], { encoding: 'utf8' });
          return (/"([^"]+)"/.exec(info) || [null, info.trim().split('\n')[0]])[1];
        } catch (e) { return 'unknown'; }
      };
      // Checked after every step, so that if Safari comes forward the step that did it is named.
      const moved = [];
      let lastFront = null;
      const watchFront = (step) => { const now = frontApp(); if (lastFront !== null && now !== lastFront) moved.push(`${lastFront} -> ${now} during "${step}"`); lastFront = now; };
      const seen = async () => { try { return JSON.parse(await js(tab, 'JSON.stringify(window.seen.splice(0))')); } catch (e) { return []; } };
      const value = (code) => js(tab, code);
      await mcp.tool('navigate', { tabId: tab, url: U('/slow.html') });
      await sleep(400);
      const before = frontApp();
      lastFront = before;
      console.log(`      (app in front while testing: ${before}. To test with Safari hidden, hide it with Cmd-H and run this again. Please do not click anything while this section runs.)`);

      const plain = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Plain button') });
      const first = await seen();
      console.log('      ' + plain.text.split('\n')[0]);
      watchFront('click on a button');
      if (!check('a click on a button is a real click', /\(real click\)/.test(plain.text), plain.text + '\nIf it says "simulated", run: claufari real-clicks status')) return;
      check('the page received genuine mousedown, mouseup and click, once', ['plain mousedown real', 'plain mouseup real', 'plain click real'].every((x) => first.includes(x)) && first.filter((x) => x === 'plain click real').length === 1 && !first.some((x) => /scripted/.test(x)), JSON.stringify(first));

      const jump = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Jump link') });
      watchFront('click on a link');
      check('a real click on a link is followed', /\(real click\)/.test(jump.text) && (await seen()).includes('jump click real') && (await value('location.hash')) === '#here', jump.text);

      const boxRef = await findRef(tab, 'Notes box');
      const box = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: boxRef });
      const boxSeen = await seen();
      watchFront('click on a text field');
      check('a real click on a text field gives it real focus', /\(real click\)/.test(box.text) && boxSeen.includes('box focus real') && (await value('document.activeElement && document.activeElement.id')) === 'box', box.text + JSON.stringify(boxSeen));
      await mcp.tool('computer', { action: 'type', tabId: tab, text: 'hello there' });
      watchFront('typing');
      check('typing goes into the focused field', (await value("document.getElementById('box').value")) === 'hello there');
      await seen();
      const filled = await mcp.tool('form_input', { tabId: tab, ref: boxRef, value: 'set as a whole' });
      const fillSeen = await seen();
      watchFront('form_input on a text field');
      check('form_input enters text as genuine input', fillSeen.includes('box input real') && !fillSeen.some((x) => /input scripted/.test(x)) && (await value("document.getElementById('box').value")) === 'set as a whole', filled.text + JSON.stringify(fillSeen));

      const choose = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Choose file button') });
      watchFront('click on the Choose file button');
      check('a file picker the page tries to open after a real click is stopped (look: no dialog should be open in Safari)', /\(real click\)/.test(choose.text) && /file picker/.test(choose.text), choose.text);
      check('no marker is left on the page', (await value("String(document.querySelectorAll('[class*=\"cfr-\"]').length)")) === '0');

      // Reddit's post editor takes in an edit only when the editor loses focus. A mouse press on
      // Save does that; Safari's Accessibility press did not, so Save did nothing.
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Draft editor') });
      await mcp.tool('computer', { action: 'type', tabId: tab, text: 'draft text' });
      const save = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Save draft') });
      watchFront('click on Save draft');
      check('a real click on a button takes the focus off the field being edited', /\(real click\)/.test(save.text) && (await value("document.getElementById('out').textContent")) === 'saved: draft text', save.text + ' / ' + (await value("document.getElementById('out').textContent")));
      await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Draft editor') });
      const bold = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Bold') });
      watchFront('click on Bold');
      check('... but not when the page cancels the press, as editor toolbars do', /\(real click\)/.test(bold.text) && (await value("document.getElementById('out').textContent")) === 'bold, editor focused: true', bold.text + ' / ' + (await value("document.getElementById('out').textContent")));

      await mcp.tool('navigate', { tabId: tab, url: U('/outer.html') });
      const inFrame = await mcp.tool('computer', { action: 'left_click', tabId: tab, ref: await findRef(tab, 'Coupon code field') });
      watchFront('click on a field inside a frame');
      const frameTyped = await mcp.tool('computer', { action: 'type', tabId: tab, text: 'SAVE10' });
      const frameKey = await mcp.tool('computer', { action: 'key', tabId: tab, text: 'End' });
      watchFront('typing inside the frame');
      const frameFill = await mcp.tool('form_input', { tabId: tab, ref: await findRef(tab, 'Coupon code field'), value: 'FRESH20' });
      watchFront('form_input inside the frame');
      check('form_input inside the frame enters the text', !frameFill.isError && /FRESH20/.test(frameFill.text), frameFill.text);
      check('a field inside a frame from another site gets a real click and real focus', /\(real click\)/.test(inFrame.text) && /focus: .*Coupon/i.test(frameKey.text), inFrame.text + '\n' + frameTyped.text + '\n' + frameKey.text);

      check('the app in front did not change while clicking', moved.length === 0, moved.join('; ') || 'no change');
      console.log('      (Also worth a look by eye: your pointer did not move, and Safari did not come forward.)');
    });

    await section('resize', async () => {
      const r = await mcp.tool('resize_window', { tabId: tab, width: 1000, height: 760 });
      check('resize_window really changes the viewport', /Resized the window to 1000x760\. The page viewport is now 1000x/.test(r.text), r.text);
      console.log('      ' + r.text);
    });
  } finally {
    if (!process.env.KEEP_TABS) {
      for (const id of mine.reverse()) { try { await mcp.tool('tabs_close', { tabId: id }); } catch (e) { /* already closed */ } }
    }
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} live checks passed` + (failed.length ? `; FAILED: ${failed.map((f) => f.name).join(' | ')}` : ''));
    mcp.proc.kill();
    try { editAllowedSites(false, testHosts); } catch (e) { console.log('could not restore the settings file: ' + e.message); }
    web.server.close();
    process.exit(failed.length ? 1 : 0);
  }
})();
