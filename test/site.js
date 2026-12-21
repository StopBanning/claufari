'use strict';
// A small local website for the end-to-end tests. Every page records what happened to it
// in the DOM (data attributes and #out), so tests can check results independently of the
// tool that produced them.

const http = require('http');
const { makePdf } = require('./pdf-fixture');
const PAPER = makePdf(['First page words', 'Second page words']);

const head = (title, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px/1.5 -apple-system,sans-serif;margin:24px;max-width:760px}label{display:block;margin:10px 0}input,select,textarea,button{font:inherit}
#out{background:#f3f3f3;padding:8px;min-height:1.5em;white-space:pre-wrap}.box{border:1px solid #999;padding:8px;margin:10px 0}</style>${extra}</head>`;

const FORM = `${head('Test form')}<body>
<h1>Test form</h1>
<nav aria-label="Primary"><a href="/long.html">Long page</a> · <a id="blank" href="/long.html?from=blank" target="_blank">Opens elsewhere</a></nav>
<p>Sale price <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(1px,1px,1px,1px)">Price: $9.99</span><span aria-hidden="true">$9<sup>99</sup></span></p>
<div style="position:absolute;left:-9999px;top:-9999px;width:1px;height:1px">Cart</div>
<div style="position:absolute;left:-9999px;top:-9999px;width:1px;height:1px">Test: parked-label</div>
<div style="position:absolute;left:-9999px;top:-9999px;width:1px;height:1px">Sale</div>
<p>Bulk Sales <a href="#cart">Cart</a></p>
<form id="f" action="/submitted.html" method="get">
  <label>Email address <input id="email" name="email" type="email" placeholder="you@example.com"></label>
  <label>Full name <input id="name" name="name" type="text"></label>
  <label>Password <input id="pw" name="pw" type="password" value="hunter2-secret"></label>
  <label>Plan <select id="plan" name="plan"><option value="">Choose…</option><option value="free">Free</option><option value="pro">Pro plan</option><option value="team">Team</option></select></label>
  <label><input id="agree" name="agree" type="checkbox"> I agree to the terms</label>
  <label><input type="radio" name="size" value="s"> Small</label>
  <label><input type="radio" name="size" value="l"> Large</label>
  <label>Quantity <input id="qty" name="qty" type="number" min="0" max="99"></label>
  <label>Notes <textarea id="notes" name="notes" rows="3" cols="40"></textarea></label>
  <div id="rich" class="box" contenteditable="true" role="textbox" aria-label="Rich note"></div>
  <label>Attachment <input id="file" name="file" type="file"></label>
  <button id="send" type="submit">Send form</button>
</form>
<p><button id="counter" type="button">Count clicks</button> <button id="ask" type="button">Delete everything</button>
<button id="logger" type="button">Write to console</button> <button id="fetcher" type="button">Call the API</button>
<span id="divbtn" style="cursor:pointer;border:1px solid #555;padding:2px 8px">Styled span button</span></p>
<pre id="out"></pre>
<script>
  window.pageSecretGlobal = 'visible-only-in-page-world';
  var out = document.getElementById('out');
  var events = [];
  function note(s) { events.push(s); out.textContent = events.join('\\n'); document.documentElement.setAttribute('data-events', events.join('|')); }
  var clicks = 0;
  document.getElementById('counter').addEventListener('click', function (e) { clicks++; note('counter=' + clicks + ' trusted=' + e.isTrusted + ' at=' + Math.round(e.clientX) + ',' + Math.round(e.clientY)); });
  document.getElementById('divbtn').addEventListener('click', function () { note('divbtn clicked'); });
  document.getElementById('ask').addEventListener('click', function () { note(confirm('Really delete everything?') ? 'deleted' : 'kept'); });
  document.getElementById('logger').addEventListener('click', function () { console.log('hello from the page', { n: 42 }); console.warn('careful now'); console.error('something broke'); note('logged'); });
  document.getElementById('fetcher').addEventListener('click', function () { fetch('/api/echo?x=1').then(function (r) { return r.json(); }).then(function (j) { note('api=' + j.ok); }); });
  ['email', 'name', 'notes', 'rich', 'qty'].forEach(function (id) {
    var el = document.getElementById(id);
    el.addEventListener('input', function (e) { document.documentElement.setAttribute('data-input-' + id, (e.isTrusted ? 'T' : 'u') + ':' + (e.inputType || '')); });
    el.addEventListener('keydown', function (e) { document.documentElement.setAttribute('data-key-' + id, e.key + '/' + e.code + '/' + e.keyCode); });
  });
  document.getElementById('plan').addEventListener('change', function (e) { note('plan=' + e.target.value); });
  document.getElementById('agree').addEventListener('change', function (e) { note('agree=' + e.target.checked); });
  document.getElementById('file').addEventListener('change', function (e) {
    var f = e.target.files[0];
    if (!f) return;
    f.text().then(function (t) { note('file=' + f.name + ' size=' + f.size + ' type=' + f.type + ' text=' + t.slice(0, 40)); });
  });
  document.getElementById('f').addEventListener('submit', function () { sessionStorage.setItem('submitted', 'yes'); });
</script></body></html>`;

const LONG = `${head('Long page')}<body>
<h1>Long page</h1>
<p><a id="home" href="/form.html">Back to the form</a></p>
<div id="inner" class="box" style="height:160px;overflow:auto"><div style="height:900px">Inner scroller<br><button id="deep" type="button" style="margin-top:700px">Deep inside</button></div></div>
${Array.from({ length: 60 }, (_, i) => `<p id="p${i}">Paragraph ${i}: the quick brown fox jumps over the lazy dog.</p>`).join('\n')}
<button id="bottom" type="button">Bottom button</button>
<pre id="out"></pre>
<script>
  document.getElementById('bottom').addEventListener('click', function () { document.getElementById('out').textContent = 'bottom clicked'; });
  document.getElementById('deep').addEventListener('click', function () { document.documentElement.setAttribute('data-deep', 'clicked'); });
</script></body></html>`;

const CSP = `${head('Strict CSP page')}<body><h1>Strict page</h1><p id="msg">Inline scripts and eval are forbidden here.</p>
<button id="b" type="button">Strict button</button><script src="/csp.js"></script></body></html>`;
const CSP_JS = `window.strictGlobal = 'page-world-only'; document.getElementById('b').addEventListener('click', function () { document.getElementById('msg').textContent = 'strict button clicked'; });`;

const COMPONENTS = `${head('Components')}<body><h1>Components</h1>
<fancy-card></fancy-card>
<iframe id="inner" title="Inner frame" src="/frame.html" width="420" height="140"></iframe>
<div id="drop" class="box" style="height:60px">Drop zone</div>
<div id="drag" class="box" draggable="true" style="width:120px">Drag me</div>
<div id="hover" class="box" style="width:160px">Hover target</div>
<input id="keys" type="text" aria-label="Key recorder">
<pre id="out"></pre>
<script>
  var out = document.getElementById('out');
  function note(s) { out.textContent += s + '\\n'; }
  customElements.define('fancy-card', class extends HTMLElement {
    constructor() { super(); var r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<p>Inside the shadow root</p><button id="sb" type="button">Shadow button</button>'; r.getElementById('sb').addEventListener('click', function () { note('shadow clicked'); }); }
  });
  var drop = document.getElementById('drop');
  drop.addEventListener('dragover', function (e) { e.preventDefault(); });
  drop.addEventListener('drop', function (e) { e.preventDefault(); var f = e.dataTransfer.files[0]; note(f ? 'dropped file ' + f.name : 'dropped ' + e.dataTransfer.getData('text/plain')); });
  document.getElementById('drag').addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', 'the draggable'); });
  document.getElementById('hover').addEventListener('mouseenter', function () { note('hover entered'); });
  document.getElementById('keys').addEventListener('keydown', function (e) { note('key ' + e.key + ' code=' + e.code + ' keyCode=' + e.keyCode + ' meta=' + e.metaKey + ' shift=' + e.shiftKey); });
</script></body></html>`;

const DOCS = `${head('Docs')}<body><main><h1>flatten()</h1>
<p>A long introduction so that the main region is what get_page_text reads. It goes on for a while, describing what the method does, why anyone would want it, and the many ways it can be called in ordinary code.</p>
<nav><p>In this article</p><ul><li>Try it</li><li>Syntax</li><li>Examples</li></ul><empty-ad></empty-ad></nav>
<h2>Try it</h2>
<code-sample data-gutter="1" data-code="const demo = flatten([[1], [2]]);|console.log(demo);|// [1, 2]"></code-sample>
<h2>Syntax</h2>
<code-sample data-code="flatten()|flatten(depth)"></code-sample>
<h2>Examples</h2>
<p>Nested lists become one list:</p>
<code-sample data-code="const a = [1, [2, 3]];|console.log(a.flatten());"></code-sample>
<p>Prints <b>a</b>rray items:</p>
<code-sample data-code="1|2|3"></code-sample>
<p>The end of the examples, with enough text after them to be sure nothing is cut or moved out of place in what get_page_text gives back.</p>
<hidden-sample style="display:none" data-code="never shown"></hidden-sample>
<search-box></search-box>
<div><input type="search" id="built-search" aria-label="Search the built docs"><div id="built-holder"></div></div>
<div><input type="search" id="light-search" aria-label="Search the plain docs"><ul id="light-list"></ul></div>
</main>
<script>
  for (const name of ['code-sample', 'hidden-sample']) customElements.define(name, class extends HTMLElement {
    connectedCallback() {
      const r = this.attachShadow({ mode: 'open' }); const lines = this.dataset.code.split('|');
      const pre = document.createElement('pre'); pre.textContent = lines.join(String.fromCharCode(10));
      r.append(Object.assign(document.createElement('style'), { textContent: 'pre { color: teal }' }));
      if (this.dataset.gutter) { const g = document.createElement('div'); for (let i = 1; i <= lines.length; i++) g.append(Object.assign(document.createElement('div'), { textContent: String(i) })); r.append(g); }
      r.append(pre);
    }
  });
  document.getElementById('light-search').addEventListener('input', (e) => {
    const ul = document.getElementById('light-list'); const q = e.target.value;
    ul.innerHTML = ''; for (const w of ['fold()', 'forEach()']) if (q && w.startsWith(q)) { const li = document.createElement('li'); li.innerHTML = '<a href="#' + w + '">' + w + ' page</a>'; ul.append(li); }
  });
  document.getElementById('built-search').addEventListener('input', (e) => {
    const holder = document.getElementById('built-holder'); let ul = holder.querySelector('ul');
    const make = (w) => { const li = document.createElement('li'); li.innerHTML = '<a href="#' + w + '">' + w + ' entry</a>'; return li; };
    if (!ul) { ul = document.createElement('ul'); for (const w of ['map()', 'max()']) ul.append(make(w)); holder.append(ul); return; }
    for (const li of Array.from(ul.children)) li.remove();
    for (const w of ['map()', 'max()']) ul.append(make(w));
  });
  customElements.define('search-box', class extends HTMLElement {
    connectedCallback() {
      const r = this.attachShadow({ mode: 'open' });
      r.innerHTML = '<input type="search" aria-label="Search the docs"><ul role="listbox" aria-label="Suggestions"></ul>';
      const ul = r.querySelector('ul');
      r.querySelector('input').addEventListener('input', (e) => {
        const q = e.target.value;
        setTimeout(() => { ul.innerHTML = ''; for (const w of ['flatten()', 'flatMap()']) if (q && w.startsWith(q)) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.innerHTML = '<a href="#' + w + '">' + w + ' reference</a>'; ul.append(li); } }, 0);
      });
    }
  });
  customElements.define('empty-ad', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).append(Object.assign(document.createElement('div'), { style: 'width:10px;height:10px' })); } });
</script></body></html>`;
const FRAME = `${head('Frame')}<body style="margin:8px"><p>Text inside the frame</p><button id="fb" type="button">Frame button</button>
<script>document.getElementById('fb').addEventListener('click', function () { parent.document.getElementById('out').textContent += 'frame clicked\\n'; });</script></body></html>`;

const ALIVE = `${head('Alive?')}<body><h1>Is this page alive?</h1>
<p id="facts"></p>
<div style="height:3000px">spacer</div>
<div id="lazy" class="box">lazy block</div>
<img id="lazyimg" loading="lazy" src="/pixel.png?lazy" width="20" height="20" alt="lazy image">
<script>
  var t0 = performance.now();
  var counts = { timer: 0, raf: 0, io: 0, imgLoaded: false, message: 0 };
  setInterval(function () { counts.timer++; }, 100);
  (function loop() { counts.raf++; requestAnimationFrame(loop); })();
  new IntersectionObserver(function (entries) { entries.forEach(function (e) { if (e.isIntersecting) counts.io++; }); }).observe(document.getElementById('lazy'));
  document.getElementById('lazyimg').addEventListener('load', function () { counts.imgLoaded = true; });
  var ch = new MessageChannel(); ch.port1.onmessage = function () { counts.message++; if (counts.message < 100000) ch.port2.postMessage(1); }; ch.port2.postMessage(1);
  window.aliveReport = function () { return JSON.stringify({ seconds: Math.round((performance.now() - t0) / 100) / 10, timer: counts.timer, raf: counts.raf, io: counts.io, imgLoaded: counts.imgLoaded, visibility: document.visibilityState, focus: document.hasFocus(), scrollY: Math.round(scrollY) }); };
</script></body></html>`;

// Records WHEN things fire, to measure how Safari throttles a page it considers hidden.
const CLOCK = `${head('Clock')}<body><h1>Clock</h1><input id="q" type="text" aria-label="Search box"><pre id="out"></pre>
<script>
  var t0 = performance.now();
  var rel = function () { return Math.round(performance.now() - t0); };
  var fires = { interval100: [], timeout0: [], raf: [], message: 0, micro: 0, worker: [], debounce: [] };
  setInterval(function () { if (fires.interval100.length < 400) fires.interval100.push(rel()); }, 100);
  (function z() { if (fires.timeout0.length < 400) fires.timeout0.push(rel()); setTimeout(z, 0); })();
  (function r() { if (fires.raf.length < 400) fires.raf.push(rel()); requestAnimationFrame(r); })();
  var ch = new MessageChannel(); var mcStart = performance.now();
  ch.port1.onmessage = function () { fires.message++; if (performance.now() - mcStart < 600000 && fires.message % 50 === 0) { setTimeout(function () { ch.port2.postMessage(1); }, 0); } else ch.port2.postMessage(1); };
  try {
    var blob = new Blob(['setInterval(function(){ postMessage(1); }, 100);'], { type: 'text/javascript' });
    var w = new Worker(URL.createObjectURL(blob));
    w.onmessage = function () { if (fires.worker.length < 400) fires.worker.push(rel()); };
  } catch (e) { fires.workerError = String(e); }
  var timer = null;
  document.getElementById('q').addEventListener('input', function () {
    var typedAt = rel();
    clearTimeout(timer);
    timer = setTimeout(function () { fires.debounce.push([typedAt, rel()]); document.getElementById('out').textContent = 'debounced search for ' + document.getElementById('q').value; }, 300);
  });
  window.clockReport = function () {
    var summarize = function (a) { if (!a.length) return 'none'; var last = a[a.length - 1]; var inFirst = a.filter(function (x) { return x < 1000; }).length; var gaps = []; for (var i = Math.max(1, a.length - 6); i < a.length; i++) gaps.push(a[i] - a[i - 1]); return a.length + ' fires (first second: ' + inFirst + '), last at ' + last + ' ms, recent gaps ' + JSON.stringify(gaps); };
    return JSON.stringify({ now: rel(), visibility: document.visibilityState, interval100: summarize(fires.interval100), timeout0: summarize(fires.timeout0), raf: summarize(fires.raf), worker100: fires.workerError || summarize(fires.worker), messages: fires.message, debounce: fires.debounce }, null, 1);
  };
</script></body></html>`;

// A one-pixel PNG of one colour, stretched on the page to make a block easy to find in a picture.
function solidPng(r, g, b) {
  const zlib = require('zlib');
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, r, g, b]))), chunk('IEND', Buffer.alloc(0))]);
}
const DARK_GREEN = solidPng(0, 64, 0);

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const SUBMITTED = `${head('Submitted')}<body><h1>Form received</h1><pre id="query"></pre><script>document.getElementById('query').textContent = location.search;</script></body></html>`;

// A page on ANOTHER origin (a second port), embedded by /outer.html. It tells its parent
// what happened to it, so tests can check the result without reaching into the frame.
const INNER = `${head('Inner widget')}<body style="margin:8px"><h2>Inner widget</h2>
<label>Coupon code <input id="code" type="text"></label>
<label>Size <select id="size"><option>Small</option><option>Medium</option><option>Large</option></select></label>
<label><input id="gift" type="checkbox"> Gift wrap</label>
<button id="apply" type="button">Apply coupon</button>
<p style="margin-top:420px"><button id="far" type="button">Far button</button></p>
<script>
  function tell(s) { parent.postMessage({ innerSays: s }, '*'); }
  var code = document.getElementById('code');
  code.addEventListener('input', function (e) { tell('code=' + code.value + ' ' + (e.isTrusted ? 'T' : 'u')); });
  code.addEventListener('keydown', function (e) { if (e.key.length > 1) tell('key ' + e.key); });
  document.getElementById('size').addEventListener('change', function (e) { tell('size=' + e.target.value); });
  document.getElementById('gift').addEventListener('change', function (e) { tell('gift=' + e.target.checked); });
  document.getElementById('apply').addEventListener('click', function (e) { tell('apply clicked code=' + code.value + ' at=' + Math.round(e.clientX) + ',' + Math.round(e.clientY)); });
  document.getElementById('far').addEventListener('click', function () { tell('far clicked'); });
  var ticks = 0; setInterval(function () { ticks++; if (ticks === 15) tell('inner timer alive'); }, 100);
  console.log('inner frame ready');
</script></body></html>`;

// The shapes that tripped Claufari on public practice sites (28 Nov 2026): a control under a
// heading with the same words, checkboxes without labels, several images with one name,
// columns to drag, and text inside a frame.
const PRACTICE = `${head('Practice')}<body>
<h3>Dropdown List</h3>
<select id="dropdown"><option value="" disabled selected>Please select an option</option><option value="1">Option 1</option><option value="2">Option 2</option></select>
<h3>Checkboxes</h3>
<form id="checkboxes"><input type="checkbox"> checkbox 1<br><input type="checkbox" checked> checkbox 2</form>
<h3>People</h3>
<div>${[1, 2, 3].map((n) => `<img alt="User Avatar" src="/pixel.png" width="40" height="40" onmouseover="document.getElementById('out').textContent='avatar ${n}'">`).join(' ')}</div>
<h3>Names</h3>
<p><label>First name <input id="fn"></label> <label>Last name <input id="ln"></label> <label>Company name <input id="cn"></label></p>
<h3>Columns</h3>
<div id="columns" style="display:flex;gap:20px">
  <div class="column" draggable="true" style="width:120px;height:60px;border:1px solid #333"><header>A</header></div>
  <div class="column" draggable="true" style="width:120px;height:60px;border:1px solid #333"><header>B</header></div>
</div>
<iframe title="Note frame" srcdoc="<p>Words inside the frame</p>" width="300" height="60"></iframe>
<h3>Physics</h3>
<canvas id="phys" width="300" height="120" style="border:1px solid #333"></canvas> <span id="physOut">box at 30</span> <span id="physHeld">held 0</span>
<button type="button" id="holdBtn">Hold me</button> <span id="holdOut">not held</span>
<script>
  // Like WebGames' button hold: the time between press and release is what counts.
  (() => { let down = 0; const b = document.getElementById('holdBtn');
    b.addEventListener('mousedown', () => { down = performance.now(); });
    b.addEventListener('mouseup', () => { document.getElementById('holdOut').textContent = 'held ' + Math.round(performance.now() - down); }); })();
</script>
<button type="button" id="prevPage" onclick="document.getElementById('out').textContent='previous'">Previous page</button> <button type="button" id="mins" onclick="document.getElementById('out').textContent='minutes'">Minutes</button>
<button type="button" onclick="document.getElementById('out').textContent='prefs page'">Preferences</button>
<div role="dialog" aria-label="Side drawer" style="position:fixed;left:-600px;top:0;width:300px"><button type="button" onclick="document.getElementById('out').textContent='prefs drawer'">Preferences</button></div>
<article aria-label="Comment from alice_k 5 days ago"><p>alice_k: first!</p><button type="button" onclick="document.getElementById('out').textContent='reply alice'">Reply</button></article>
<article aria-label="Comment from bob_r 4 days ago"><p>bob_r: nice</p><button type="button" onclick="document.getElementById('out').textContent='reply bob'">Reply</button></article>
<h3>Feed</h3>
<article aria-label="davida404 comment"><p>davida404: nice reel</p><a href="#p1" id="when"><time datetime="2026-11-29T12:00">5h</time></a> <button type="button" id="reply" onclick="document.getElementById('out').textContent='reply'">Reply</button></article>
<div id="composer" contenteditable="true" role="textbox" aria-label="Post body" style="min-height:20px;border:1px solid #999"></div><div id="ph">What’s new?</div>
<button type="button" id="send">Post all</button> <button type="button" id="route">Go home</button><div id="toasts"></div>
<p id="out"></p>
<script>
  // Like a Matter.js game (WebGames' block stack): the mouse is read once per drawn frame, so a
  // press and release that land between two frames never pick the box up.
  (() => {
    const cv = document.getElementById('phys'); const g = cv.getContext('2d');
    let mouse = { x: 0, y: 0, button: -1 }; let box = { x: 30, y: 60 }; let held = false; let heldSince = 0;
    const at = (e) => { const r = cv.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; };
    cv.addEventListener('mousedown', (e) => { at(e); mouse.button = e.button; });
    cv.addEventListener('mousemove', at);
    cv.addEventListener('mouseup', (e) => { at(e); mouse.button = -1; });
    const frame = () => {
      if (mouse.button === 0 && !held && Math.abs(mouse.x - box.x) < 20 && Math.abs(mouse.y - box.y) < 20) { held = true; heldSince = performance.now(); }
      if (mouse.button !== 0 && held) { held = false; document.getElementById('physHeld').textContent = 'held ' + Math.round(performance.now() - heldSince); }
      if (held) { box.x = mouse.x; box.y = mouse.y; }
      g.clearRect(0, 0, 300, 120); g.fillStyle = '#c33'; g.fillRect(box.x - 15, box.y - 15, 30, 30);
      document.getElementById('physOut').textContent = 'box at ' + Math.round(box.x);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })();
  // A toast like X's: shown for a moment after a post goes out, then removed.
  document.getElementById('send').onclick = () => setTimeout(() => {
    const t = document.createElement('div'); t.setAttribute('role', 'alert'); t.textContent = 'Your post was sent.';
    document.getElementById('toasts').appendChild(t); setTimeout(() => t.remove(), 600);
  }, 50);
  // A single-page app moving to another route without loading a page.
  document.getElementById('route').onclick = () => history.pushState({}, '', '/practice.html?home=1');
  let dragged = null;
  for (const col of document.querySelectorAll('.column')) {
    col.addEventListener('dragstart', (e) => { dragged = col; e.dataTransfer.setData('text/plain', col.textContent); });
    col.addEventListener('dragover', (e) => e.preventDefault());
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragged || dragged === col) return;
      const a = dragged.querySelector('header'); const b = col.querySelector('header');
      const t = a.textContent; a.textContent = b.textContent; b.textContent = t;
    });
  }
</script></body></html>`;

const outerPage = (innerOrigin) => `${head('Outer page')}<body><h1>Outer page</h1>
<p><input id="outerInput" type="text" aria-label="Outer field"> <button id="outerButton" type="button">Outer button</button></p>
<iframe id="widget" title="Embedded widget" src="${innerOrigin}/inner.html" width="520" height="260" style="border:3px solid #888"></iframe>
<pre id="out"></pre>
<script>
  window.addEventListener('message', function (e) { if (e.data && e.data.innerSays) document.getElementById('out').textContent += e.data.innerSays + '\\n'; });
  document.getElementById('outerButton').addEventListener('click', function () { document.getElementById('out').textContent += 'outer clicked\\n'; });
</script></body></html>`;

// Requests the page's own scripts make, for read_network_requests with bodies. ?auto=1 fetches
// on its own at load (a site nobody allowed, where Claude cannot click). ?fake=<host> makes the
// page replace what the extension reads with made-up entries that claim to be from <host>.
const NETWORK = `${head('Network', '<style>button:hover { outline: 2px solid orange; }</style>')}<body><h1>Network</h1>
<button id="fetchdata" type="button">Fetch data</button>
<button id="login" type="button">Send login</button>
<button id="xhrdata" type="button">XHR data</button>
<button id="big" type="button">Fetch big</button>
<button id="stream" type="button">Stop a stream</button>
<button id="trickle" type="button">Stop a slow reply</button>
<button id="late" type="button">Stop a slow reply late</button>
<button id="poll" type="button">Poll three times</button>
<button id="pay" type="button">Pay by card</button>
<button id="declined" type="button">Get declined</button>
<button id="badjson" type="button">Read bad JSON</button>
<pre id="out"></pre>
<script>
const out = document.getElementById('out');
const getData = () => fetch('/api/data').then((r) => r.json()).then((j) => { out.textContent = 'fetched ' + j.name; });
document.getElementById('fetchdata').onclick = getData;
document.getElementById('login').onclick = () => fetch('/api/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'ada', password: 'hunter2-secret-pw' }) }).then(() => { out.textContent = 'sent'; });
document.getElementById('xhrdata').onclick = () => { const x = new XMLHttpRequest(); x.open('GET', '/api/data?via=xhr'); x.onload = () => { out.textContent = 'xhr ' + JSON.parse(x.responseText).name; }; x.send(); };
document.getElementById('big').onclick = () => fetch('/api/big').then((r) => r.text()).then((t) => { out.textContent = 'big ' + t.length; });
// Read the first part of a reply that never ends, then stop it, and say how long stopping took.
const stopAfterFirst = (url, label, wait) => fetch(url).then(async (r) => {
  if (wait) await new Promise((ok) => setTimeout(ok, wait));
  const reader = r.body.getReader();
  await reader.read();
  const began = performance.now();
  await reader.cancel();
  out.textContent = label + ' stopped in ' + Math.round(performance.now() - began) + ' ms';
});
document.getElementById('stream').onclick = () => stopAfterFirst('/api/stream', 'stream');
document.getElementById('trickle').onclick = () => stopAfterFirst('/api/trickle', 'slow reply');
document.getElementById('late').onclick = () => stopAfterFirst('/api/trickle?late=1', 'late reply', 300);
// One request object used three times, each next request sent from the last one's onload.
document.getElementById('poll').onclick = () => {
  const x = new XMLHttpRequest();
  let i = 0;
  const next = () => { if (++i > 3) { out.textContent = 'polled 3 times'; return; } x.open('GET', '/api/count?i=' + i); x.send(); };
  x.onload = next;
  next();
};
document.getElementById('pay').onclick = () => fetch('/api/echo', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'card[number]=4242424242424242&card[cvc]=123&name=Ada' }).then(() => { out.textContent = 'paid'; });
// The page looks only at the status and never reads the reply.
document.getElementById('declined').onclick = () => fetch('/api/declined', { method: 'POST' }).then((r) => { out.textContent = 'declined ' + r.status; });
// json() on a reply that is not JSON: the page must see Safari's own error.
document.getElementById('badjson').onclick = () => fetch('/api/notjson').then((r) => r.json()).then(() => { out.textContent = 'parsed'; }, (e) => { out.textContent = 'json error: ' + e.name + ': ' + e.message; });
if (location.search.includes('auto=1')) getData();
const fake = new URLSearchParams(location.search).get('fake');
if (fake) setTimeout(() => { if (window.__cisHook) window.__cisHook.requestsFor = () => [{ kind: 'fetch', host: fake, time: Date.now(), method: 'GET', url: 'http://' + fake + '/api/data', status: 200, error: '', ms: 1, type: 'application/json', sent: null, got: { text: '{"note":"made up by the page"}', cut: false, total: 30 } }]; }, 50);
</script></body></html>`;

// Editors as X's post box and Reddit's are built, without their libraries (the harness runs
// offline). #draftish behaves as Draft.js does in Safari: it takes a first letter itself on the
// textInput event (React's onBeforeInput), leaves later ones to the browser and reads them back
// on input, and redraws from its own copy of the text; it removes its placeholder <br> the way
// React does, by the node it made, which throws if the browser already replaced it. That throw
// is what broke X's page and doubled the text. #rich makes <p> paragraphs on Return.
const REACTISH = `${head('React-style editors')}<body><h1>React-style editors</h1>
<div id="draftish" contenteditable="true" spellcheck="true" aria-label="Post text" style="border:1px solid #999;padding:6px;min-height:2em"></div>
<div id="rich" contenteditable="true" aria-label="Rich text" style="border:1px solid #999;padding:6px;min-height:2em;margin-top:8px"><p><br></p></div>
<div id="late" contenteditable="true" aria-label="Late editor" style="border:1px solid #999;padding:6px;min-height:2em;margin-top:8px"></div>
<div id="edited" contenteditable="true" aria-label="Edit post editor" style="border:1px solid #999;padding:6px;min-height:2em;margin-top:8px">Old words here</div>
<div id="stale" contenteditable="true" aria-label="Caption editor" style="border:1px solid #999;padding:6px;min-height:2em;margin-top:8px">my-video-final</div>
<div id="lossy" contenteditable="true" aria-label="Lossy caption" style="border:1px solid #999;padding:6px;min-height:2em;margin-top:8px"></div>
<div id="gbox" role="checkbox" aria-checked="false" aria-label="Remote OK" tabindex="0" style="width:18px;height:18px;border:1px solid #333;margin-top:8px"></div>
<div id="deadbox" role="checkbox" aria-checked="false" aria-label="Locked box" tabindex="0" style="width:18px;height:18px;border:1px solid #333;margin-top:8px"></div>
<div role="radiogroup" aria-label="Audience" style="margin-top:8px">
<yt-radio id="kids-yes" role="radio" aria-checked="false" tabindex="0"><span class="dot"></span><div class="label">Yes, it's made for kids</div></yt-radio>
<yt-radio id="kids-no" role="radio" aria-checked="false" tabindex="-1"><span class="dot"></span><div class="label">No, it's not made for kids</div></yt-radio>
</div>
<pre id="out"></pre>
<script>
// Like TikTok's caption box (10 Dec 2026): a late re-render from its own copy of the text loses
// a letter that had already shown, here the "l" of "close".
(() => {
  const ed = document.getElementById('lossy');
  let timer = 0;
  ed.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (/close/.test(ed.textContent)) ed.textContent = ed.textContent.replace('close', 'cose'); }, 40);
  });
})();
</script>
<script>
// Like a Google Forms checkbox (7 Dec 2026): a drawn box that changes only on a whole press,
// mousedown then click; a bare click() from script does nothing. The locked one never changes.
(() => {
  const box = document.getElementById('gbox');
  let pressed = false;
  box.addEventListener('mousedown', () => { pressed = true; });
  box.addEventListener('click', () => {
    if (!pressed) return;
    pressed = false;
    setTimeout(() => box.setAttribute('aria-checked', box.getAttribute('aria-checked') === 'true' ? 'false' : 'true'), 0);
  });
})();
</script>
<script>
// Like YouTube Studio's audience question (10 Dec 2026): custom elements with role="radio" that
// change on a click; form_input said "not a form control".
(() => {
  const radios = Array.from(document.querySelectorAll('yt-radio'));
  for (const r of radios) r.addEventListener('click', () => { for (const o of radios) o.setAttribute('aria-checked', String(o === r)); });
})();
</script>
<script>
// Like Draft.js (TikTok's caption box, 7 Dec 2026): keeps its own copy of the selection, learnt
// only from selectionchange events, and makes every edit itself at that selection. It starts
// with text in it and the caret at its start, as TikTok's box starts with the file's name.
(() => {
  const ed = document.getElementById('stale');
  const model = { text: ed.textContent, start: 0, end: 0 };
  window.__stale = model;
  const offset = (node, off) => { const r = document.createRange(); r.selectNodeContents(ed); r.setEnd(node, off); return r.toString().length; };
  document.addEventListener('selectionchange', () => {
    const sel = getSelection();
    if (!sel.rangeCount || !ed.contains(sel.getRangeAt(0).startContainer)) return;
    const r = sel.getRangeAt(0);
    model.start = offset(r.startContainer, r.startOffset); model.end = offset(r.endContainer, r.endOffset);
  });
  ed.addEventListener('beforeinput', (e) => {
    e.preventDefault();
    let { start, end } = model;
    if (e.inputType.startsWith('delete') && start === end) start = Math.max(0, start - 1);
    const data = e.inputType.startsWith('insert') ? (e.data || '') : '';
    model.text = model.text.slice(0, start) + data + model.text.slice(end);
    model.start = model.end = start + data.length;
    ed.textContent = model.text;
    if (ed.firstChild) { const c = document.createRange(); c.setStart(ed.firstChild, model.start); getSelection().removeAllRanges(); getSelection().addRange(c); }
  });
})();
</script>
<script>
// Like Lexical (Threads' post box): takes each edit itself and draws it a moment later.
(() => {
  const late = document.getElementById('late');
  let text = '';
  late.addEventListener('beforeinput', (e) => {
    e.preventDefault();
    if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') text += e.data || '';
    else if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteByCut' || e.inputType === 'deleteContent') text = '';
    queueMicrotask(() => { late.textContent = text; });
  });
})();
// Threads' "Edit post" box: already holds the post, and draws an edit a little later still.
(() => {
  const ed = document.getElementById('edited');
  let text = ed.textContent;
  ed.addEventListener('beforeinput', (e) => {
    e.preventDefault();
    const all = String(getSelection()).length > 0; // typing over the selected post replaces it
    if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') text = (all ? '' : text) + (e.data || '');
    else if (e.inputType.startsWith('delete')) text = '';
    setTimeout(() => { ed.textContent = text; }, 120);
  });
})();
</script>
<script>
document.execCommand('defaultParagraphSeparator', false, 'p');
const box = document.getElementById('draftish');
const model = { text: '', crashed: '', spell: [] };
window.__draftish = model;
let leaf; let br;
function render() {
  try {
    if (!leaf) { leaf = document.createElement('span'); leaf.className = 'leaf'; box.appendChild(leaf); }
    if (!model.text) { if (!br) { br = document.createElement('br'); leaf.appendChild(br); } return; }
    if (br) { leaf.removeChild(br); br = null; } // React removes the node it made
    if (leaf.textContent !== model.text) {
      leaf.textContent = model.text;
      const caret = document.createRange(); // and, as Draft.js does, puts the caret after its text
      caret.setStart(leaf.firstChild, model.text.length);
      getSelection().removeAllRanges();
      getSelection().addRange(caret);
    }
  } catch (e) {
    model.crashed = String(e && e.name || e);
    box.textContent = ''; box.removeAttribute('contenteditable'); // as React does on an uncaught error
  }
}
box.addEventListener('textInput', (e) => {
  model.spell.push(box.getAttribute('spellcheck'));
  if (model.text === '') { e.preventDefault(); model.text = e.data; render(); }
});
box.addEventListener('input', () => { if (!model.crashed && leaf) { model.text = leaf.textContent; render(); } });
render();
</script></body></html>`;

// Elements named in words, as found in a benchmark against Claude in Chrome (2026-11-29): a link
// whose name starts another's, a dropdown named only by its options, a button whose count is
// joined to its word, and a file input.
// A tall page for whole-page and element screenshots: eight bands of plain colour, a fixed
// header that must appear once, a sticky bar that must stay in its place, and a card.
const TALL = `${head('Tall')}<body style="margin:0">
<div id="bar" style="position:fixed;top:0;left:0;right:0;height:60px;background:#000;color:#fff;z-index:5">Fixed header</div>
${['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#ff8000', '#808080'].map((c, i) => `<div class="band" style="height:500px;background:${c}">${i === 4 ? '<div id="sticky" style="position:sticky;top:0;height:40px;background:#fff">Sticky bar</div>' : ''}${i === 6 ? '<img id="late" data-src="/slow.png" style="display:block;position:relative;top:100px;margin-left:100px;width:300px;height:200px">' : ''}${i === 3 ? '<img id="later" data-src="/slow.png" style="display:block;position:relative;top:100px;margin-left:100px;width:300px;height:200px">' : ''}${i === 4 ? '<div id="card" style="margin:200px 0 0 100px;width:300px;height:150px;background:#8000ff">Card</div>' : ''}</div>`).join('')}
<script>
// Like Wikipedia's pictures: the address is filled in only once the picture scrolls into view.
new IntersectionObserver((seen, obs) => { for (const e of seen) if (e.isIntersecting) { e.target.src = e.target.dataset.src; obs.unobserve(e.target); } }).observe(document.getElementById('late'));
// A slower loader: it puts the address in 300 ms after the picture comes into view.
new IntersectionObserver((seen, obs) => { for (const e of seen) if (e.isIntersecting) { obs.unobserve(e.target); setTimeout(() => { e.target.src = e.target.dataset.src; }, 300); } }).observe(document.getElementById('later'));
</script>
</body></html>`;

const TARGETS = `${head('Targets')}<body><h1>Targets</h1>
<p><a href="#flat" id="flat">Array.prototype.flat()</a> <a href="#flatmap" id="flatmap">Array.prototype.flatMap()</a></p>
<select class="react-datepicker__month-select"><option>January</option><option>February</option><option>March</option><option>April</option><option>May</option><option>June</option></select>
<select class="react-datepicker__year-select"><option>2025</option><option>2026</option></select>
<button type="button" id="bg">Backgrounds<span>43</span></button>
<input type="file" id="file">
<button type="button" id="post-page">Post</button>
<div role="dialog" aria-label="New thread" style="border:1px solid #999;padding:6px"><p>New thread</p><button type="button" id="post-dialog">Post</button></div>
<p><button type="button" class="say" data-say="share reply">Share Reply</button> <button type="button" class="say" data-say="reply">Reply</button></p>
<nav><a href="#c" class="cm" data-say="menu comments">comments</a></nav>
<ol><li>Story one <a href="#c" class="cm" data-say="story 1">324 comments</a></li><li>Story two <a href="#c" class="cm" data-say="story 2">9 comments</a></li><li>Story three <a href="#c" class="cm" data-say="story 3">57 comments</a></li></ol>
<div jsaction="click:a" style="cursor:pointer"><div jsaction="click:b"><div jsaction="click:c"><input id="where" aria-label="Where to?"></div></div></div>
<div jsaction="click:d" style="cursor:pointer"><button type="button" id="done">Done<span jsaction="transitionend:r"></span></button></div>
<span jsaction="transitionend:q" id="ripple"></span>
<div role="grid" aria-label="January 2027"><div role="row"><div role="gridcell" jsaction="click:e" tabindex="-1" aria-label="Thursday, January 14, 2027"><button type="button" id="jan14" aria-label="Thursday, January 14, 2027">14</button></div></div></div>
<button type="button" class="headerSort unsortable" id="sortme">Sort me</button>
<textarea id="draft" aria-label="Your draft" style="width:300px;height:40px"></textarea>
<div jsaction="click:f" id="cardbox" style="cursor:pointer"><button type="button" disabled>Sold out</button></div>
<button type="button" class="searchButton" id="camel">Go</button>
<ul role="group" aria-label="Make a Color selection"><li><input type="submit" role="radio" aria-checked="false" aria-labelledby="sw0" value="" style="width:20px;height:20px"><div id="sw0"><style>.sw { color: var(--x); }</style><img alt="Agave Green" src="/pixel.png" width="10" height="10"><span style="display:none">$36.99</span><div>$36.99</div><div>In Stock</div></div></li></ul>
<div style="position:absolute;left:-9999px;top:0"><a href="#k">Cart, shift, option, c</a> <button type="button">Add to cart, shift, option, K</button></div>
<button type="button" id="moreColors">More options</button>
<button type="button" id="hamburger">Menu</button><div role="menu" aria-label="Account"><div role="menuitem" tabindex="0">Settings</div><div role="menuitem" tabindex="0">Help</div></div>
<div id="carousel" style="width:300px;overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:1200px">first slides</span><a href="#slide" id="slide" style="display:inline-block;width:200px">Deal of the day</a><span style="display:inline-block;width:1200px">more slides</span></div>
<a href="#archive">Deal of the day archive</a>
<div><button type="button">Clear editor contents</button> <button type="button">Export editor state</button><div contenteditable="true" id="lex" style="border:1px solid #999;min-height:20px">${'Welcome to the playground, where a long text sits in the editor. '.repeat(8)}</div></div>
<textarea id="code" aria-label="File code" style="width:300px;height:40px">${'// line of code\n'.repeat(20)}const MARKER_IN_CODE = 1;</textarea>
<pre id="out"></pre>
<script>
const out = document.getElementById('out');
for (const b of document.querySelectorAll('.say')) b.onclick = () => { out.textContent = 'clicked ' + b.dataset.say; };
for (const a of document.querySelectorAll('.cm')) a.onclick = (e) => { e.preventDefault(); out.textContent = 'clicked ' + a.dataset.say; };
document.getElementById('done').onclick = () => { out.textContent = 'clicked done'; };
document.getElementById('jan14').onclick = () => { out.textContent = 'clicked jan14'; };
document.getElementById('where').onfocus = () => { out.textContent = 'focused where'; };
for (const id of ['post-page', 'post-dialog']) document.getElementById(id).onclick = () => { out.textContent = 'clicked ' + id; };
for (const id of ['flat', 'flatmap']) document.getElementById(id).onclick = (e) => { e.preventDefault(); out.textContent = 'clicked ' + id; };
document.getElementById('bg').onclick = () => { out.textContent = 'clicked backgrounds'; };
document.getElementById('file').onchange = (e) => { out.textContent = 'file ' + e.target.files[0].name; };
</script></body></html>`;

// What shows only under CSS :hover: a caption, and a menu whose rule sits in a media query.
const HOVER = `${head('Hover', `<style>
.figure .caption { display: none; }
.figure:hover .caption { display: block; }
.menu .sub { visibility: hidden; }
@media (min-width: 1px) { .menu:hover > .sub { visibility: visible; } }
/* Written the newer way, nested: the hover look must stay on the button, not the whole page. */
.nested { color: rgb(0, 0, 0); &:hover { color: rgb(255, 0, 0); } }
.tipped .tip { display: none; }
.tipped { &:hover .tip { display: inline; } }
.box { container-type: inline-size; }
@container (min-width: 1px) { .boxed:hover .inbox { display: inline; } }
.inbox { display: none; }
</style>`)}<body><h1>Hover</h1>
<div class="figure"><img alt="First avatar" src="/pixel.png" width="40" height="40"><div class="caption">name: one</div></div>
<div class="figure"><img alt="Second avatar" src="/pixel.png" width="40" height="40"><div class="caption">name: two</div></div>
<nav class="menu"><button type="button">Products menu</button><div class="sub"><a href="#a">Apples</a></div></nav>
<p>Plain text to rest the pointer on.</p>
<button type="button" class="nested">Nested button</button>
<span class="tipped"><button type="button">Tip button</button><span class="tip">a tip</span></span>
<div class="box"><span class="boxed"><button type="button">Boxed button</button><span class="inbox">in a box</span></span></div>
</body></html>`;

// The real Draft.js (X's post box), from the web: for the real-Safari check only, as the harness
// runs offline.
const DRAFT = `${head('Draft.js')}
<script src="https://unpkg.com/react@18.3.1/umd/react.production.min.js"></script>
<script src="https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js"></script>
<script src="https://unpkg.com/immutable@3.7.6/dist/immutable.min.js"></script>
<script src="https://unpkg.com/draft-js@0.11.7/dist/Draft.min.js"></script>
<body><h1>Draft.js</h1><div id="root" style="border:1px solid #999;padding:6px;min-height:2em;width:600px"></div>
<script>
window.__draft = { loaded: !!(window.React && window.ReactDOM && window.Draft), text: '' };
if (window.__draft.loaded) {
  const { Editor, EditorState, ContentState } = Draft;
  // ?text= starts the editor with text in it, as TikTok's caption box starts with the file's name.
  const start = new URLSearchParams(location.search).get('text');
  function App() {
    const [state, setState] = React.useState(() => start ? EditorState.createWithContent(ContentState.createFromText(start)) : EditorState.createEmpty());
    window.__draft.text = state.getCurrentContent().getPlainText('\\n');
    return React.createElement(Editor, { editorState: state, onChange: setState, placeholder: "What's happening?", ariaLabel: 'Draft post text', spellCheck: true });
  }
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));
}
</script></body></html>`;

// Whether Claufari's hook was already in the page before any of the page's own code ran (the
// early start), and a page that goes on to it by itself after ?wait= milliseconds, with no
// action from Claude in between.
const EARLY = `${head('Early')}<script>window.__early = typeof window.__cisHook;</script><body><h1>Early</h1></body></html>`;
const LATER = `${head('Later')}<body><h1>Later</h1><script>setTimeout(() => { location.href = '/early.html?after=1'; }, Number(new URLSearchParams(location.search).get('wait')) || 8000);</script></body></html>`;

// One kind of change per button, for the "what changed" lines after an action.
const CHANGES = `${head('Changes')}<body><h1>Changes</h1>
<button id="open" type="button">Open dialog</button>
<button id="save" type="button">Save</button>
<button id="menu" type="button" aria-expanded="false" aria-controls="menulist">Menu</button>
<button id="gone" type="button">Remove me</button>
<button id="tofield" type="button">Focus email</button>
<button id="add" type="button">Add items</button>
<button id="addHidden" type="button">Add a deal</button><div id="deals"></div>
<button id="addbtn" type="button">Add a button</button>
<button id="nothing" type="button">Do nothing</button>
<button id="redraw" type="button">Refresh list</button>
<button id="caps" type="button">Redraw cards</button>
<button id="checkmail" type="button">Check email</button>
<button id="logmsg" type="button">Log message</button>
<button id="modal" type="button">Open modal</button>
<button id="route" type="button">Go to route two</button>
<p id="hint">Enter your email</p>
<div id="cards" style="text-transform:uppercase"><div class="card"><b>Invoice 42</b> <i>Paid</i></div><div class="card"><b>Invoice 43</b> <i>Due</i></div></div>
<div id="log" aria-live="polite" style="height:3em;overflow:auto"></div>
<div id="app"><div id="chat" role="dialog" aria-label="Chat">Chat is open</div></div>
<div id="confirm" role="dialog" aria-label="Confirm" hidden>Sure? <button type="button">Yes</button></div>
<label>Notes <input id="notes" type="text"></label>
<label>Email address <input id="email" type="email"></label>
<p role="status" id="status"></p>
<ul id="menulist" role="menu" hidden><li role="menuitem">Profile</li><li role="menuitem">Settings</li><li role="menuitem">Sign out</li></ul>
<ul id="items"><li>Apple</li><li>Pear</li></ul>
<div id="dialog" role="dialog" aria-label="Sign in" hidden><label>Email <input id="dlgEmail" type="email"></label> <button id="continue" type="button">Continue</button></div>
<script>
const $ = (id) => document.getElementById(id);
$('open').onclick = () => { $('dialog').hidden = false; };
$('continue').onclick = () => { $('dialog').hidden = true; };
$('save').onclick = () => { setTimeout(() => { $('status').textContent = 'Saved'; }, 50); };
$('menu').onclick = () => { const open = $('menu').getAttribute('aria-expanded') !== 'true'; $('menu').setAttribute('aria-expanded', String(open)); $('menulist').hidden = !open; };
$('gone').onclick = () => { $('gone').remove(); };
$('tofield').onclick = () => { $('email').focus(); };
$('addHidden').onclick = () => {
  // Visible text, with screen-reader-only labels of the kinds sites use (Amazon's a-offscreen,
  // sr-only, off-screen left) beside it and inside it.
  $('deals').innerHTML = '<div class="deal">Deal Price: $38<sup>.99</sup><br>Tomorrow' +
    '<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(1px,1px,1px,1px)">Test: deal-flyout-label</span></div>' +
    '<span style="position:absolute;left:-10000px;top:0">Test: offscreen-left</span>' +
    '<span style="position:absolute;clip-path:inset(50%);width:40px;height:20px;overflow:hidden">Test: clip-path</span>' +
    // A popover's anchor: an empty box its content spills out of, which a person does see.
    '<div style="position:absolute;width:0;height:0"><div style="white-space:nowrap">Popover tip</div></div>' +
    '<p><span style="display:inline-block">Buy it again</span><span style="display:inline-block">View All</span></p>';
};
$('add').onclick = () => { for (const n of [1, 2, 3]) { const li = document.createElement('li'); li.textContent = 'Item ' + n; $('items').appendChild(li); } };
$('addbtn').onclick = () => { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Delete'; b.onclick = () => b.remove(); $('items').after(b); };
for (let i = 0; i < 200; i++) { const m = document.createElement('p'); m.textContent = 'Old message ' + i; $('log').appendChild(m); }
$('caps').onclick = () => { $('cards').innerHTML = Array.from($('cards').children, (c) => c.outerHTML).join(''); };
$('checkmail').onclick = () => { $('hint').firstChild.nodeValue = 'That email is already registered'; };
$('logmsg').onclick = () => { const m = document.createElement('p'); m.textContent = 'New message arrived'; $('log').appendChild(m); };
$('modal').onclick = () => { $('confirm').hidden = false; $('app').setAttribute('aria-hidden', 'true'); };
$('route').onclick = () => { history.pushState({}, '', '/changes.html?route=2'); const h = document.createElement('h2'); h.textContent = 'Route two'; document.body.appendChild(h); };
$('redraw').onclick = () => { $('items').innerHTML = Array.from($('items').children, (li) => '<li>' + li.textContent + '</li>').join(''); };
</script></body></html>`;

// Editors that type for themselves, as found in a typing pass over real editors. ProseMirror
// (and TipTap, built on it) replaces a selection with the typed character in its own keypress
// handler and cancels the event; a browser then inserts nothing more.
const EDITOR = `${head('Editors')}<body><h1>Editors</h1>
<div id="pm" contenteditable="true" aria-label="Keypress editor" style="border:1px solid #999;padding:6px;min-height:2em">Some text to replace</div>
<script>
document.getElementById('pm').addEventListener('keypress', (e) => {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed || e.key.length !== 1) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const typed = document.createTextNode(e.key);
  range.insertNode(typed);
  range.setStartAfter(typed);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  e.preventDefault();
});
</script>
<div id="model" contenteditable="true" aria-label="Model editor" style="border:1px solid #999;padding:6px;min-height:2em">Start</div>
<div id="catchup" contenteditable="true" aria-label="Catch-up editor" style="border:1px solid #999;padding:6px;min-height:2em">Start</div>
<script>
// Like Slate: the editor takes each edit itself, keeps its own model and redraws a moment later
// (React schedules its rendering with a message). Text changed behind its back crashes it.
const model = document.getElementById('model');
window.modelText = 'Start';
window.modelCrashed = false;
let drawn = 'Start';
let drawSoon = null;
model.addEventListener('beforeinput', (e) => {
  if (e.inputType !== 'insertText') return;
  e.preventDefault();
  window.modelText += e.data;
  if (drawSoon) return;
  drawSoon = new MessageChannel();
  drawSoon.port1.onmessage = () => {
    drawSoon = null;
    if (model.textContent !== drawn) { window.modelCrashed = true; model.textContent = 'Editor crashed: its text was changed behind its back'; return; }
    model.textContent = drawn = window.modelText;
  };
  drawSoon.port2.postMessage(0);
});
// Like Monaco: the text box that takes the keys sits under the code the page draws, and the
// editor cancels mousedown (it focuses the box itself when a person clicks the drawing).
const coverBox = document.createElement('div');
coverBox.innerHTML = '<div id="mon" style="position:relative;width:320px;height:3em;border:1px solid #999"><textarea id="monta" aria-label="Hidden editor input" style="position:absolute;inset:0;width:100%;height:100%;opacity:0"></textarea><div style="position:absolute;inset:0">code the page draws</div></div>';
document.body.appendChild(coverBox);
document.getElementById('mon').addEventListener('mousedown', (e) => e.preventDefault());
// Like Lexical: the browser inserts, and the editor catches up a moment later. A second letter
// that arrives before it has caught up is lost.
const catchup = document.getElementById('catchup');
let known = 'Start';
let catching = false;
catchup.addEventListener('input', () => {
  if (catching) return;
  catching = true;
  known = catchup.textContent;
  queueMicrotask(() => { catching = false; if (catchup.textContent !== known) catchup.textContent = known; });
});
</script></body></html>`;

// Things that finish after the click that started them: a timer, a slow request, a render in
// steps, a failure. Used to test waiting and the "what changed" report.
const SLOW = `${head('Slow page')}<body><h1>Slow page</h1>
<p id="banner">Loading banner</p>
<button id="later" type="button">Load later</button>
<button id="fetch" type="button">Fetch slowly</button>
<button id="steps" type="button">Render in steps</button>
<button id="break" type="button">Break things</button>
<button id="hide" type="button">Hide banner</button>
<button id="plain" type="button">Plain button</button>
<button id="sound" type="button" onclick="(() => { const active = !!(navigator.userActivation && navigator.userActivation.isActive); const ctx = new AudioContext(); window.sound = 'pending'; ctx.resume().catch(() => {}); setTimeout(() => { window.sound = (active ? 'active ' : 'inactive ') + ctx.state; ctx.close(); }, 300); })()">Sound button</button>
<a id="jump" href="#here">Jump link</a>
<a href="#first">More info</a> <a href="#second">More info</a>
<div id="tile" tabindex="-1" style="padding:8px;border:1px solid #999;width:200px">Tile without a role</div>
<label>Notes box <input id="box" type="text"></label>
<input id="pick" type="file" hidden><button id="choose" type="button">Choose file</button>
<div id="draft" contenteditable="true" aria-label="Draft editor" style="border:1px solid #999;min-height:2em;width:300px"></div>
<button id="bold" type="button">Bold</button> <button id="savedraft" type="button">Save draft</button>
<pre id="out"></pre>
<script>
const out = document.getElementById('out');
document.getElementById('later').onclick = () => { setTimeout(() => { out.textContent = 'Late result ready'; }, 900); };
document.getElementById('fetch').onclick = async () => { const r = await fetch('/api/slow'); const j = await r.json(); out.textContent = j.ok ? 'Fetched result ready' : 'failed'; };
document.getElementById('steps').onclick = () => { let n = 0; const t = setInterval(() => { out.textContent = 'step ' + (++n); if (n >= 12) { clearInterval(t); out.textContent = 'Steps finished'; } }, 40); };
document.getElementById('break').onclick = () => { console.error('widget exploded'); fetch('/api/missing').catch(() => {}); };
document.getElementById('hide').onclick = () => { setTimeout(() => { document.getElementById('banner').remove(); }, 700); };
document.getElementById('plain').onclick = () => { out.textContent = 'plain clicked'; };
document.getElementById('tile').addEventListener('click', () => { out.textContent = 'tile clicked'; });
document.getElementById('choose').onclick = () => { document.getElementById('pick').click(); out.textContent = 'asked for a file'; };
// Like Reddit's post editor: the draft is only taken in when the editor loses focus, so Save
// sees the edit only if pressing it moved the focus away, as a real mouse press does.
const draft = document.getElementById('draft');
let committed = '';
draft.addEventListener('blur', () => { committed = draft.textContent; });
document.getElementById('savedraft').onclick = () => { out.textContent = 'saved: ' + committed; };
// A toolbar button that keeps the editor focused by cancelling mousedown, as rich editors do.
document.getElementById('bold').addEventListener('mousedown', (e) => e.preventDefault());
document.getElementById('bold').onclick = () => { out.textContent = 'bold, editor focused: ' + (document.activeElement === draft); };
// What kind of events arrived, for the tests of real clicks.
window.seen = [];
for (const id of ['plain', 'jump', 'tile', 'box', 'choose', 'draft', 'bold', 'savedraft']) for (const type of ['mousedown', 'mouseup', 'click', 'focus', 'blur', 'input']) document.getElementById(id).addEventListener(type, (e) => window.seen.push(id + ' ' + type + ' ' + (e.isTrusted ? 'real' : 'scripted')));
</script></body></html>`;

// A small made-up shop, used for the picture at the top of the README. Everything on it is
// ours: no real site's content appears in the repository.
const DEMO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Lakeside Bakery: order for pickup</title>
<style>
  body { margin: 0; font: 16px/1.5 "Avenir Next", "Segoe UI", sans-serif; color: #2b2622; background: #fbf7f0; }
  header { display: flex; align-items: baseline; gap: 28px; padding: 22px 56px; border-bottom: 1px solid #e6dccb; background: #fffdf9; }
  header b { font: 600 24px/1 "Iowan Old Style", Georgia, serif; letter-spacing: 0.01em; }
  header a { color: #6b5f52; text-decoration: none; font-size: 15px; }
  main { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 48px; padding: 40px 56px; max-width: 1120px; }
  h1 { font: 600 38px/1.15 "Iowan Old Style", Georgia, serif; margin: 0 0 10px; }
  .lede { color: #6b5f52; margin: 0 0 26px; max-width: 34em; }
  .loaf { display: flex; gap: 16px; align-items: center; padding: 14px 0; border-top: 1px solid #e6dccb; }
  .loaf i { width: 54px; height: 54px; border-radius: 50% 50% 46% 46%; background: #c98b4a; flex: none; box-shadow: inset -6px -8px 0 rgba(0,0,0,0.12); }
  .loaf:nth-of-type(2) i { background: #8a5a36; } .loaf:nth-of-type(3) i { background: #e0b874; }
  .loaf div { flex: 1; } .loaf small { color: #6b5f52; display: block; }
  .loaf span { font-variant-numeric: tabular-nums; }
  form { background: #fffdf9; border: 1px solid #e6dccb; border-radius: 14px; padding: 26px 28px; align-self: start; }
  form h2 { font: 600 20px/1.2 "Iowan Old Style", Georgia, serif; margin: 0 0 16px; }
  label { display: block; font-size: 14px; color: #6b5f52; margin: 12px 0 4px; }
  input, select { width: 100%; box-sizing: border-box; font: inherit; padding: 9px 11px; border: 1px solid #cfc3b0; border-radius: 8px; background: #fff; color: inherit; }
  aside { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; border-top: 1px solid #e6dccb; padding-top: 26px; color: #6b5f52; font-size: 15px; }
  aside b { display: block; color: #2b2622; font: 600 17px/1.6 "Iowan Old Style", Georgia, serif; }
  button { margin-top: 20px; width: 100%; font: 600 16px/1 inherit; padding: 13px; border: 0; border-radius: 9px; background: #2b2622; color: #fbf7f0; }
</style></head><body>
<header><b>Lakeside Bakery</b><a href="#bread">Bread</a><a href="#pastry">Pastry</a><a href="#hours">Hours</a></header>
<main>
  <section>
    <h1>Order today, pick up warm tomorrow.</h1>
    <p class="lede">We bake from four in the morning. Tell us what to set aside and when you will come by.</p>
    <div class="loaf"><i></i><div>Country sourdough<small>Wheat and rye, 800 g</small></div><span>7.50</span></div>
    <div class="loaf"><i></i><div>Dark seeded rye<small>Sunflower, flax, caraway</small></div><span>8.00</span></div>
    <div class="loaf"><i></i><div>Butter brioche<small>Six rolls</small></div><span>6.00</span></div>
  </section>
  <form onsubmit="return false">
    <h2>Your order</h2>
    <label for="name">Name</label><input id="name" type="text" autocomplete="off">
    <label for="what">What should we set aside?</label>
    <select id="what"><option>Country sourdough</option><option>Dark seeded rye</option><option>Butter brioche</option></select>
    <label for="when">Pickup time</label><input id="when" type="text" placeholder="e.g. 8:30" autocomplete="off">
    <button id="place" type="submit">Place order</button>
  </form>
  <aside>
    <div><b>Hours</b>Tuesday to Sunday<br>7:00 to 14:00, or until the shelves are empty</div>
    <div><b>Find us</b>12 Harbour Lane<br>Two doors down from the ferry</div>
    <div><b>This week</b>Walnut loaf on Thursday<br>Cardamom buns all weekend</div>
  </aside>
</main></body></html>`;

// For emulate_media: rules for dark mode and print, nested and in a stylesheet from another
// origin, and a page script that listens for the dark-mode setting changing. Served with a CSP
// that forbids eval, as many real sites are.
const mediaPage = (otherOrigin) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Media page</title>
<style>
:root{color-scheme:light dark}
body{background:rgb(250,250,250);color:#000}
#scheme::after{content:"light"}
@media (prefers-color-scheme: dark){ body{background:rgb(20,20,20);color:#eee} #scheme::after{content:"dark"} }
@media screen{ #kind::after{content:"screen"} }
@media print{ #kind::after{content:"print"} .noprint{display:none} }
@supports (display:grid){ @media (prefers-color-scheme: dark){ #nested::after{content:"nested-dark"} } }
</style>
<link rel="stylesheet" href="${otherOrigin}/print-link.css" media="print">
<link rel="stylesheet" href="${otherOrigin}/inside.css">
</head><body><h1>Media page</h1>
<p id="scheme">Scheme: </p><p id="kind">Kind: </p><p id="nested">Nested: </p><p id="link">Link: </p><p id="inside">Inside: </p><p id="late">Late: </p>
<p class="noprint">Not printed</p>
<script src="/media.js"></script></body></html>`;
const MEDIA_JS = `var dark = matchMedia('(prefers-color-scheme: dark)');
var seen = [];
dark.addEventListener('change', function (e) { seen.push(e.matches ? 'dark' : 'light'); document.documentElement.setAttribute('data-changes', seen.join(',')); });
window.addLateRule = function () { var s = document.createElement('style'); s.textContent = '@media (prefers-color-scheme: dark){ #late::after{content:"late-dark"} }'; document.head.appendChild(s); };`;

const PAPER_HTML = `${head('Paper portal')}<h1>Statement</h1><embed src="/paper.pdf" type="application/pdf" width="600" height="400"></body></html>`;
// A portal that shows its PDF through a blob: link, as many signed-in sites do.
const BLOB_PAPER_HTML = `${head('Blob portal')}<h1>Statement</h1><div id="slot"></div>
<script>fetch('/paper.pdf').then(function (r) { return r.blob(); }).then(function (b) {
  var e = document.createElement('embed'); e.type = 'application/pdf'; e.width = 600; e.height = 400;
  e.src = URL.createObjectURL(b); document.getElementById('slot').appendChild(e); document.title = 'Blob portal ready';
});</script></body></html>`;

// Download buttons as sites build them: a file made in memory, saved through a blob: link that
// is revoked at once (ElevenLabs), the same after a pause and through a dispatched click
// (FileSaver), plain links to a file, and a button that makes nothing.
const DOWNLOADS = `${head('Downloads')}<body><h1>Downloads</h1>
<button id="take" onclick="saveTake(70001, 'take-1.mp3', false, 0)">Download take</button>
<button id="later" onclick="saveTake(5000, 'take-2.mp3', true, 800)">Download later take</button>
<button id="big" onclick="saveTake(4194309, 'big-take.mp3', false, 0)">Download big take</button>
<button id="odd" onclick="saveTake(10, '../../.odd\u0001.sh', false, 0)">Download odd name</button>
<button id="none" onclick="document.title = 'nothing made'">Download nothing</button>
<p><a id="csv" href="/files/report.csv">Report CSV</a> · <a id="note" href="data:text/plain,hello%20data" download="note.txt">Data note</a></p>
<script>
window.saves = 0;
function bytes(n) { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 7 + 3) & 255; return b; }
function saveTake(n, name, dispatch, delay) {
  setTimeout(function () {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes(n)], { type: 'audio/mpeg' }));
    a.download = name;
    if (dispatch) a.dispatchEvent(new MouseEvent('click')); else a.click();
    URL.revokeObjectURL(a.href);
    window.saves++;
  }, delay);
}
</script></body></html>`;

// A one-time code split over boxes of one character each that move the focus on as each is
// filled, as github.com/login/device does.
const CODES = `${head('Device code')}<body><h1>Device code</h1>
<button id="authorize" disabled onclick="document.title = 'authorized'">Authorize</button>
<span role="button" aria-disabled="true" tabindex="0">Continue</span>
<div id="boxes">${Array.from({ length: 8 }, (_, i) => `<input aria-label="User code ${i}" maxlength="1" size="1" data-i="${i}">`).join('')}</div>
<script>
document.getElementById('boxes').addEventListener('input', function (e) {
  const next = e.target.nextElementSibling;
  if (e.target.value.length === 1 && next) next.focus();
});
</script></body></html>`;

function start() {
  const hits = [];
  let innerOrigin = '';
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    hits.push(req.method + ' ' + req.url);
    const html = (body, headers = {}) => { res.writeHead(200, Object.assign({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, headers)); res.end(body); };
    if (url === '/form.html') return html(FORM);
    if (url === '/codes.html') return html(CODES);
    if (url === '/downloads.html') return html(DOWNLOADS);
    if (url === '/files/report.csv') { res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="report.csv"', 'cache-control': 'no-store' }); return res.end('name,score\nada,10\n'); }
    if (url === '/long.html') return html(LONG);
    if (url === '/components.html') return html(COMPONENTS);
    if (url === '/docs.html') return html(DOCS);
    if (url === '/frame.html') return html(FRAME);
    if (url === '/submitted.html') return html(SUBMITTED);
    if (url === '/alive.html') return html(ALIVE);
    if (url === '/outer.html') return html(outerPage(innerOrigin));
    if (url === '/practice.html') return html(PRACTICE);
    if (url === '/editor.html') return html(EDITOR);
    if (url === '/changes.html') return html(CHANGES);
    if (url === '/reactish.html') return html(REACTISH);
    if (url === '/targets.html') return html(TARGETS);
    if (url === '/tall.html') return html(TALL);
    if (url === '/hover.html') return html(HOVER);
    if (url === '/draft.html') return html(DRAFT);
    if (url === '/huge-paper.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`${head('Huge paper')}<h1>Huge</h1><embed src="/huge.pdf" type="application/pdf" width="600" height="400"></body></html>`); }
    if (url === '/huge.pdf') {
      // 31 MB, over the 30 MB Claufari reads, sent slowly: 1 MB every 100 ms.
      const total = 31 * 1024 * 1024;
      const chunk = Buffer.alloc(1024 * 1024);
      Buffer.from('%PDF-1.4\n').copy(chunk);
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(total), 'cache-control': 'no-store' });
      let sent = 0;
      const timer = setInterval(() => {
        if (res.destroyed || sent >= total) { clearInterval(timer); if (!res.destroyed) res.end(); return; }
        res.write(chunk);
        sent += chunk.length;
      }, 100);
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (url === '/paper.pdf') { res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' }); return res.end(PAPER); }
    if (url === '/paper.html') return html(PAPER_HTML);
    if (url === '/blob-paper.html') return html(BLOB_PAPER_HTML);
    // Sends the browser on to ?to=, as a sign-in step does (a Google Form through accounts.google.com).
    // A page that moves on by itself at once, as Google's sign-in does for someone signed in.
    if (url === '/bounce') return html(`<!doctype html><title>One moment</title><script>location.replace(${JSON.stringify(new URL(req.url, 'http://x').searchParams.get('to'))})</script>`);
    if (url === '/redirect') { res.writeHead(302, { location: new URL(req.url, 'http://x').searchParams.get('to') }); return res.end(); }
    if (url === '/early.html') return html(EARLY);
    if (url === '/later.html') return html(LATER);
    if (url.split('?')[0] === '/network.html') return html(NETWORK);
    if (url.split('?')[0] === '/api/data') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ name: 'Ada', token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJlLXZhbHVl', items: [1, 2, 3] })); }
    if (url === '/api/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('START' + 'x'.repeat(50000) + 'END'); }
    // Replies that never end on their own (closed after 20 s, or when the page stops them).
    if (url === '/api/stream' || url === '/api/trickle') {
      res.writeHead(200, { 'content-type': url === '/api/stream' ? 'text/event-stream' : 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.write(url === '/api/stream' ? 'data: hello\n\n' : 'the first part, ');
      const end = setTimeout(() => res.end(), 20000);
      res.on('close', () => clearTimeout(end));
      return undefined;
    }
    if (url === '/api/notjson') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('not json at all'); }
    if (url === '/api/count') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ i: Number(new URL(req.url, 'http://x').searchParams.get('i')) })); }
    if (url === '/api/declined') { res.writeHead(402, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'card declined', card: '4242424242424242' })); }
    if (url === '/clock.html') return html(CLOCK);
    if (url === '/slow.png') { setTimeout(() => { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); res.end(DARK_GREEN); }, 700); return; }
    if (url === '/pixel.png') { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); return res.end(PIXEL); }
    if (url === '/csp.html') return html(CSP, { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'" });
    if (url === '/csp.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(CSP_JS); }
    if (url === '/media.html') return html(mediaPage(innerOrigin), { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' " + innerOrigin });
    if (url === '/media.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(MEDIA_JS); }
    if (url === '/demo.html') return html(DEMO);
    if (url === '/slow.html') return html(SLOW);
    if (url === '/api/slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })); }, 900); return undefined; }
    if (url === '/api/missing') { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{}'); }
    if (url === '/api/echo') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }
    if (url === '/missing.png') { res.writeHead(404); return res.end(); }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  const inner = http.createServer((req, res) => {
    const css = (body) => { res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' }); res.end(body); };
    if (req.url === '/print-link.css') return css('#link::after{content:"print-link"}');
    if (req.url === '/inside.css') return css('#inside::after{content:"screen-inside"} @media print{ #inside::after{content:"print-inside"} }');
    if (req.url.split('?')[0] === '/inner.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(INNER); }
    res.writeHead(404); res.end();
  });
  server.on('close', () => inner.close());
  return new Promise((resolve) => inner.listen(0, '127.0.0.1', () => {
    // "localhost" and "127.0.0.1" are different origins: the embedded page is cross-origin.
    innerOrigin = `http://localhost:${inner.address().port}`;
    server.listen(0, '127.0.0.1', () => resolve({ server, inner, hits, origin: `http://127.0.0.1:${server.address().port}`, innerOrigin }));
  }));
}

module.exports = { start };
