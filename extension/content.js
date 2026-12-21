// Claufari: the part that runs inside a page.
//
// It lives in the extension's isolated world, is loaded on demand only into tabs that
// are in Claude's scope, and is driven entirely by the background page through
// scripting.executeScript: globalThis.__cis.call(method, params) -> plain JSON.
//
// Safari gives extensions no debugger, so input here is synthesized: DOM events for the
// pointer and keys, and the browser's own editing commands for text (those produce
// genuine, trusted input events, which is what editors listen for).
//
// Nothing in this file uses timers or animation frames: pages in a background window are
// throttled, and the background page does all the waiting.

(() => {
  const VERSION = '0.3.0';
  if (globalThis.__cis && globalThis.__cis.version === VERSION) return;

  const B = globalThis.browser || globalThis.chrome;

  // ------------------------------------------------------------------ navigation hints

  // Real browsers start a navigation a little after the click or key press that caused it.
  // These listeners notice a form being submitted or a link being followed, so the
  // background page knows to wait for the page change instead of answering too early.
  let navigationExpected = false;
  function watchWindow(win) {
    try {
      if (win.__cisWatched) return;
      win.__cisWatched = true;
      win.addEventListener('submit', (ev) => { if (!ev.defaultPrevented) navigationExpected = true; });
      win.addEventListener('click', (ev) => {
        if (ev.defaultPrevented || ev.button !== 0) return;
        const path = ev.composedPath ? ev.composedPath() : [];
        const link = path.find((n) => n && n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area') && n.hasAttribute('href'));
        if (!link) return;
        const href = link.href || '';
        if (!/^https?:/i.test(href)) return;
        const here = win.location.href.split('#')[0];
        if (href.split('#')[0] === here && href.includes('#')) return; // same page, different anchor
        navigationExpected = true;
      });
      win.addEventListener('beforeunload', () => { navigationExpected = true; });
    } catch (e) { /* cross-origin or detached window */ }
  }
  watchWindow(window);
  const takeNavigationHint = () => { const v = navigationExpected; navigationExpected = false; return v; };

  // ------------------------------------------------------------------ small helpers

  const collapse = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '\u2026' : s);
  const quote = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const winOf = (node) => (node.ownerDocument || node).defaultView || window;

  function shadowOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    if (el.localName && el.localName.includes('-') && B && B.dom && B.dom.openOrClosedShadowRoot) {
      try { return B.dom.openOrClosedShadowRoot(el); } catch (e) { /* not available for this element */ }
    }
    return null;
  }

  function childNodesOf(el) {
    const sr = shadowOf(el);
    if (sr) return sr.childNodes;
    if (el.localName === 'slot' && el.assignedNodes) {
      const assigned = el.assignedNodes({ flatten: true });
      if (assigned.length) return assigned;
    }
    return el.childNodes;
  }

  // Parent in the rendered tree: through slots, out of shadow roots and same-origin frames.
  function parentOf(node) {
    if (node.assignedSlot) return node.assignedSlot;
    const p = node.parentNode;
    if (p && p.nodeType === 11 && p.host) return p.host;
    if (!p || p.nodeType === 9) {
      try { return (node.ownerDocument && node.ownerDocument.defaultView && node.ownerDocument.defaultView.frameElement) || null; } catch (e) { return null; }
    }
    return p;
  }

  function closestComposed(el, test) {
    for (let n = el; n; n = parentOf(n)) {
      if (n.nodeType === 1 && (typeof test === 'string' ? n.matches(test) : test(n))) return n;
    }
    return null;
  }

  function containsComposed(ancestor, node) {
    for (let n = node; n; n = parentOf(n)) if (n === ancestor) return true;
    return false;
  }

  function deepActive(doc) {
    let a = (doc || document).activeElement;
    for (let i = 0; a && i < 20; i++) {
      const sr = shadowOf(a);
      if (sr && sr.activeElement) { a = sr.activeElement; continue; }
      if (a.localName === 'iframe' || a.localName === 'frame') {
        let inner = null;
        try { inner = a.contentDocument; } catch (e) { inner = null; }
        if (inner && inner.activeElement) { a = inner.activeElement; continue; }
      }
      break;
    }
    return a;
  }

  // Offset of a same-origin frame's viewport inside the top-level viewport.
  function frameOffset(node) {
    let x = 0;
    let y = 0;
    let win = winOf(node);
    for (let i = 0; win && win !== window && i < 20; i++) {
      let fe = null;
      try { fe = win.frameElement; } catch (e) { fe = null; }
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      x += r.left + fe.clientLeft;
      y += r.top + fe.clientTop;
      win = winOf(fe);
    }
    return { x, y };
  }

  // The element's box in top-level viewport coordinates, and a point inside it worth clicking.
  function boxOf(el) {
    const rects = el.getClientRects();
    const r = rects.length > 1 ? rects[0] : el.getBoundingClientRect();
    const o = frameOffset(el);
    return { x: r.left + o.x, y: r.top + o.y, w: r.width, h: r.height };
  }

  function inViewport(box) {
    return box.w > 0 && box.h > 0 && box.x < window.innerWidth && box.y < window.innerHeight && box.x + box.w > 0 && box.y + box.h > 0;
  }

  // The part of a box that can actually be seen: cut down by every ancestor that clips or
  // scrolls its content, by enclosing frames, and by the viewport. Width or height 0 means
  // it is scrolled out of sight. `cache` (a Map) saves repeated style lookups in one pass.
  function clipToVisible(node, box, cache) {
    let left = box.x;
    let top = box.y;
    let right = box.x + box.w;
    let bottom = box.y + box.h;
    for (let n = parentOf(node); n; n = parentOf(n)) {
      if (n.nodeType !== 1) continue;
      let clip = cache ? cache.get(n) : undefined;
      if (clip === undefined) {
        clip = null;
        const doc = n.ownerDocument;
        const isFrame = n.localName === 'iframe' || n.localName === 'frame';
        let clips = isFrame;
        if (!clips && n !== doc.documentElement && n !== doc.body) {
          const cs = winOf(n).getComputedStyle(n);
          clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
        }
        if (clips) {
          const r = n.getBoundingClientRect();
          const o = frameOffset(n);
          clip = { l: r.left + o.x + n.clientLeft, t: r.top + o.y + n.clientTop };
          clip.r = clip.l + n.clientWidth;
          clip.b = clip.t + n.clientHeight;
        }
        if (cache) cache.set(n, clip);
      }
      if (!clip) continue;
      left = Math.max(left, clip.l);
      top = Math.max(top, clip.t);
      right = Math.min(right, clip.r);
      bottom = Math.min(bottom, clip.b);
    }
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, window.innerWidth);
    bottom = Math.min(bottom, window.innerHeight);
    return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
  }

  const visibleBox = (el, cache) => clipToVisible(el, boxOf(el), cache);

  // Box of a text node's first line, in top-level viewport coordinates.
  function textBox(textNode) {
    try {
      const range = textNode.ownerDocument.createRange();
      range.selectNodeContents(textNode);
      const rects = range.getClientRects();
      const r = rects.length ? rects[0] : range.getBoundingClientRect();
      const o = frameOffset(textNode);
      return { x: r.left + o.x, y: r.top + o.y, w: r.width, h: r.height };
    } catch (e) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
  }

  // ------------------------------------------------------------------ element references

  let refCounter = 0;
  let refBase = 0; // frames embedded from another site number their refs from a block of their own
  const refToElement = new Map();
  const elementToRef = new WeakMap();

  function refFor(el) {
    let n = elementToRef.get(el);
    if (!n) {
      n = ++refCounter;
      elementToRef.set(el, n);
      refToElement.set(n, new WeakRef(el));
    }
    return 'ref_' + (refBase + n);
  }

  function elementFor(ref) {
    const m = /^ref_(\d+)$/.exec(String(ref == null ? '' : ref).trim());
    if (!m) throw new Error(`"${ref}" is not an element reference. Use a ref_N value from read_page or find.`);
    const weak = refToElement.get(Number(m[1]) - refBase);
    const el = weak && weak.deref();
    if (!el || !el.isConnected) {
      throw new Error(`${m[0]} is no longer on the page (it re-rendered or the page changed). Call read_page or find again for fresh references.`);
    }
    return el;
  }

  // ------------------------------------------------------------------ frames from other sites
  //
  // A frame from another origin is a separate world: this script cannot look inside it.
  // Each frame runs its own copy of this script instead. A parent hands the frame a random
  // token by postMessage; the background page asks every frame which token it was given,
  // and so learns which frame sits inside which <iframe> element. Actions that land on such
  // a frame are passed back to the background page (as an Elsewhere) to be sent there.

  class Elsewhere {
    constructor(token, x, y) { this.token = token; this.x = x; this.y = y; }
  }

  const frameTokens = new WeakMap();
  let parentToken = null;

  function isForeignFrame(el) {
    if (!el || el.nodeType !== 1 || (el.localName !== 'iframe' && el.localName !== 'frame')) return false;
    try { return !el.contentDocument; } catch (e) { return true; }
  }

  function tokenFor(frame) {
    let token = frameTokens.get(frame);
    if (!token) {
      const parts = new Uint32Array(3);
      crypto.getRandomValues(parts);
      token = 'f' + Array.from(parts, (n) => n.toString(36)).join('');
      frameTokens.set(frame, token);
    }
    return token;
  }

  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || typeof data !== 'object' || typeof data.__cisFrame !== 'string') return;
    if (window.parent === window || ev.source !== window.parent) return;
    parentToken = data.__cisFrame;
    ev.stopImmediatePropagation(); // the page's own listeners need not see this
  }, true);

  // Where the frame's own viewport starts, in this document's top-level viewport coordinates.
  function frameArea(frame) {
    const box = boxOf(frame);
    return { x: box.x + frame.clientLeft, y: box.y + frame.clientTop, w: frame.clientWidth, h: frame.clientHeight };
  }

  function listFrames() {
    const out = [];
    const visit = (root) => {
      for (const el of root.querySelectorAll('iframe, frame')) {
        if (isForeignFrame(el)) {
          try { el.contentWindow.postMessage({ __cisFrame: tokenFor(el) }, '*'); } catch (e) { continue; }
          out.push(Object.assign({ token: tokenFor(el), ref: refFor(el) }, frameArea(el)));
        } else {
          let inner = null;
          try { inner = el.contentDocument; } catch (e) { inner = null; }
          if (inner) visit(inner);
        }
      }
    };
    visit(document);
    return out;
  }

  const frameToken = () => parentToken;
  function setFrame(p) { refBase = (Number(p.key) || 0) * 1000000; return { key: Number(p.key) || 0 }; }
  function frameOrigin(p) {
    const el = elementFor(p.ref);
    if (p.reveal) {
      const seen = clipToVisible(el, boxOf(el));
      if (!(seen.w > 8 && seen.h > 8)) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    }
    // WebKit ignores focus() calls made inside a frame from another site unless that frame
    // already holds the focus, so the parent hands it over first.
    if (p.focus) { try { el.focus({ preventScroll: true }); } catch (e) { /* not focusable */ } }
    return frameArea(el);
  }

  // ------------------------------------------------------------------ roles, names, state

  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base', 'br', 'wbr', 'source', 'track', 'param', 'col', 'colgroup', 'datalist', 'option', 'optgroup']);
  const INPUT_ROLES = {
    button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider',
    number: 'spinbutton', search: 'searchbox', file: 'file-input', color: 'color-input', date: 'date-input', month: 'date-input',
    week: 'date-input', time: 'time-input', 'datetime-local': 'date-input',
  };
  const TAG_ROLES = {
    button: 'button', summary: 'button', textarea: 'textbox', img: 'img', nav: 'navigation', main: 'main', header: 'banner',
    footer: 'contentinfo', aside: 'complementary', form: 'form', article: 'article', ul: 'list', ol: 'list', menu: 'list', li: 'listitem',
    table: 'table', tr: 'row', td: 'cell', th: 'columnheader', dialog: 'dialog', details: 'group', fieldset: 'group', legend: 'legend',
    iframe: 'iframe', frame: 'iframe', video: 'video', audio: 'audio', canvas: 'canvas', progress: 'progressbar', meter: 'meter',
    hr: 'separator', figure: 'figure', figcaption: 'caption', caption: 'caption', blockquote: 'blockquote', pre: 'code', dl: 'list', dt: 'term', dd: 'definition',
    h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  };
  const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'textbox',
    'searchbox', 'combobox', 'listbox', 'slider', 'spinbutton', 'treeitem', 'file-input', 'color-input', 'date-input', 'time-input']);
  const STRUCTURAL_ROLES = new Set(['heading', 'navigation', 'main', 'banner', 'contentinfo', 'complementary', 'form', 'region', 'article', 'list', 'listitem',
    'table', 'row', 'cell', 'columnheader', 'rowheader', 'dialog', 'alertdialog', 'alert', 'status', 'group', 'legend', 'figure', 'caption', 'blockquote', 'code',
    'term', 'definition', 'tablist', 'tabpanel', 'menu', 'menubar', 'toolbar', 'tree', 'grid', 'gridcell', 'search', 'img', 'iframe', 'video', 'audio', 'canvas',
    'progressbar', 'meter', 'separator', 'tooltip']);
  const REF_ROLES = new Set(['heading', 'navigation', 'main', 'form', 'region', 'article', 'list', 'table', 'dialog', 'alertdialog', 'group', 'figure', 'img',
    'iframe', 'video', 'audio', 'canvas', 'tablist', 'tabpanel', 'menu', 'menubar', 'toolbar', 'tree', 'grid', 'search', 'complementary', 'banner', 'contentinfo']);
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', '']);
  const SELECTABLE_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password', '']);
  const WHOLE_VALUE_TYPES = new Set(['number', 'date', 'month', 'week', 'time', 'datetime-local', 'color', 'range']);

  const inputType = (el) => (el.getAttribute('type') || 'text').toLowerCase();
  const isTextControl = (el) => !!el && (el.localName === 'textarea' || (el.localName === 'input' && TEXT_INPUT_TYPES.has(inputType(el))));
  const isEditable = (el) => !!el && el.nodeType === 1 && el.isContentEditable;
  const editableRoot = (el) => { let r = el; while (r.parentElement && r.parentElement.isContentEditable) r = r.parentElement; return r; };

  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
    if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit;
    const tag = el.localName;
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'input') {
      const type = inputType(el);
      if (type === 'hidden') return null;
      if (el.hasAttribute('list')) return 'combobox';
      return INPUT_ROLES[type] || 'textbox';
    }
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'section') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : 'generic';
    if (tag === 'svg') return 'img';
    if (tag === 'label') return 'label';
    return TAG_ROLES[tag] || 'generic';
  }

  function isSensitive(el) {
    if (el.localName !== 'input' && el.localName !== 'textarea') return false;
    if (inputType(el) === 'password') return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/password|one-time-code|cc-(number|csc|exp)/.test(ac)) return true;
    // The field's name and id as words ("spotPrice" is spot_price), and a secret word as a whole
    // word of them: "otpCode" and "user_token" count, "footprint", "bossName" and "depotPostcode" do not.
    const hint = '_' + ((el.getAttribute('name') || '') + ' ' + (el.id || '')).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_';
    return /_(pass(word|wd|code|phrase)?|passw[a-z]*|pwd|secrets?|client_?secret|otp|totp|one_?time[a-z]*|cvv\d?|cvc\d?|card_?(num|number|no)|cc_?(num|number)|ccnum|ssn|social_?sec[a-z]*|routing_?(number|num|no)?|iban|api_?key|apikey|(access_|auth_|refresh_|id_)?token)_/.test(hint);
  }

  // The words an element is named by, as a screen reader reads them: without what <style>, <script>
  // and hidden parts hold, with pictures' alt text and descendants' own labels, and with a space
  // between blocks. Amazon names each colour swatch by an element holding a block of CSS, a hidden
  // copy of the price and a picture whose alt is the colour ("Agave Green").
  function readableText(node) {
    if (node.nodeType === 3) return collapse(node.nodeValue);
    let out = '';
    const walk = (n) => {
      for (const child of n.childNodes) {
        if (child.nodeType === 3) { out += child.nodeValue; continue; }
        if (child.nodeType !== 1 || /^(script|style|noscript|template)$/.test(child.localName)) continue;
        if (child.getAttribute('aria-hidden') === 'true') continue;
        const cs = winOf(child).getComputedStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const gap = /^(inline|contents)$/.test(cs.display) ? '' : ' ';
        const label = child.getAttribute('aria-label');
        if (label && label.trim()) { out += ' ' + label + ' '; continue; }
        if (child.localName === 'img') { out += ' ' + (child.getAttribute('alt') || '') + ' '; continue; }
        out += gap; walk(child); out += gap;
      }
    };
    walk(node);
    return collapse(out);
  }

  function ariaName(el) {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) return collapse(label);
    const ids = el.getAttribute('aria-labelledby');
    if (ids) {
      const root = el.getRootNode();
      const text = ids.split(/\s+/).map((id) => (root.getElementById ? root.getElementById(id) : null) || el.ownerDocument.getElementById(id))
        .filter(Boolean).map((n) => readableText(n)).join(' ');
      if (text.trim()) return collapse(text);
    }
    return '';
  }

  function labelText(label, control) {
    // The label's words, without the text of the control it wraps.
    let out = '';
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child === control) continue;
        if (child.nodeType === 3) out += child.nodeValue;
        else if (child.nodeType === 1 && !['select', 'textarea', 'script', 'style'].includes(child.localName)) walk(child);
      }
    };
    walk(label);
    return collapse(out);
  }

  // A checkbox or radio button written without a <label>: the words right after it (or,
  // failing that, right before it) are what a person reads as its name.
  function besideText(el) {
    const INLINE = ['span', 'b', 'strong', 'i', 'em', 'small', 'font', 'u'];
    const read = (step) => {
      for (let node = el[step]; node; node = node[step]) {
        if (node.nodeType === 3) { const words = collapse(node.nodeValue); if (words) return words; continue; }
        if (node.nodeType !== 1) continue;
        if (!INLINE.includes(node.localName)) return '';
        const words = collapse(node.textContent);
        if (words) return words;
      }
      return '';
    };
    const words = read('nextSibling') || read('previousSibling');
    return words.length <= 80 ? words : '';
  }

  function controlName(el) {
    const tag = el.localName;
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && tag !== 'meter' && tag !== 'progress') return '';
    if (el.labels && el.labels.length) {
      const text = Array.from(el.labels).map((l) => labelText(l, el)).join(' ').trim();
      if (text) return text;
    }
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(inputType(el))) return collapse(el.value) || inputType(el);
    if (tag === 'input' && ['checkbox', 'radio'].includes(inputType(el))) {
      const near = besideText(el);
      if (near) return near;
    }
    if (tag === 'input' && inputType(el) === 'image') return collapse(el.alt) || 'image button';
    return collapse(el.getAttribute('placeholder') || el.title || el.getAttribute('name') || '');
  }

  function fallbackName(el) {
    const tag = el.localName;
    if (tag === 'img') return collapse(el.alt || el.title || '');
    if (tag === 'svg') {
      const t = el.querySelector(':scope > title');
      return collapse((t && t.textContent) || el.getAttribute('title') || '');
    }
    if (tag === 'iframe' || tag === 'frame') return collapse(el.title || el.getAttribute('name') || '');
    return collapse(el.title || '');
  }

  function attributesOf(el, role, focused) {
    const out = [];
    const tag = el.localName;
    if (tag === 'a' || tag === 'area') {
      let href = el.getAttribute('href') || '';
      try {
        const u = new URL(el.href, location.href);
        href = u.origin === location.origin ? u.pathname + u.search + u.hash : u.href;
      } catch (e) { /* keep the raw attribute */ }
      if (href) out.push('href=' + quote(clip(href, 110)));
      if (el.target === '_blank') out.push('new-tab');
    }
    if (tag === 'input' || tag === 'textarea') {
      const type = tag === 'input' ? inputType(el) : '';
      if (type && type !== 'text') out.push('type=' + quote(type));
      if (type === 'checkbox' || type === 'radio') out.push(el.checked ? 'checked' : 'unchecked');
      else if (type === 'file') out.push(el.files && el.files.length ? `files=${el.files.length}` : 'no-file');
      else if (!['button', 'submit', 'reset', 'image'].includes(type)) {
        if (isSensitive(el)) out.push(el.value ? 'value=[hidden]' : 'empty');
        else if (el.value) out.push('value=' + quote(clip(collapse(el.value), 80)));
        const ph = el.getAttribute('placeholder');
        if (ph && collapse(ph)) out.push('placeholder=' + quote(clip(collapse(ph), 60)));
      }
      if (el.readOnly) out.push('readonly');
      if (el.required) out.push('required');
    }
    if (tag === 'select') {
      const chosen = Array.from(el.selectedOptions || []).map((o) => collapse(o.textContent));
      out.push('value=' + quote(clip(chosen.join(', '), 80)));
      const options = Array.from(el.options || []);
      const shown = options.slice(0, 12).map((o) => quote(clip(collapse(o.textContent), 40)));
      out.push('options=[' + shown.join(', ') + (options.length > 12 ? `, \u2026+${options.length - 12} more` : '') + ']');
    }
    if (role === 'heading') {
      const level = el.getAttribute('aria-level') || (/^h[1-6]$/.test(tag) ? tag[1] : '');
      if (level) out.push('level=' + level);
    }
    const checked = el.getAttribute('aria-checked');
    if (checked && tag !== 'input') out.push(checked === 'true' ? 'checked' : checked === 'mixed' ? 'mixed' : 'unchecked');
    const expanded = el.getAttribute('aria-expanded');
    if (expanded) out.push(expanded === 'true' ? 'expanded' : 'collapsed');
    if (tag === 'details') out.push(el.open ? 'expanded' : 'collapsed');
    if (el.getAttribute('aria-selected') === 'true') out.push('selected');
    if (el.getAttribute('aria-pressed') === 'true') out.push('pressed');
    if (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false') out.push('current');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') out.push('disabled');
    if (el.getAttribute('aria-invalid') === 'true') out.push('invalid');
    if (isEditable(el) && tag !== 'input' && tag !== 'textarea') out.push('editable');
    if (tag === 'iframe' || tag === 'frame') {
      try { out.push('src=' + quote(clip(new URL(el.src, location.href).origin, 80))); } catch (e) { /* no usable src */ }
    }
    if (focused === el) out.push('focused');
    return out;
  }

  // ------------------------------------------------------------------ outline of the page

  function mergeText(items) {
    const out = [];
    for (const item of items) {
      const prev = out[out.length - 1];
      if (item.t !== undefined && prev && prev.t !== undefined && !prev.sealed && !item.sealed) {
        prev.t = prev.t + (prev.trail || item.lead ? ' ' : '') + item.t;
        prev.trail = item.trail;
      } else {
        out.push(item);
      }
    }
    return out;
  }

  function namesIn(items) {
    const parts = [];
    for (const it of items) {
      if (it.t !== undefined) parts.push(it.t);
      else {
        if (it.name) parts.push(it.name);
        else if (it.kids && it.kids.length) parts.push(namesIn(it.kids));
      }
    }
    return collapse(parts.join(' '));
  }

  const hasInteractive = (items) => items.some((it) => it.t === undefined && (it.interactive || hasInteractive(it.kids || [])));
  // Only controls (and pictures, which say nothing more): no text of its own around them.
  // A disabled control does not pass a click on to the box around it, so that box stays.
  const controlsOnly = (items) => items.every((it) => it.t === undefined && (it.interactive ? !(it.attrs || []).includes('disabled') : ((!it.name || it.role === 'img') && controlsOnly(it.kids || []))));

  function build(el, ctx, pointerParent) {
    if (ctx.count >= ctx.maxNodes) { ctx.overflow = true; return []; }
    const tag = el.localName;
    if (SKIP_TAGS.has(tag) || el === overlay.host) return [];
    const win = winOf(el);
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none') return [];
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return [];
    const parent = el.parentElement;
    if (parent && parent.localName === 'details' && !parent.open && tag !== 'summary') return [];
    const invisible = cs.visibility === 'hidden' || cs.visibility === 'collapse';

    const role = roleOf(el);
    if (role === null) return [];

    const pointer = cs.cursor === 'pointer';
    let interactive = false;
    let shownRole = role;
    if (!invisible) {
      if (INTERACTIVE_ROLES.has(role)) interactive = true;
      else if (isEditable(el) && !(parent && parent.isContentEditable)) { interactive = true; if (role === 'generic') shownRole = 'textbox'; }
      else if (el.hasAttribute('tabindex') && Number(el.getAttribute('tabindex')) >= 0) interactive = true;
      else if (el.hasAttribute('onclick') || el.hasAttribute('jsaction')) interactive = true;
      else if ((tag === 'video' || tag === 'audio') && el.controls) interactive = true;
      else if (pointer && !pointerParent && tag !== 'label' && tag !== 'html' && tag !== 'body') interactive = true; // styled as clickable
      if (interactive && shownRole === 'generic') shownRole = 'clickable';
    }

    const makeNode = (kids, name) => {
      ctx.count++;
      const node = { role: shownRole, name: name || '', kids, interactive, el };
      if (interactive || REF_ROLES.has(shownRole)) node.ref = refFor(el);
      node.attrs = attributesOf(el, shownRole, ctx.focused);
      if (interactive || ctx.wantBoxes) {
        const box = boxOf(el);
        const seen = clipToVisible(el, box, ctx.clips);
        node.box = box;
        node.seen = seen;
        if (interactive && !(seen.w > 0 && seen.h > 0)) node.attrs.push(box.w === 0 && box.h === 0 ? 'no-box' : 'offscreen');
      }
      return node;
    };

    // Controls and media are leaves.
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'img' || tag === 'video' || tag === 'audio' || tag === 'canvas' ||
        tag === 'progress' || tag === 'meter' || tag === 'hr' || tag === 'svg') {
      if (invisible) return [];
      const name = ariaName(el) || controlName(el) || fallbackName(el);
      if (tag === 'hr') return ctx.filter === 'all' ? [makeNode([], '')] : [];
      if ((tag === 'img' || tag === 'svg' || tag === 'canvas') && !name && !interactive) return [];
      return [makeNode([], name)];
    }

    if (tag === 'iframe' || tag === 'frame') {
      if (invisible) return [];
      let inner = null;
      try { inner = el.contentDocument; } catch (e) { inner = null; }
      if (inner && inner.defaultView) watchWindow(inner.defaultView);
      const kids = inner && inner.body ? mergeText(build(inner.body, ctx, false)) : [];
      const node = makeNode(kids, ariaName(el) || fallbackName(el));
      if (!inner) node.attrs.push('{{cis-frame:' + tokenFor(el) + '}}');
      return [node];
    }

    let kids = [];
    for (const child of childNodesOf(el)) {
      if (child.nodeType === 3) {
        if (invisible) continue;
        const value = child.nodeValue;
        const t = collapse(value);
        if (t) kids.push({ t, lead: /^\s/.test(value), trail: /\s$/.test(value), el, node: child });
      } else if (child.nodeType === 1) {
        const sub = build(child, ctx, pointer || pointerParent);
        for (const item of sub) kids.push(item);
      }
    }
    kids = mergeText(kids);

    const explicit = ariaName(el);
    const emit = !invisible && (interactive || explicit || (STRUCTURAL_ROLES.has(shownRole) && shownRole !== 'generic') || shownRole === 'label');
    if (!emit || shownRole === 'label') {
      // Transparent: children move up. Text from separate blocks stays on separate lines.
      const inline = cs.display.startsWith('inline') || cs.display === 'contents';
      if (!inline) for (const k of kids) if (k.t !== undefined) k.sealed = true;
      return kids;
    }

    // A box made clickable by a script around a real control, with no words of its own: Google wraps
    // one field in three of them. Listed, it is the same control again (and a tie when it is named in
    // words), so what is inside stands for it.
    if (shownRole === 'clickable' && !explicit && hasInteractive(kids) && controlsOnly(kids)) return kids;
    // An empty element a script listens on, with nothing in it and no width (Google's ripple effects
    // inside every button): nothing anyone could click.
    if (shownRole === 'clickable' && !explicit && !kids.length && !fallbackName(el) && el.getBoundingClientRect().width < 1) return [];
    const allText = kids.every((k) => k.t !== undefined);
    if (allText) return [makeNode([], explicit || namesIn(kids) || fallbackName(el))];
    if (interactive && !hasInteractive(kids)) return [makeNode([], explicit || namesIn(kids) || fallbackName(el))];
    const name = explicit || (shownRole === 'heading' || interactive ? clip(namesIn(kids), 150) : '') || fallbackName(el);
    return [makeNode(kids, name)];
  }

  function outline(params) {
    const p = params || {};
    const ctx = {
      filter: p.filter === 'interactive' ? 'interactive' : 'all',
      count: 0,
      maxNodes: 12000,
      overflow: false,
      focused: deepActive(document),
      wantBoxes: !!p.wantBoxes,
      clips: new Map(),
    };
    let rootEl = document.body || document.documentElement;
    if (p.refId) rootEl = elementFor(p.refId);
    const items = rootEl ? mergeText(build(rootEl, ctx, false)) : [];
    return { items, ctx };
  }

  function lineFor(node) {
    let line = node.role;
    if (node.name) line += ' ' + quote(clip(node.name, 160));
    if (node.ref) line += ' [' + node.ref + ']';
    if (node.attrs && node.attrs.length) line += ' ' + node.attrs.join(' ');
    return line;
  }

  function readPage(params) {
    const p = params || {};
    const maxDepth = Math.max(1, Math.min(Number(p.depth) || 25, 60));
    const maxChars = Math.max(500, Math.min(Number(p.maxChars) || 50000, 400000));
    // scope "viewport": only what is on screen now. On a long page that is a small fraction
    // of the whole, and usually all that is needed for the next step.
    const onlyVisible = p.scope === 'viewport';
    const { items, ctx } = outline(onlyVisible ? Object.assign({}, p, { wantBoxes: true }) : p);
    const shown = new Map();
    const showing = (it) => {
      if (!onlyVisible) return true;
      if (shown.has(it)) return shown.get(it);
      if (it.t !== undefined) {
        // A piece of text is on screen when the element that holds it is.
        let seen = true;
        if (it.el && it.el.nodeType === 1) { const part = clipToVisible(it.el, boxOf(it.el), ctx.clips); seen = part.w > 0 && part.h > 0; }
        shown.set(it, seen);
        return seen;
      }
      const self = !!(it.seen && it.seen.w > 0 && it.seen.h > 0);
      const result = (it.kids || []).length ? it.kids.some((k) => showing(k)) || (self && it.interactive) : self;
      shown.set(it, result);
      return result;
    };
    let skipped = 0;
    const lines = [];
    let chars = 0;
    let cut = false;
    let hiddenDeeper = 0;
    const push = (line) => {
      if (cut) return;
      if (chars + line.length + 1 > maxChars) { cut = true; return; }
      lines.push(line);
      chars += line.length + 1;
    };
    const walk = (list, depth) => {
      for (const it of list) {
        if (cut) return;
        if (!showing(it)) { skipped++; continue; }
        if (it.t !== undefined) {
          if (ctx.filter === 'all') push(' '.repeat(depth) + 'text ' + quote(clip(it.t, 300)));
          continue;
        }
        if (ctx.filter === 'interactive') {
          // A frame from another site is listed too, so its own controls can be filled in under it.
          if (it.interactive || (it.attrs && it.attrs.some((a) => a.startsWith('{{cis-frame:')))) push(lineFor(it));
          walk(it.kids, depth);
          continue;
        }
        push(' '.repeat(depth) + lineFor(it));
        if (it.kids.length) {
          if (depth + 1 >= maxDepth) hiddenDeeper += it.kids.length;
          else walk(it.kids, depth + 1);
        }
      }
    };
    walk(items, 0);
    const notes = [];
    if (!lines.length) notes.push(ctx.filter === 'interactive' ? '(no interactive elements found)' : '(the page has no readable content yet)');
    if (cut) notes.push(`[output cut at ${maxChars} characters: narrow it with scope "viewport", ref_id, filter "interactive", or raise max_chars]`);
    if (onlyVisible) notes.push(`[only what is on screen is listed${skipped ? `; ${skipped} part(s) of the page outside the viewport were left out` : ''}: scroll, or read without scope, to see the rest]`);
    if (hiddenDeeper) notes.push(`[${hiddenDeeper} item(s) nested deeper than depth ${maxDepth} were left out: pass ref_id to read inside a container]`);
    if (ctx.overflow) notes.push('[the page has more than 12000 elements; the outline stops there]');
    const scroller = document.scrollingElement || document.documentElement;
    notes.push(`Viewport ${window.innerWidth}x${window.innerHeight}, scrolled to ${Math.round(window.scrollX)},${Math.round(window.scrollY)} of ${scroller.scrollWidth}x${scroller.scrollHeight}`);
    return { text: lines.join('\n') + '\n\n' + notes.join('\n'), body: lines.join('\n'), notes };
  }

  // ------------------------------------------------------------------ find

  // Out of sight only because a carousel or table scrolled it aside: the container that clips it
  // is itself on the page. Parked panels (left -9999px) have no such container.
  function scrolledAway(el) {
    for (let a = el && el.parentElement, i = 0; a && a !== document.body && i < 30; a = a.parentElement, i++) {
      const cs = winOf(a).getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const r = a.getBoundingClientRect();
      return r.right + winOf(a).scrollX > -500 && r.bottom + winOf(a).scrollY > -500;
    }
    return false;
  }
  const ROLE_WORDS = {
    button: ['button', 'clickable'], btn: ['button', 'clickable'], link: ['link'], links: ['link'],
    input: ['textbox', 'searchbox', 'combobox', 'spinbutton'], field: ['textbox', 'searchbox', 'combobox', 'spinbutton'], box: ['textbox', 'searchbox', 'checkbox'],
    textbox: ['textbox', 'searchbox'], textarea: ['textbox'], checkbox: ['checkbox', 'switch'], radio: ['radio'], toggle: ['switch', 'checkbox'],
    dropdown: ['combobox', 'listbox'], select: ['combobox', 'listbox'], menu: ['combobox', 'listbox', 'menu', 'menuitem'], image: ['img'], picture: ['img'], img: ['img'],
    heading: ['heading'], title: ['heading'], tab: ['tab'], slider: ['slider'], form: ['form'], table: ['table'], dialog: ['dialog', 'alertdialog'], modal: ['dialog', 'alertdialog'],
    upload: ['file-input'], file: ['file-input'], video: ['video'], frame: ['iframe'], iframe: ['iframe'],
    list: ['listbox', 'combobox', 'list'], searchbox: ['searchbox', 'textbox'], editor: ['textbox'], photo: ['img'], avatar: ['img'],
  };
  // Two-word ways of naming a kind of control, read as the one word above.
  const ROLE_PHRASES = [
    [/\b(?:text|input|entry)[ -]?(?:area|field|box)\b/g, 'textbox'], [/\bdrop[ -]down\b/g, 'dropdown'], [/\bcombo[ -]?box\b/g, 'dropdown'],
    [/\bcheck[ -]box\b/g, 'checkbox'], [/\bradio[ -]button\b/g, 'radio'], [/\bsearch[ -](?:box|field|bar)\b/g, 'searchbox'],
  ];
  // Words that say nothing about the element, or only how it looks ("the Backgrounds filter chip"
  // for a button named "Backgrounds43"). They may match, but need not.
  const FILLER = new Set(['the', 'a', 'an', 'of', 'for', 'in', 'on', 'at', 'to', 'with', 'that', 'this', 'labeled', 'labelled', 'called', 'named', 'element',
    // Joining words only: direction and position words ("next", "below") and possessives change which
    // element is meant, so they must match ("next page" must not click "Previous page").
    'and', 'or', 'its', 'it', 'is', 'by', 'from', 'which',
    'chip', 'chips', 'pill', 'pills', 'badge', 'tag', 'tile', 'icon', 'item', 'option', 'filter', 'control', 'widget']);
  const CONTAINER_ROLES = new Set(['article', 'listitem', 'row', 'region', 'dialog', 'alertdialog', 'group', 'form', 'tabpanel', 'treeitem']);
  const RELATION_WORDS = new Set(['under', 'inside', 'within', 'below', 'beneath']);
  // Curly quotes and the like read as the plain ones: Threads writes "What\u2019s new?", Claude types "What's new".
  const foldQuotes = (s) => String(s).replace(/[\u2018\u2019\u201a\u201b\u02bc\u2032`\u00b4]/g, "'").replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"');
  // "replies" finds "Reply", "buttons" finds "button".
  const stemOf = (tok) => (tok.length > 4 && tok.endsWith('ies') ? tok.slice(0, -3) + 'y' : tok.length > 3 && tok.endsWith('s') && !tok.endsWith('ss') ? tok.slice(0, -1) : '');
  // Words for a time stamp: X and Threads link each post's time, drawn from a <time> element.
  const TIME_WORDS = new Set(['time', 'timestamp', 'date', 'posted', 'when']);
  // A word standing whole in a name, not only the start of a longer one ("flat" in "flat()", not
  // in "flatMap()"): such a hit counts a little more, so the exact one wins.
  const wholeIn = (name, tok) => {
    for (let at = name.indexOf(tok); at >= 0; at = name.indexOf(tok, at + 1)) {
      const before = name[at - 1] || ' ';
      const after = name[at + tok.length] || ' ';
      if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return true;
    }
    return false;
  };
  const ORDINALS = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, last: -1 };

  // Inside a dialog that is open now: what a person would mean when one is in front of them.
  function inOpenDialog(el) {
    const d = el.closest && el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    return !!(d && isShown(d));
  }

  function find(params) {
    const query = foldQuotes(collapse((params && params.query) || '').toLowerCase());
    if (!query) throw new Error('find needs a query.');
    let phrased = query;
    for (const [pattern, word] of ROLE_PHRASES) phrased = phrased.replace(pattern, word);
    // "bob_r's comment": the possessive is not a word of its own.
    const tokens = phrased.replace(/(\S)'s\b/g, '$1').split(/[^\p{L}\p{N}_@.#/-]+/u).filter(Boolean);
    const { items, ctx } = outline({ filter: 'all', wantBoxes: true });
    const flat = [];
    // Each element remembers the name of the nearest named container around it (a comment, a
    // list item, a row, a dialog), so "Reply button under davida404's comment" can tell one
    // comment's Reply from another's: on Reddit every Reply is named just "Reply".
    const walk = (list, around) => {
      for (const it of list) {
        if (it.t !== undefined) flat.push({ role: 'text', name: it.t, el: it.el, textNode: it.node, interactive: false, attrs: [], around });
        else {
          it.around = around;
          flat.push(it);
          walk(it.kids, CONTAINER_ROLES.has(it.role) && it.name ? foldQuotes(it.name.toLowerCase()) : around);
        }
      }
    };
    walk(items, '');
    flat.forEach((node, i) => { node.order = i; });

    // Scores every element against a list of words. With `misses` > 0, that many words may
    // go unmatched (each costs points): used only to show the closest things, never to act.
    const rank = (words, misses) => {
      const scored = [];
      for (const node of flat) {
        const el = node.el;
        const name = foldQuotes((node.name || '').toLowerCase());
        const isEl = el && el.nodeType === 1 && node.role !== 'text';
        const extra = isEl
          ? [el.id, el.getAttribute('name'), el.getAttribute('title'), el.getAttribute('aria-description'), el.getAttribute('data-testid'), el.getAttribute('alt'),
            el.getAttribute('aria-placeholder'), el.getAttribute('data-placeholder')].filter(Boolean).join(' ')
          : '';
        // Class names count too, a little, but only as whole words (split at - _ and camelCase): a date picker's month dropdown is
        // named only by its months, while "table" must not fit Wikipedia's "unsortable" headers.
        const classes = isEl && typeof el.className === 'string' ? foldQuotes(el.className.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()) : '';
        const hay = foldQuotes((node.role + ' ' + name + ' ' + (node.attrs || []).join(' ') + ' ' + extra).toLowerCase());
        let timed = null; // whether a link or button shows a time stamp, looked up only when asked
        let score = 0;
        let missed = 0;
        let hits = 0;
        let around = 0;
        let related = 0;
        let ownWords = 0; // hits on the element itself other than its role ("button")
        for (const tok of words) {
          const roles = ROLE_WORDS[tok];
          // A query that is only a kind of control ("editor", "checkbox") means that kind, ahead of
          // buttons whose names contain the word (Lexical's "Clear editor contents").
          // "editor" is a rich editing area (contenteditable) before a plain field.
          if (roles && roles.includes(node.role)) { score += (words.length === 1 ? 4 : 2) + (tok === 'editor' && (node.attrs || []).includes('editable') ? 1 : 0); hits++; continue; }
          if (name.includes(tok)) { score += wholeIn(name, tok) ? 3.5 : 3; hits++; ownWords++; continue; }
          const stem = stemOf(tok);
          // A singular counts only standing whole: "news" must not find "New post", "minus" not "Minutes".
          if (stem && wholeIn(name, stem)) { score += 2.5; hits++; ownWords++; continue; }
          if (hay.includes(tok) || (stem && wholeIn(hay, stem)) || (classes && (wholeIn(classes, tok) || (stem && wholeIn(classes, stem))))) { score += 1; hits++; ownWords++; continue; }
          if (TIME_WORDS.has(tok) && isEl && node.interactive) {
            if (timed === null) timed = el.localName === 'time' || !!el.querySelector('time');
            if (timed) { score += 2; hits++; ownWords++; continue; }
          }
          if (FILLER.has(tok) && words.length > 1) continue;
          // A word that fits the container around it, not the element itself, counts a little.
          if (node.around && (wholeIn(node.around, tok) || (stem && wholeIn(node.around, stem)))) { score += 0.5; around++; continue; }
          if (RELATION_WORDS.has(tok) && words.length > 1) { related++; continue; }
          missed++;
          score -= 3;
        }
        // "under", "inside", "within" join an element to its container: they may go unmatched
        // only when some word did fit the container ("insert row below" still needs "below").
        if (related && !around) { missed += related; score -= 3 * related; }
        // Words that fit only the container never pick an element by its role alone: "Delete
        // account button" in a dialog named "Delete account?" must not take its Cancel button.
        if (around && !ownWords) continue;
        if (missed > misses || !hits) continue;
        // The whole-query bonus is for names; a query that is only a kind of control is not one.
        const kindOnly = words.length === 1 && !!ROLE_WORDS[words[0]];
        // ...but a control named exactly that (a "Menu" button) is still the best fit.
        if (name === query) score += 10;
        else if (!kindOnly && name.includes(query)) score += 5;
        if (node.interactive) score += 2;
        if (node.role === 'text') score -= 1;
        // Parked off the page's left or top edge (Amazon's keyboard-shortcut panel at left -9800px):
        // nobody sees it, so it comes after everything that is on the page.
        const b = node.box;
        if (b && (b.x + b.w + window.scrollX < -500 || b.y + b.h + window.scrollY < -500) && !scrolledAway(el)) score -= 6;
        const base = score; // before the length tiebreak, for ordinals
        // "Post button" means the button named "Post", ahead of "Share Post" (TikTok, 10 Dec 2026).
        // Kept out of base: counting "first comments link" goes by the words alone.
        if (!kindOnly && name !== query) {
          const own = words.filter((t) => !(ROLE_WORDS[t] && ROLE_WORDS[t].includes(node.role)) && !FILLER.has(t)).join(' ');
          if (own && name === own) score += 1;
        }
        // Prefer the tightest match, except when the element was picked by its kind alone ("editor"):
        // an editor's name is all its text, however long.
        const byKind = words.length === 1 && !!ROLE_WORDS[words[0]] && ROLE_WORDS[words[0]].includes(node.role);
        if (!byKind) score -= Math.min(name.length, 400) / 200;
        scored.push({ node, score, base });
      }
      scored.sort((x, y) => y.score - x.score);
      return scored;
    };

    let scored = rank(tokens, 0);
    // "first checkbox", "last Delete button": when the words taken literally match nothing
    // ("First name" would), an ordinal picks among the elements that fit the other words
    // equally well, in page order.
    let nth = 0;
    if (!scored.length) {
      const rest = tokens.filter((tok) => !ORDINALS[tok]);
      const said = tokens.find((tok) => ORDINALS[tok]);
      if (said && rest.length) {
        const without = rank(rest, 0);
        if (without.length) {
          // "first comments link" on Hacker News: every story's "N comments" fits equally well, whatever
          // the length of its number, and means the series, not the lone "comments" in the top menu.
          // So the band ignores the length tiebreak, and of names that differ only in their numbers,
          // the biggest series is the one counted through.
          const topBase = Math.max(...without.map((entry) => entry.base));
          let band = without.filter((entry) => entry.base >= topBase - 0.25);
          const shapeOf = (entry) => foldQuotes((entry.node.name || '').toLowerCase()).replace(/\d[\d,.]*/g, '#');
          const series = new Map();
          for (const entry of band) series.set(shapeOf(entry), (series.get(shapeOf(entry)) || 0) + 1);
          const biggest = Math.max(...series.values());
          if (biggest > 1) band = band.filter((entry) => series.get(shapeOf(entry)) === biggest);
          band.sort((x, y) => x.node.order - y.node.order);
          nth = ORDINALS[said];
          const pick = nth === -1 ? band[band.length - 1] : band[nth - 1];
          if (pick) { pick.score += 5; scored = without.sort((x, y) => y.score - x.score); } else nth = 0;
        }
      }
    }
    let closest = false;
    // Partial matches, best first: each missing word costs points, so the element that fits
    // the most words leads. Any one word that fits is enough to be listed.
    let soleFit = null;
    if (!scored.length && params && params.loose && tokens.length > 1) {
      const loose = rank(tokens, tokens.length - 1);
      // Words about where it is ("in Passive Tree section") can leave every element short of
      // the whole description. When exactly one element on screen is of the kind the words
      // name and carries a word of them in its own name, that one is meant.
      const split = (t) => foldQuotes(String(t || '').toLowerCase()).split(/[^\p{L}\p{N}_@.#/-]+/u).filter(Boolean);
      const fits = loose.filter(({ node }) => {
        if (!node.el || node.role === 'text' || !node.name) return false;
        if (!tokens.some((t) => ROLE_WORDS[t] && ROLE_WORDS[t].includes(node.role))) return false;
        const own = split(node.name);
        if (!tokens.some((t) => !ROLE_WORDS[t] && !FILLER.has(t) && own.includes(t))) return false;
        const shown = node.seen || clipToVisible(node.el, node.box || boxOf(node.el), ctx.clips);
        return shown.w > 0 && shown.h > 0;
      });
      if (fits.length === 1) soleFit = { ref: refFor(fits[0].node.el), role: fits[0].node.role, name: clip(fits[0].node.name, 120) };
      scored = loose.slice(0, 8);
      closest = scored.length > 0;
    }
    const scoreOf = new Map(scored.map((entry) => [entry.node, entry.score]));
    // The same thing found twice, a wrapper and the control inside it with the same name (Google's
    // calendar cell and its button): only the inner one is listed, so naming it is not a tie.
    const sameName = new Map();
    for (const { node } of scored) {
      if (!node.el || node.role === 'text' || !node.name) continue;
      if (!sameName.has(node.name)) sameName.set(node.name, []);
      sameName.get(node.name).push(node);
    }
    const wrapsTwin = (node) => node.role !== 'text' && !!node.name &&
      (sameName.get(node.name) || []).some((o) => o.el !== node.el && o.interactive && node.el.contains(o.el));

    const seen = new Set();
    const named = new Set();
    const matches = [];
    for (const { node } of scored) {
      const el = node.el;
      if (!el || seen.has(el) || wrapsTwin(node)) continue;
      // A label's text names its control; listing both would be the same thing twice.
      if (node.role === 'text' && named.has(node.name)) continue;
      seen.add(el);
      if (node.role !== 'text' && node.name) named.add(node.name);
      let box = node.box || boxOf(el);
      let shown = node.seen;
      if (node.textNode) { box = textBox(node.textNode); shown = clipToVisible(node.textNode, box, ctx.clips); }
      if (!shown) shown = clipToVisible(el, box, ctx.clips);
      const visible = shown.w > 0 && shown.h > 0;
      const at = visible ? shown : box;
      matches.push({
        ref: refFor(el),
        role: node.role,
        name: clip(node.name || '', 120),
        attrs: (node.attrs || []).filter((a) => !a.startsWith('options=') && !a.startsWith('{{cis-frame:') && a !== 'offscreen').slice(0, 4),
        score: Math.round(scoreOf.get(node) * 100) / 100,
        x: Math.round(at.x + at.w / 2),
        y: Math.round(at.y + at.h / 2),
        visible,
        inDialog: inOpenDialog(el),
      });
    }
    return { matches: matches.slice(0, 20), total: matches.length, closest, soleFit, foreignFrames: Array.from(document.querySelectorAll('iframe, frame')).filter(isForeignFrame).length };
  }

  // ------------------------------------------------------------------ page text

  function composedText(el, out) {
    for (const child of childNodesOf(el)) {
      if (child.nodeType === 3) { const t = collapse(child.nodeValue); if (t) out.push(t); continue; }
      if (child.nodeType !== 1 || SKIP_TAGS.has(child.localName) || child === overlay.host) continue;
      if (winOf(child).getComputedStyle(child).display === 'none') continue;
      composedText(child, out);
    }
    return out;
  }

  function frameTexts(root, depth) {
    const out = [];
    if (!root || depth > 3) return out;
    for (const frame of Array.from(root.querySelectorAll('iframe, frame')).slice(0, 30)) {
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.body) continue;
      const box = frame.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const inner = [collapseLines(doc.body.innerText || '')].concat(frameTexts(doc.body, depth + 1)).filter(Boolean).join('\n\n');
      if (!inner) continue;
      const label = collapse(frame.getAttribute('title') || frame.getAttribute('name') || frame.id || '');
      out.push(`[frame${label ? ' ' + JSON.stringify(clip(label, 60)) : ''}]\n${inner}`);
    }
    return out;
  }
  const collapseLines = (t) => String(t).replace(/[ \t\f\v]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  // Text parked off the page's left or top edge (left: -9999px), which a person never sees:
  // Amazon's "Test: ..." labels, skip links. Screen-reader text clipped in place is kept, since it
  // often carries the meaning (Amazon's full prices, icon buttons' names).
  function parkedTexts(root) {
    const win = winOf(root);
    const all = root.getElementsByTagName('*');
    const taken = [];
    for (let i = 0; i < all.length && i < 30000; i++) {
      const el = all[i];
      if (taken.length && taken[taken.length - 1].contains(el)) continue;
      const r = el.getBoundingClientRect();
      // Window coordinates first, which is cheap: off the page means off the window too.
      if (!(r.right < -500 || r.bottom < -500)) continue;
      const cs = win.getComputedStyle(el);
      if (cs.position === 'absolute') {
        if (r.right + win.scrollX >= -500 && r.bottom + win.scrollY >= -500) continue; // only scrolled past
      } else if (cs.position !== 'fixed') continue;
      taken.push(el);
    }
    // Where each one sits in the page, as a share of all elements: used to tell a parked "Cart"
    // from the visible "Cart" with the same text.
    const total = Math.min(all.length, 30000) || 1;
    const index = new Map();
    if (taken.length) for (let i = 0; i < total; i++) if (taken.includes(all[i])) index.set(all[i], i);
    return taken.map((el) => ({ text: collapseLines(el.innerText || ''), at: (index.get(el) || 0) / total })).filter((p) => p.text.length >= 2);
  }
  // Takes each parked text out once. Only a copy standing on its own counts (after a line break,
  // a space or the text taken out just before it; not inside "Wholesale"), and of those the one
  // nearest to where the element sits in the page.
  function withoutParked(text, root) {
    const parked = parkedTexts(root);
    let lastCut = -1;
    for (const { text: t, at } of parked) {
      const want = at * text.length;
      let best = -1;
      for (let i = text.indexOf(t); i >= 0; i = text.indexOf(t, i + 1)) {
        const before = i === 0 || i === lastCut || /\s/.test(text[i - 1]);
        const end = i + t.length;
        const after = end === text.length || /\s/.test(text[end]) || parked.some((o) => o.text !== t && text.startsWith(o.text, end));
        if (before && after && (best < 0 || Math.abs(i - want) < Math.abs(best - want))) best = i;
      }
      if (best >= 0) { text = text.slice(0, best) + text.slice(best + t.length); lastCut = best; }
    }
    return text;
  }

  // Web components keep their text in shadow roots, which innerText skips: MDN's code examples
  // read as nothing. Each element whose text lives only in its shadow root gets that text put
  // back where it stands, after the light text just before it (found again in `text`, moving
  // forward from the last one put back), or at the end when that text cannot be found.
  function shadowRootText(sr) {
    return Array.from(sr.children).filter((c) => !SKIP_TAGS.has(c.localName) && isShown(c)).map((c) => c.innerText || '').join('\n');
  }
  // A code editor's gutter reads as a column of line numbers ("1\n2\n3\n..."): left out.
  function withoutLineNumbers(t) {
    const lines = t.split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === '1') {
        let n = 1;
        while (i + n < lines.length && lines[i + n].trim() === String(n + 1)) n++;
        // A gutter stands beside as many lines of code as it counts; a program's output "1 2 3" does not.
        const rest = lines.slice(i + n);
        if (n >= 3 && rest.length >= n && rest[0].trim() && !/^\d+$/.test(rest[0].trim())) { i += n - 1; continue; }
      }
      out.push(lines[i]);
    }
    return out.join('\n');
  }
  function withShadowText(text, root, depth) {
    if (depth > 3) return text;
    const hosts = [];
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length && i < 30000 && hosts.length < 60; i++) {
      const el = all[i];
      if (!el.localName.includes('-') || !shadowOf(el)) continue;
      if (hosts.length && hosts[hosts.length - 1].contains(el)) continue;
      if (collapse(el.innerText || '') || !isShown(el)) continue;
      hosts.push(el);
    }
    if (!hosts.length) return text;
    // Where each one goes is found in the text as it was, each after the one before it;
    // the texts are put in afterwards, from the last.
    const puts = [];
    const tail = [];
    let prevStart = 0;
    let prevEnd = 0;
    for (const host of hosts) {
      const sr = shadowOf(host);
      const inner = collapseLines(withoutLineNumbers(withShadowText(shadowRootText(sr), sr, depth + 1)));
      if (inner.length < 2) continue;
      // The last words of light text before this element.
      let before = '';
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      walk.currentNode = host;
      for (let n = walk.previousNode(); n && before.length < 80; n = walk.previousNode()) {
        const parent = n.parentElement;
        if (!parent || SKIP_TAGS.has(parent.localName) || !collapse(n.nodeValue) || !isShown(parent)) continue;
        before = collapse(n.nodeValue) + ' ' + before;
      }
      const words = collapse(before).split(' ').filter(Boolean).slice(-8);
      let at = words.length ? -1 : prevEnd;
      for (const take of [words.length, 3]) {
        if (at >= 0 || !take || take > words.length) continue;
        const re = new RegExp(words.slice(-take).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'ig'); // pieces may meet with no space ("$38<sup>.99</sup>")
        re.lastIndex = prevStart;
        for (let m = re.exec(text); m; m = re.exec(text)) {
          if (m.index + m[0].length >= prevEnd) { at = m.index + m[0].length; prevStart = m.index; break; }
          re.lastIndex = m.index + 1;
        }
      }
      if (at < 0) { tail.push(inner); continue; }
      prevEnd = at;
      puts.push({ at, inner });
    }
    for (let k = puts.length - 1; k >= 0; k--) text = text.slice(0, puts[k].at) + '\n' + puts[k].inner + '\n' + text.slice(puts[k].at);
    return tail.length ? text + '\n\n' + tail.join('\n\n') : text;
  }

  function pageText(params) {
    const p = params || {};
    const maxChars = Math.max(500, Math.min(Number(p.maxChars) || 50000, 1000000));
    const body = document.body;
    if (!body) return { title: document.title, url: location.href, source: 'none', text: '', truncated: false };
    // One part of the page (ref_id), or the article or main region when there is one, else the body.
    const scoped = p.refId ? elementFor(p.refId) : null;
    const bodyText = scoped ? '' : body.innerText || '';
    let source = scoped ? `${p.refId}` : 'body';
    let text = scoped ? scoped.innerText || scoped.textContent || '' : bodyText;
    let best = scoped;
    if (!scoped) {
      let bestLength = 0;
      for (const candidate of document.querySelectorAll('article, main, [role="main"]')) {
        const length = (candidate.innerText || '').length;
        if (length > bestLength) { best = candidate; bestLength = length; }
      }
      if (best && bestLength > 600 && bestLength > bodyText.length * 0.35) { source = best.localName; text = best.innerText; }
    }
    const within = source === 'body' ? body : best;
    text = withoutParked(text, within);
    text = withShadowText(text, within, 0);
    // innerText leaves out what a text box holds. A long one is often the page's content itself:
    // GitHub shows a file's code through one, its drawn lines being hidden from reading.
    // Only boxes that show the page's own text (read-only, or still holding what the page loaded with):
    // what a person typed, a draft message say, stays out.
    const pagesOwn = (t) => t.readOnly || t.getAttribute('aria-readonly') === 'true' || t.value === t.defaultValue;
    const boxes = Array.from(within.querySelectorAll('textarea')).filter((t) => t.value.length >= 200 && isShown(t) && pagesOwn(t)).slice(0, 5);
    for (const t of boxes) {
      const label = collapse(ariaName(t) || controlName(t) || '');
      text += `\n\n[text box${label ? ' ' + JSON.stringify(clip(label, 60)) : ''}]\n${t.value}`;
    }
    if (!scoped && text.trim().length < 200) {
      // Pages built from web components keep their text in shadow roots, which innerText skips.
      const deep = composedText(body, []).join('\n');
      if (deep.length > text.trim().length * 1.5) { text = deep; source = 'body (including shadow roots)'; }
    }
    // innerText stops at a frame's edge. Frames from this same site are read too; frames
    // from other sites cannot be read from here (read_page lists what is in them).
    const root = source === 'body' || source.startsWith('body ') ? body : best;
    const framed = frameTexts(root, 0);
    if (framed.length) { text = (text.trim() ? text + '\n\n' : '') + framed.join('\n\n'); if (source === 'body') source = 'body (including frames)'; }
    text = text.replace(/[ \t\f\v]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    // Reading a long page from the middle: from a heading or phrase, or on from where a cut answer stopped.
    const total = text.length;
    let start = 0;
    if (p.from != null && String(p.from).trim()) {
      const words = foldQuotes(collapse(String(p.from))).split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const m = new RegExp(words.join('\\s+'), 'i').exec(foldQuotes(text));
      if (!m) return { title: document.title, url: location.href, source, text: '', truncated: false, total, notFound: String(p.from) };
      start = m.index;
    } else if (Number(p.offset) > 0) {
      start = Math.min(Math.floor(Number(p.offset)), total);
    }
    text = text.slice(start);
    const truncated = text.length > maxChars;
    if (truncated) text = text.slice(0, maxChars);
    return { title: document.title, url: location.href, source, text, truncated, start, end: start + text.length, total };
  }

  // ------------------------------------------------------------------ PDFs
  //
  // A PDF shows no text to innerText: Safari draws it in a plugin. pdfSource finds the PDF a page
  // shows (the page itself, or the largest embed, object or same-site frame holding one), and
  // pdfBytes fetches it from here, inside the page, so the person's sign-in and the page's own
  // blob: links work. The bridge reads the text on the Mac.

  const PDF_MAX_BYTES = 30 * 1024 * 1024;
  const PDF_CHUNK = 3 * 1024 * 1024;
  const pdfCache = { src: '', bytes: null };

  function pdfSource() {
    if (document.contentType === 'application/pdf') return { src: location.href, whole: true };
    const looksPdf = (type, url) => /application\/pdf/i.test(type || '') || /\.pdf([?#]|$)/i.test(url || '');
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('embed, object, iframe')) {
      const url = el.localName === 'object' ? el.data : el.src;
      if (!url || !looksPdf(el.type, url)) continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(r.width, 1) * Math.max(r.height, 1);
      if (area > bestArea) { best = url; bestArea = area; }
    }
    return best ? { src: best, whole: false } : null;
  }

  // The whole body of a link, fetched here in the page with the person's sign-in. Refused from
  // its size before it is downloaded, and, when the site does not say, as soon as more than
  // `max` bytes have come. { bytes, type, disposition } or { error }.
  async function fetchAll(src, max, what, limitWords) {
    let res;
    try { res = await fetch(src, { credentials: 'include' }); } catch (e) { return { error: 'The ' + what + ' could not be fetched from the page (' + (e && e.message || e) + ').' }; }
    if (!res.ok) return { error: 'The ' + what + ' could not be fetched: the site answered ' + res.status + '.' };
    const tooBig = (n) => ({ error: 'The ' + what + ' is ' + Math.round(n / 1048576) + ' MB; ' + limitWords });
    const said = Number(res.headers.get('content-length'));
    if (said > max) { try { res.body && res.body.cancel(); } catch (e) { /* closed */ } return tooBig(said); }
    let bytes;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (got > max) { try { reader.cancel(); } catch (e) { /* closed */ } return tooBig(got); }
        parts.push(value);
      }
      bytes = new Uint8Array(got);
      let at = 0;
      for (const part of parts) { bytes.set(part, at); at += part.length; }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > max) return tooBig(bytes.length);
    }
    return { bytes, type: String(res.headers.get('content-type') || ''), disposition: String(res.headers.get('content-disposition') || '') };
  }

  function pieceOf(all, offset, size) {
    const from = Math.max(0, Number(offset) || 0);
    const part = all.subarray(from, Math.min(from + size, all.length));
    let bin = '';
    for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    return { data: btoa(bin), offset: from, end: from + part.length, total: all.length };
  }

  async function pdfBytes(params) {
    const p = params || {};
    const src = String(p.src || '');
    if (pdfCache.src !== src || !pdfCache.bytes) {
      pdfCache.src = ''; pdfCache.bytes = null;
      const got = await fetchAll(src, PDF_MAX_BYTES, 'PDF', 'Claufari reads PDFs up to 30 MB.');
      if (got.error) return { error: got.error };
      pdfCache.src = src; pdfCache.bytes = got.bytes;
    }
    const r = pieceOf(pdfCache.bytes, p.offset, PDF_CHUNK);
    if (r.end >= r.total) { pdfCache.src = ''; pdfCache.bytes = null; }
    return r;
  }

  // save_download of a link (not a file the page made in memory): its bytes, in pieces.
  const DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
  const downloadCache = { src: '', got: null };

  async function downloadBytes(params) {
    const p = params || {};
    const src = String(p.src || '');
    if (downloadCache.src !== src || !downloadCache.got) {
      downloadCache.src = ''; downloadCache.got = null;
      const got = await fetchAll(src, DOWNLOAD_MAX_BYTES, 'file', 'save_download saves files up to 50 MB.');
      if (got.error) return { error: got.error };
      downloadCache.src = src; downloadCache.got = got;
    }
    const got = downloadCache.got;
    const r = pieceOf(got.bytes, p.offset, PDF_CHUNK);
    r.type = got.type.slice(0, 200);
    r.disposition = got.disposition.slice(0, 500);
    if (r.end >= r.total) { downloadCache.src = ''; downloadCache.got = null; }
    return r;
  }

  // ------------------------------------------------------------------ hit testing

  function elementAtPoint(x, y) {
    let doc = document;
    let ox = 0;
    let oy = 0;
    let el = null;
    for (let i = 0; i < 20; i++) {
      const stack = doc.elementsFromPoint ? doc.elementsFromPoint(x - ox, y - oy) : [doc.elementFromPoint(x - ox, y - oy)];
      let hit = stack.find((n) => n && n !== overlay.host) || null;
      if (!hit) break;
      for (let j = 0; j < 20; j++) {
        const sr = shadowOf(hit);
        if (!sr || !sr.elementFromPoint) break;
        const inner = sr.elementFromPoint(x - ox, y - oy);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      el = hit;
      if (hit.localName === 'iframe' || hit.localName === 'frame') {
        let inner = null;
        try { inner = hit.contentDocument; } catch (e) { inner = null; }
        if (!inner) break;
        const r = hit.getBoundingClientRect();
        ox += r.left + hit.clientLeft;
        oy += r.top + hit.clientTop;
        doc = inner;
        continue;
      }
      break;
    }
    return { el, x: x - ox, y: y - oy, topX: x, topY: y };
  }

  const nameFor = (el) => ariaName(el) || controlName(el) || fallbackName(el) || clip(collapse(el.innerText || el.textContent || ''), 60);
  function describe(el) {
    if (!el || el.nodeType !== 1) return 'the page';
    const role = roleOf(el) || el.localName;
    const name = nameFor(el);
    if (role !== 'generic') return name ? `${role} ${quote(clip(name, 60))}` : `${role} <${el.localName}>`;
    const id = el.id ? '#' + el.id : '';
    return name ? `<${el.localName}${id}> ${quote(clip(name, 60))}` : `<${el.localName}${id}>`;
  }

  // Resolve a target given as a ref (scrolled into view first) or as a viewport point.
  function resolveTarget(p) {
    if (p.ref) {
      const el = elementFor(p.ref);
      if (isForeignFrame(el)) {
        const seenFrame = clipToVisible(el, boxOf(el));
        if (!(seenFrame.w > 8 && seenFrame.h > 8)) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        throw new Elsewhere(tokenFor(el), el.clientWidth / 2, el.clientHeight / 2);
      }
      let box = boxOf(el);
      let seen = clipToVisible(el, box);
      // Bring it into view unless a comfortable part of it already is.
      const enough = seen.w >= Math.min(box.w, 12) && seen.h >= Math.min(box.h, 12) && seen.w > 0 && seen.h > 0;
      if (!enough) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        box = boxOf(el);
        seen = clipToVisible(el, box);
      }
      // Fixed or absolutely placed elements can escape an ancestor's clip: fall back to the plain box.
      const aim = seen.w > 0 && seen.h > 0 ? seen : box;
      const topX = aim.x + Math.min(aim.w / 2, Math.max(aim.w - 1, 0));
      const topY = aim.y + Math.min(aim.h / 2, Math.max(aim.h - 1, 0));
      const o = frameOffset(el);
      const onScreen = topX >= 0 && topY >= 0 && topX <= window.innerWidth && topY <= window.innerHeight;
      const hit = aim.w > 0 && aim.h > 0 && onScreen ? elementAtPoint(topX, topY).el : null;
      let note = '';
      let target = el;
      if (hit && (containsComposed(el, hit) || containsComposed(hit, el))) {
        if (containsComposed(el, hit)) target = hit; // the innermost thing under the pointer, as a real click would hit
      } else if (hit) {
        note = `Another element (${describe(hit)}) is on top of it at that point; the event was sent to the referenced element anyway.`;
      } else if (box.w === 0 && box.h === 0) {
        note = 'The element has no visible box; the event was sent to it directly.';
      }
      return { el: target, refEl: el, x: topX - o.x, y: topY - o.y, topX, topY, note };
    }
    if (!Array.isArray(p.point) || p.point.length !== 2 || !p.point.every((n) => Number.isFinite(Number(n)))) {
      throw new Error('This action needs either "ref" or "coordinate": [x, y].');
    }
    const x = Number(p.point[0]);
    const y = Number(p.point[1]);
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
      throw new Error(`(${Math.round(x)}, ${Math.round(y)}) is outside the page's viewport (${window.innerWidth}x${window.innerHeight}). Take a new screenshot, or scroll first.`);
    }
    const at = elementAtPoint(x, y);
    if (!at.el) throw new Error(`Nothing is at (${Math.round(x)}, ${Math.round(y)}).`);
    if (isForeignFrame(at.el)) {
      const r = at.el.getBoundingClientRect();
      throw new Elsewhere(tokenFor(at.el), at.x - r.left - at.el.clientLeft, at.y - r.top - at.el.clientTop);
    }
    return { el: at.el, refEl: at.el, x: at.x, y: at.y, topX: x, topY: y, note: '' };
  }

  // ------------------------------------------------------------------ synthetic pointer

  const NON_BUBBLING = new Set(['mouseenter', 'mouseleave', 'pointerenter', 'pointerleave']);

  function parseModifiers(text) {
    const m = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    for (const part of String(text || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean)) {
      if (part === 'ctrl' || part === 'control') m.ctrlKey = true;
      else if (part === 'shift') m.shiftKey = true;
      else if (part === 'alt' || part === 'option' || part === 'opt') m.altKey = true;
      else if (part === 'cmd' || part === 'meta' || part === 'command' || part === 'win' || part === 'windows' || part === 'super') m.metaKey = true;
    }
    return m;
  }

  function pointerEvent(el, type, x, y, extra) {
    const win = winOf(el);
    const init = Object.assign({
      bubbles: !NON_BUBBLING.has(type), cancelable: !NON_BUBBLING.has(type), composed: true, view: win,
      clientX: x, clientY: y, screenX: x + (win.screenX || 0), screenY: y + (win.screenY || 0), button: 0, buttons: 0, detail: 0,
    }, extra || {});
    let ev;
    if (type.startsWith('pointer') && win.PointerEvent) {
      ev = new win.PointerEvent(type, Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: init.buttons ? 0.5 : 0 }, init));
    } else if (type === 'wheel') {
      ev = new win.WheelEvent(type, init);
    } else if (type.startsWith('drag') || type === 'drop') {
      ev = new win.DragEvent(type, init);
    } else {
      ev = new win.MouseEvent(type, init);
    }
    return el.dispatchEvent(ev);
  }

  let hovered = null; // WeakRef of the element the synthetic pointer is over

  function ancestorsOf(el) {
    const list = [];
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) list.push(n);
    return list;
  }

  // CSS :hover cannot be set from a script, so a menu or caption that shows on :hover stayed hidden
  // (a benchmark against Claude in Chrome, 2026-11-29). The page's :hover rules are copied with
  // :hover swapped for an attribute, which is set on the element under the pointer and everything
  // that holds it, as :hover itself is. Stylesheets from another site cannot be read.
  const HOVER_ATTR = 'data-claufari-hover';
  let hoverUnreadable = 0;
  function hoverRules(doc) {
    const out = [];
    let unreadable = 0;
    const swap = (sel) => sel.replace(/:hover(?![\w-])/g, `[${HOVER_ATTR}]`);
    // A rule nested in another (`.btn { &:hover {...} }`) means its selector inside the parent's:
    // "&" is the parent, and a part without "&" is a descendant of it. Copied out on its own,
    // "&" would mean the whole page.
    const resolve = (sel, parent) => {
      if (!parent) return sel;
      const parts = [];
      let depth = 0; let start = 0;
      for (let i = 0; i < sel.length; i++) {
        const c = sel[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (c === ',' && depth === 0) { parts.push(sel.slice(start, i)); start = i + 1; }
      }
      parts.push(sel.slice(start));
      return parts.map((p) => {
        p = p.trim();
        return p.includes('&') ? p.replace(/&/g, `:is(${parent})`) : `:is(${parent}) ${p}`;
      }).join(', ');
    };
    const walk = (rules, parent) => {
      const parts = [];
      for (const rule of Array.from(rules || [])) {
        if (rule.selectorText !== undefined) {
          const full = resolve(rule.selectorText, parent);
          if (full.includes(':hover') && rule.style && rule.style.length) parts.push(swap(full) + '{' + rule.style.cssText + '}');
          if (rule.cssRules && rule.cssRules.length) parts.push(walk(rule.cssRules, full));
        } else if (rule.cssRules) {
          // @media, @supports, @container, @layer...: kept around what is inside, with the rule's own header.
          const inner = walk(rule.cssRules, parent);
          const head = (rule.cssText || '').split('{')[0].trim();
          if (inner) parts.push(head.startsWith('@') ? head + '{' + inner + '}' : inner);
        } else if (parent && parent.includes(':hover') && rule.style && rule.style.length) {
          // Declarations directly inside a nested @media belong to the rule around it.
          parts.push(swap(parent) + '{' + rule.style.cssText + '}');
        }
      }
      return parts.filter(Boolean).join('\n');
    };
    for (const sheet of Array.from(doc.styleSheets)) {
      if (sheet.ownerNode && sheet.ownerNode.id === 'claufari-hover-styles') continue;
      let rules;
      try { rules = sheet.cssRules; } catch (e) { unreadable++; continue; }
      const text = walk(rules, '');
      if (text) out.push(text);
    }
    return { text: out.join('\n'), unreadable };
  }
  // Takes the hover look off again: when a shared tab is handed back, nothing of it stays.
  function hoverClear() {
    hovered = null;
    for (const n of Array.from(document.querySelectorAll(`[${HOVER_ATTR}]`))) n.removeAttribute(HOVER_ATTR);
    const style = document.getElementById('claufari-hover-styles');
    if (style) style.remove();
    return { cleared: true };
  }
  function applyHover(el) {
    const doc = el.ownerDocument;
    try {
      for (const n of Array.from(doc.querySelectorAll(`[${HOVER_ATTR}]`))) n.removeAttribute(HOVER_ATTR);
      const { text, unreadable } = hoverRules(doc);
      hoverUnreadable = unreadable;
      let style = doc.getElementById('claufari-hover-styles');
      if (!text) { if (style) style.remove(); return; }
      if (!style) { style = doc.createElement('style'); style.id = 'claufari-hover-styles'; (doc.head || doc.documentElement).appendChild(style); }
      if (style.textContent !== text) style.textContent = text;
      for (const n of ancestorsOf(el)) if (n.ownerDocument === doc) n.setAttribute(HOVER_ATTR, '');
    } catch (e) { /* the page keeps its own look */ }
  }

  function hoverTo(el, x, y, mods) {
    const previous = hovered && hovered.deref();
    if (previous !== el) applyHover(el);
    if (previous !== el) {
      const nextChain = ancestorsOf(el);
      if (previous && previous.isConnected) {
        const px = x;
        const py = y;
        pointerEvent(previous, 'pointerout', px, py, Object.assign({ relatedTarget: el }, mods));
        pointerEvent(previous, 'mouseout', px, py, Object.assign({ relatedTarget: el }, mods));
        for (const n of ancestorsOf(previous)) {
          if (nextChain.includes(n)) break;
          pointerEvent(n, 'pointerleave', px, py, Object.assign({ relatedTarget: el }, mods));
          pointerEvent(n, 'mouseleave', px, py, Object.assign({ relatedTarget: el }, mods));
        }
      }
      const prevChain = previous && previous.isConnected ? ancestorsOf(previous) : [];
      pointerEvent(el, 'pointerover', x, y, Object.assign({ relatedTarget: previous || null }, mods));
      pointerEvent(el, 'mouseover', x, y, Object.assign({ relatedTarget: previous || null }, mods));
      for (const n of nextChain.filter((a) => !prevChain.includes(a)).reverse()) {
        pointerEvent(n, 'pointerenter', x, y, Object.assign({ relatedTarget: previous || null }, mods));
        pointerEvent(n, 'mouseenter', x, y, Object.assign({ relatedTarget: previous || null }, mods));
      }
      hovered = new WeakRef(el);
    }
    pointerEvent(el, 'pointermove', x, y, mods);
    pointerEvent(el, 'mousemove', x, y, mods);
  }

  const CLICK_FOCUSABLE = 'input:not([type="hidden"]), textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [tabindex], iframe, summary';

  function placeCaret(root, x, y) {
    const doc = root.ownerDocument;
    const sel = winOf(root).getSelection();
    let range = null;
    try { range = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null; } catch (e) { range = null; }
    if (!range || !root.contains(range.startContainer)) {
      if (sel.rangeCount && root.contains(sel.anchorNode)) return; // keep the caret the editor already has
      range = doc.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Inside a frame from another site WebKit ignores focus() until a person has interacted
  // with that frame. There the field Claude clicked is remembered instead, the page is told
  // about it with focus events, and text is put in directly.
  let virtualFocus = null;
  function fireFocus(el, type, bubbles) {
    try { el.dispatchEvent(new (winOf(el).FocusEvent)(type, { bubbles, composed: true, view: winOf(el) })); } catch (e) { /* ignore */ }
  }
  function setVirtualFocus(el) {
    const previous = virtualFocus && virtualFocus.deref();
    if (previous === el) return;
    if (previous && previous.isConnected) { fireFocus(previous, 'focusout', true); fireFocus(previous, 'blur', false); }
    virtualFocus = el ? new WeakRef(el) : null;
    if (el) { fireFocus(el, 'focusin', true); fireFocus(el, 'focus', false); }
  }

  // What pressing the mouse button does by default: move focus and the caret.
  function focusFromPointer(el, x, y) {
    const doc = el.ownerDocument;
    const target = closestComposed(el, (n) => n.matches(CLICK_FOCUSABLE) || n.isContentEditable);
    const active = deepActive(doc);
    if (target && !target.disabled) {
      const focusEl = target.isContentEditable ? editableRoot(target) : target;
      if (active !== focusEl) {
        try { focusEl.focus({ preventScroll: true }); } catch (e) { /* not focusable after all */ }
        setVirtualFocus(deepActive(doc) === focusEl ? null : focusEl);
        if (isTextControl(focusEl) && SELECTABLE_INPUT_TYPES.has(focusEl.localName === 'textarea' ? '' : inputType(focusEl))) {
          try { const n = focusEl.value.length; focusEl.setSelectionRange(n, n); } catch (e) { /* no selection API for this type */ }
        }
      }
      if (focusEl.isContentEditable) placeCaret(focusEl, x, y);
    } else {
      setVirtualFocus(null);
      if (active && active !== doc.body && active !== doc.documentElement && !containsComposed(active, el)) {
        try { active.blur(); } catch (e) { /* nothing to blur */ }
      }
    }
  }

  function selectWordAt(el, x, y) {
    if (isTextControl(el)) {
      try {
        const value = el.value;
        const pos = el.selectionStart == null ? value.length : el.selectionStart;
        let a = pos;
        let b = pos;
        while (a > 0 && /\S/.test(value[a - 1])) a--;
        while (b < value.length && /\S/.test(value[b])) b++;
        el.setSelectionRange(a, b);
      } catch (e) { /* type without selection */ }
      return;
    }
    const doc = el.ownerDocument;
    const sel = winOf(el).getSelection();
    try {
      const range = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null;
      if (!range) return;
      sel.removeAllRanges();
      sel.addRange(range);
      sel.modify('move', 'backward', 'word');
      sel.modify('extend', 'forward', 'word');
    } catch (e) { /* selection not available here */ }
  }

  function selectBlockAt(el) {
    if (isTextControl(el)) { try { el.select(); } catch (e) { /* ignore */ } return; }
    const block = closestComposed(el, (n) => { const d = winOf(n).getComputedStyle(n).display; return !d.startsWith('inline') && d !== 'contents'; }) || el;
    try {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(block);
      const sel = winOf(el).getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) { /* ignore */ }
  }

  // ---- real clicks
  //
  // A click sent from script is not "trusted". When the person has switched real clicks on,
  // the element is instead pressed from outside the browser, through macOS Accessibility, by
  // Claufari's helper: the page then receives genuine mousedown, mouseup and click. The click
  // is done in two steps. click() prepares: it moves the pointer, sends pointerdown and marks
  // the element with a random class so the helper can find it. finishClick() cleans up, and
  // if the helper could not press the element it sends the simulated rest instead.

  // Things that are pressed as a whole. Where the exact spot matters (a slider, a canvas), or
  // a system picker would open, the click stays simulated.
  const PRESSABLE = 'a[href], button, input, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"]';
  const NOT_PRESSED_TYPES = new Set(['file', 'range', 'color', 'date', 'datetime-local', 'month', 'week', 'time', 'image']);
  const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);
  const pendingPress = new Map(); // marker -> what finishClick needs

  function pressableFor(target, el, byRef) {
    if (closestComposed(el, 'select, canvas, video, audio, map, area, object, embed')) return null;
    let hit = closestComposed(el, PRESSABLE);
    if (!hit && byRef) hit = target.refEl || el; // a reference means "this element as a whole"
    if (!hit || hit.disabled || hit.getAttribute('aria-disabled') === 'true') return null;
    const type = hit.localName === 'input' ? (hit.getAttribute('type') || '').toLowerCase() : '';
    if (hit.localName === 'input' && NOT_PRESSED_TYPES.has(type)) return null;
    // Links that want a new tab keep their own handling (the extension opens the tab).
    const anchor = closestComposed(el, 'a[href], area[href]');
    if (anchor) {
      const t = (anchor.getAttribute('target') || '').toLowerCase();
      if (t && !['_self', '_top', '_parent'].includes(t)) return null;
    }
    return { el: hit };
  }

  function newMarker() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return 'cfr-' + Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  // For a moment around a real click, a script on the page may not open a file picker: it
  // would put a system dialog on a window nobody is looking at. page-hook.js enforces this.
  function guardPickers(ms) {
    try { document.documentElement.setAttribute('data-cfr-guard', String(Date.now() + ms)); } catch (e) { /* no document element */ }
  }

  function mark(el) {
    const marker = newMarker();
    const hadClass = el.hasAttribute('class');
    el.classList.add(marker);
    return { marker, hadClass };
  }

  function unmark(el, marker, hadClass) {
    try {
      el.classList.remove(marker);
      if (!hadClass && !el.getAttribute('class')) el.removeAttribute('class');
    } catch (e) { /* the element is gone */ }
  }

  // The simulated press-and-release, as scripted events.
  function simulateClicks(st) {
    const { target, x, y, mods, button, buttons, count } = st;
    let el = st.el;
    let opened = null;
    let prevented = false;
    for (let i = 1; i <= count; i++) {
      if (!(st.skipPointerDown && i === 1)) pointerEvent(el, 'pointerdown', x, y, Object.assign({ button, buttons }, mods));
      const downAllowed = pointerEvent(el, 'mousedown', x, y, Object.assign({ button, buttons, detail: i }, mods));
      if (downAllowed) focusFromPointer(el, x, y);
      if (!el.isConnected) { // the page re-rendered under the pointer between press and release
        const again = elementAtPoint(target.topX, target.topY).el;
        if (again) el = again;
      }
      pointerEvent(el, 'pointerup', x, y, Object.assign({ button, buttons: 0 }, mods));
      pointerEvent(el, 'mouseup', x, y, Object.assign({ button, buttons: 0, detail: i }, mods));
      if (button === 2) {
        pointerEvent(el, 'contextmenu', x, y, Object.assign({ button: 2, buttons: 0 }, mods));
      } else if (button === 1) {
        pointerEvent(el, 'auxclick', x, y, Object.assign({ button: 1, detail: i }, mods));
      } else {
        // Links that want a new tab or window: synthetic clicks cannot open one (the pop-up
        // blocker wants a real user gesture), so the URL is handed to the extension instead.
        const win = winOf(el);
        const anchor = closestComposed(el, 'a[href], area[href]');
        let guard = null;
        if (anchor) {
          const t = (anchor.getAttribute('target') || '').toLowerCase();
          const elsewhere = (t && !['_self', '_top', '_parent'].includes(t)) || mods.metaKey;
          if (elsewhere && /^https?:/i.test(anchor.href)) {
            guard = (ev) => { if (!ev.defaultPrevented) { ev.preventDefault(); opened = anchor.href; } };
            win.addEventListener('click', guard, { once: true });
          }
        }
        const allowed = pointerEvent(el, 'click', x, y, Object.assign({ button: 0, buttons: 0, detail: i }, mods));
        if (guard) win.removeEventListener('click', guard);
        if (!allowed && !opened) prevented = true;
        if (i === 2) { pointerEvent(el, 'dblclick', x, y, Object.assign({ detail: 2 }, mods)); selectWordAt(el, x, y); }
        if (i === 3) selectBlockAt(el);
      }
    }
    return { opened, prevented };
  }

  function controlNotes(target, button, simulated) {
    const notes = [];
    const control = closestComposed(target.refEl, 'select, input[type="file"]');
    if (control && control.localName === 'select' && button === 0) {
      notes.push('This is a native <select>: its menu cannot be opened by a synthetic click. Set it with form_input (ref, value = option text).');
    } else if (control && button === 0) {
      notes.push('This is a file input: its picker cannot be opened by a synthetic click. Use file_upload with this ref.');
    }
    if (button === 2 && simulated) notes.push('Safari\'s own context menu does not open for synthetic clicks; only the page\'s "contextmenu" handlers ran.');
    // A disabled control takes no click: say so, since nothing on the page will change.
    const off = closestComposed(target.refEl, ':disabled');
    const marked = off ? null : closestComposed(target.refEl, '[aria-disabled="true"]');
    if (off) notes.push(`${describe(off)} is disabled, so the click did nothing. Pages often enable a button after a moment or once a form is filled in; read_page shows "disabled" until then.`);
    else if (marked) notes.push(`${describe(marked)} is marked disabled (aria-disabled), so the page may have ignored the click.`);
    return notes;
  }

  function click(p) {
    const target = resolveTarget(p);
    actionTarget = new WeakRef(target.refEl);
    const mods = parseModifiers(p.modifiers);
    const button = p.button === 'right' ? 2 : p.button === 'middle' ? 1 : 0;
    const buttons = button === 2 ? 2 : button === 1 ? 4 : 1;
    const count = Math.max(1, Math.min(Number(p.count) || 1, 3));
    const el = target.el;
    const { x, y } = target;
    const notes = [];
    if (target.note) notes.push(target.note);
    const where = { target: describe(target.refEl), x: Math.round(target.topX), y: Math.round(target.topY) };

    const focusBefore = deepActive(el.ownerDocument);
    hoverTo(el, x, y, mods);
    // A person's click on a disabled control does nothing, but WebKit hands a click made by a
    // script to it all the same: GitHub's Authorize button, disabled for its first seconds, would
    // have run. So nothing is pressed, and the answer says why.
    if (closestComposed(target.refEl, ':disabled')) return Object.assign({ notes: notes.concat(controlNotes(target, button, true)) }, where);
    if (p.holdMs > 0) return heldClick({ target, el, x, y, mods, button, buttons, notes, where, ms: p.holdMs });
    const plain = button === 0 && count === 1 && !mods.ctrlKey && !mods.shiftKey && !mods.altKey && !mods.metaKey;
    const press = p.real && plain ? pressableFor(target, el, !!p.ref) : null;
    if (press) {
      pointerEvent(el, 'pointerdown', x, y, Object.assign({ button, buttons }, mods));
      const { marker, hadClass } = mark(press.el);
      guardPickers(2000);
      const focusMove = followFocus(press.el, focusBefore);
      pendingPress.set(marker, { target, el, pressEl: press.el, hadClass, x, y, mods, button, buttons, count, notes, focusBefore, byRef: !!p.ref, focusMove });
      return Object.assign({ pending: { marker }, notes }, where);
    }
    const out = simulateClicks({ target, el, x, y, mods, button, buttons, count });
    if (p.ref) focusIfMissed(target.refEl, focusBefore);
    return Object.assign({ opened: out.opened, prevented: out.prevented, notes: notes.concat(controlNotes(target, button, true)) }, where);
  }

  // Press, keep the button down for `ms`, then release: a long press, or "hold for 1 second".
  // The helper's real click cannot be held, so this one is always simulated.
  async function heldClick({ target, el, x, y, mods, button, buttons, notes, where, ms }) {
    pointerEvent(el, 'pointerdown', x, y, Object.assign({ button, buttons }, mods));
    const downAllowed = pointerEvent(el, 'mousedown', x, y, Object.assign({ button, buttons, detail: 1 }, mods));
    if (downAllowed) focusFromPointer(el, x, y);
    const start = performance.now();
    try {
      while (performance.now() - start < ms) await nextFrame();
    } finally {
      // Always let go, so the page never thinks the button is still down.
      if (!el.isConnected) el = elementAtPoint(target.topX, target.topY).el || el;
      pointerEvent(el, 'pointerup', x, y, Object.assign({ button, buttons: 0 }, mods));
      pointerEvent(el, 'mouseup', x, y, Object.assign({ button, buttons: 0, detail: 1 }, mods));
    }
    const heldMs = Math.round(performance.now() - start);
    let prevented = false;
    if (button === 2) pointerEvent(el, 'contextmenu', x, y, Object.assign({ button: 2, buttons: 0 }, mods));
    else if (button === 0) prevented = !pointerEvent(el, 'click', x, y, Object.assign({ button: 0, buttons: 0, detail: 1 }, mods));
    return Object.assign({ prevented, heldMs, notes: notes.concat(controlNotes(target, button, true)) }, where);
  }

  // A click on a text field that left the focus where it was, or nowhere, gives the field the
  // focus, as clicking it would. Monaco cancels mousedown over its hidden text box (it focuses
  // the box itself when a person clicks the code it draws), and Claude's next keys went to the
  // field before, or nowhere. A page that moved the focus somewhere else on purpose keeps it.
  function focusIfMissed(field, focusBefore) {
    if (!field || !isTextControl(field) || field.disabled || !field.isConnected) return;
    const doc = field.ownerDocument;
    const now = deepActive(doc);
    if (now === field) return;
    if (now && now !== focusBefore && now !== doc.body && now !== doc.documentElement) return;
    try { field.focus({ preventScroll: true }); } catch (e) { /* not focusable after all */ }
  }

  // Safari's Accessibility press does not move the focus the way a mouse press does. On some
  // pages it leaves the focus in the field being edited, so the page never learns the edit is
  // finished: Reddit's post editor takes in an edit only when it loses focus, and its Save did
  // nothing. On others it focuses the button even when the page cancelled the press, as editor
  // toolbars do to keep the text selected. So, once the genuine mousedown has been through the
  // page, the focus is put where a mouse would leave it. Returns the function that stops this.
  function followFocus(pressEl, focusBefore) {
    const win = winOf(pressEl);
    const doc = pressEl.ownerDocument;
    const onDown = (e) => {
      if (!e.isTrusted || !e.composedPath().includes(pressEl)) return;
      win.removeEventListener('mousedown', onDown, false);
      const active = deepActive(doc);
      if (e.defaultPrevented) {
        // The page kept the focus where it was: give it back if the press took it.
        const keep = focusBefore && focusBefore !== doc.body && focusBefore !== doc.documentElement && focusBefore.isConnected;
        if (keep && active !== focusBefore) { try { focusBefore.focus({ preventScroll: true }); } catch (err) { /* not focusable now */ } }
        return;
      }
      const takesText = pressEl.localName === 'textarea' || pressEl.localName === 'input' || pressEl.isContentEditable;
      if (takesText || !active || active === doc.body || active === doc.documentElement || containsComposed(pressEl, active)) return;
      if (isTextControl(active) || active.isContentEditable) { try { active.blur(); } catch (err) { /* nothing to blur */ } }
    };
    win.addEventListener('mousedown', onDown, false);
    return () => win.removeEventListener('mousedown', onDown, false);
  }

  // Second half of a real click. `ok` says whether the helper pressed the element.
  function finishClick(q) {
    const st = pendingPress.get(q.marker);
    if (!st) return { real: false, opened: null, prevented: false, notes: ['The page changed before the click could be completed.'] };
    pendingPress.delete(q.marker);
    if (st.focusMove) st.focusMove();
    unmark(st.pressEl, q.marker, st.hadClass);
    if (q.ok) {
      // A press gives a single-line field the focus but, as measured, not a textarea. Where the
      // pressed thing takes text and did not end up focused, focus it the way a simulated
      // click would. (The helper is never asked to focus: that brings Safari to the front.)
      const field = st.pressEl;
      const takesText = field.localName === 'textarea' || field.localName === 'input' || field.isContentEditable;
      if (takesText && field.isConnected && deepActive(document) !== field) focusFromPointer(st.el.isConnected ? st.el : field, st.x, st.y);
      if (st.el.isConnected) pointerEvent(st.el, 'pointerup', st.x, st.y, Object.assign({ button: 0, buttons: 0 }, st.mods));
      return { real: true, opened: null, prevented: false, notes: st.notes.concat(controlNotes(st.target, 0, false)) };
    }
    const hidden = q.reason === 'element-not-found' ? whyUnseen(st.pressEl, st.x, st.y) : '';
    const out = simulateClicks(Object.assign({}, st, { skipPointerDown: true }));
    if (st.byRef) focusIfMissed(st.target.refEl, st.focusBefore);
    return { real: false, hidden, opened: out.opened, prevented: out.prevented, notes: st.notes.concat(controlNotes(st.target, 0, true)) };
  }

  // Why macOS Accessibility may not have listed an element, as far as the page can tell.
  function whyUnseen(el, x, y) {
    if (!el || !el.isConnected) return 'the page replaced the element while the helper looked';
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return 'it was outside the visible part of the page';
    if (r.width < 4 || r.height < 4) return `it is only ${Math.round(r.width)}x${Math.round(r.height)} px`;
    const top = document.elementFromPoint(x, y);
    if (top && top !== el && !el.contains(top) && !top.contains(el)) return `${describe(top)} lies over it`;
    if (el.closest('[popover], [role="listbox"], [role="menu"], [role="option"], [role="menuitem"]')) return 'it is in a pop-up list, which Safari often leaves out of what it tells Accessibility';
    if (el.closest('dialog, [role="dialog"], [aria-modal="true"]')) return 'it is in a dialog drawn by the page, which Safari did not list';
    return 'Safari left it out of what it tells Accessibility, as it does for some elements pages draw themselves';
  }

  // For form_input on a field inside a frame from another site: Safari refuses focus from
  // script there until the frame has had a real click. beginInput marks the field so the
  // helper can press it; finishInput takes the mark off again. The text itself is then
  // entered the usual way, which the page receives as genuine input.
  function beginInput(p) {
    const el = elementFor(p.ref);
    const type = el.localName === 'input' ? (el.getAttribute('type') || '').toLowerCase() : '';
    const text = el.localName === 'textarea' || (el.localName === 'input' && TEXT_TYPES.has(type));
    if (!text || el.disabled || el.readOnly) return { pending: null };
    const { marker, hadClass } = mark(el);
    pendingPress.set(marker, { pressEl: el, hadClass, input: true });
    return { pending: { marker } };
  }

  function finishInput(q) {
    const st = pendingPress.get(q.marker);
    if (!st) return { done: false };
    pendingPress.delete(q.marker);
    if (st.focusMove) st.focusMove();
    unmark(st.pressEl, q.marker, st.hadClass);
    return { done: true };
  }

  function hover(p) {
    const target = resolveTarget(p);
    actionTarget = new WeakRef(target.refEl);
    hoverTo(target.el, target.x, target.y, parseModifiers(p.modifiers));
    return {
      target: describe(target.refEl), x: Math.round(target.topX), y: Math.round(target.topY),
      notes: ['Mouse-over handlers ran, and the page\'s :hover styles now apply to it.' + (hoverUnreadable ? ` (${hoverUnreadable} stylesheet(s) from other sites could not be read; :hover styles in them do not apply.)` : '')].concat(target.note ? [target.note] : []),
    };
  }

  // ------------------------------------------------------------------ scrolling

  function scrollerFor(el, dx, dy) {
    for (let n = el; n; n = parentOf(n)) {
      if (n.nodeType !== 1) continue;
      const doc = n.ownerDocument;
      if (n === doc.documentElement || n === doc.body) {
        const root = doc.scrollingElement || doc.documentElement;
        const canY = root.scrollHeight - root.clientHeight > 1;
        const canX = root.scrollWidth - root.clientWidth > 1;
        if ((dy && canY) || (dx && canX) || winOf(n) === window) return root;
        continue; // a frame that cannot scroll: keep climbing out of it
      }
      const cs = winOf(n).getComputedStyle(n);
      const canY = /auto|scroll|overlay/.test(cs.overflowY) && n.scrollHeight - n.clientHeight > 1;
      const canX = /auto|scroll|overlay/.test(cs.overflowX) && n.scrollWidth - n.clientWidth > 1;
      if ((dy && canY) || (dx && canX)) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  function scroll(p) {
    const dx = Number(p.dx) || 0;
    const dy = Number(p.dy) || 0;
    const target = resolveTarget(p);
    let el = target.el;
    const allowed = pointerEvent(el, 'wheel', target.x, target.y, { deltaX: dx, deltaY: dy, deltaMode: 0 });
    let moved = { x: 0, y: 0 };
    let scroller = null;
    if (allowed) {
      for (let i = 0; i < 12 && el; i++) {
        scroller = scrollerFor(el, dx, dy);
        const before = { x: scroller.scrollLeft, y: scroller.scrollTop };
        scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        moved = { x: scroller.scrollLeft - before.x, y: scroller.scrollTop - before.y };
        if (moved.x || moved.y) break;
        const doc = scroller.ownerDocument;
        const isRoot = scroller === (doc.scrollingElement || doc.documentElement);
        if (isRoot && winOf(scroller) === window) break;
        el = parentOf(isRoot ? doc.documentElement : scroller); // chain to the next scrollable ancestor
      }
    }
    const root = document.scrollingElement || document.documentElement;
    return {
      moved,
      handledByPage: !allowed,
      inside: scroller && scroller !== root ? describe(scroller) : 'the page',
      page: { x: Math.round(root.scrollLeft), y: Math.round(root.scrollTop), maxX: Math.max(0, root.scrollWidth - root.clientWidth), maxY: Math.max(0, root.scrollHeight - root.clientHeight) },
    };
  }

  function scrollTo(p) {
    const el = elementFor(p.ref);
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const box = boxOf(el);
    const seen = clipToVisible(el, box);
    const visible = seen.w > 0 && seen.h > 0;
    const at = visible ? seen : box;
    return { target: describe(el), x: Math.round(at.x + at.w / 2), y: Math.round(at.y + at.h / 2), visible };
  }

  // ------------------------------------------------------------------ keyboard and text

  const KEY_ALIASES = {
    enter: 'Enter', return: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: ' ', spacebar: ' ', backspace: 'Backspace', delete: 'Delete', del: 'Delete',
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    pageup: 'PageUp', pagedown: 'PageDown', page_up: 'PageUp', page_down: 'PageDown', home: 'Home', end: 'End', insert: 'Insert', plus: '+', minus: '-',
  };
  const NAMED_KEYS = {
    Enter: ['Enter', 13], Escape: ['Escape', 27], Tab: ['Tab', 9], ' ': ['Space', 32], Backspace: ['Backspace', 8], Delete: ['Delete', 46],
    ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
    PageUp: ['PageUp', 33], PageDown: ['PageDown', 34], Home: ['Home', 36], End: ['End', 35], Insert: ['Insert', 45],
  };
  const PUNCTUATION = {
    '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186],
    "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192],
  };
  const SHIFTED = {
    '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\',
    ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
  };

  function keyInfo(key) {
    if (NAMED_KEYS[key]) return { key, code: NAMED_KEYS[key][0], keyCode: NAMED_KEYS[key][1], printable: key === ' ' };
    const f = /^F(\d{1,2})$/.exec(key);
    if (f) return { key, code: key, keyCode: 111 + Number(f[1]), printable: false };
    if ([...key].length !== 1) return { key, code: '', keyCode: 0, printable: false };
    let shift = false;
    let base = key;
    if (SHIFTED[key]) { base = SHIFTED[key]; shift = true; }
    if (/^[a-z]$/i.test(base)) return { key, code: 'Key' + base.toUpperCase(), keyCode: base.toUpperCase().charCodeAt(0), printable: true, shift: shift || (base !== base.toLowerCase()) };
    if (/^[0-9]$/.test(base)) return { key, code: 'Digit' + base, keyCode: 48 + Number(base), printable: true, shift };
    if (PUNCTUATION[base]) return { key, code: PUNCTUATION[base][0], keyCode: PUNCTUATION[base][1], printable: true, shift };
    return { key, code: '', keyCode: 0, printable: true, shift: false };
  }

  function keyEvent(el, type, info, mods) {
    const win = winOf(el);
    const charCode = type === 'keypress' ? (info.key === 'Enter' ? 13 : info.key.codePointAt(0)) : 0;
    const code = type === 'keypress' ? charCode : info.keyCode;
    const ev = new win.KeyboardEvent(type, {
      key: info.key, code: info.code, location: 0, repeat: false, bubbles: true, cancelable: true, composed: true, view: win,
      ctrlKey: mods.ctrlKey, shiftKey: mods.shiftKey || !!info.shift, altKey: mods.altKey, metaKey: mods.metaKey,
      keyCode: code, which: code, charCode,
    });
    return el.dispatchEvent(ev);
  }

  function execCommand(doc, command, value) {
    try { return doc.execCommand(command, false, value == null ? null : value); } catch (e) { return false; }
  }

  function fireInput(el, inputType, data) {
    const win = winOf(el);
    el.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType, data: data == null ? null : data }));
  }

  // Replace the selection in a text control without the editing commands (used when they refuse).
  function spliceControl(el, text) {
    const win = winOf(el);
    try {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (start == null) throw new Error('no selection');
      el.setRangeText(text, start, end, 'end');
    } catch (e) {
      const proto = el.localName === 'textarea' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.value + text);
    }
    fireInput(el, 'insertText', text);
  }

  function setWholeValue(el, value) {
    const win = winOf(el);
    const proto = el.localName === 'textarea' ? win.HTMLTextAreaElement.prototype : el.localName === 'select' ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    fireInput(el, 'insertReplacementText', String(value));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
  }

  // What a field holds, to tell whether a key the page took for itself changed anything.
  function contentOf(el) {
    if (!el) return '';
    if (isTextControl(el)) return el.value;
    if (isEditable(el)) return editableRoot(el).textContent;
    return '';
  }

  // One turn of the page's event loop. A person's keys arrive in tasks of their own, and editors
  // that update after each key (Lexical, Slate) lost letters, or crashed, when they came in one
  // burst. A message on a channel is not throttled in a hidden window, unlike a timer.
  function nextTask() {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(0);
    });
  }

  // The page's next drawn frame, or at most `cap` ms: games and physics engines (Matter.js) read
  // the mouse once per frame, so a drag whose events all arrive between two frames is never seen.
  // The wait is counted with message-channel turns, which a hidden window does not hold back.
  function nextFrame(cap = 250) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try { requestAnimationFrame(() => finish()); } catch (e) { /* no frames here */ }
      const until = Date.now() + cap;
      const tick = () => { if (done) return; if (Date.now() >= until) finish(); else nextTask().then(tick); };
      tick();
    });
  }

  // A page learns that the selection changed from a selectionchange event, which the browser
  // sends in a later task. Draft.js (TikTok's caption box) keeps its own copy of the selection
  // and inserts where it last saw the caret: text put in straight after a select-all went in
  // front of the old text instead of replacing it (7 Dec 2026). Call before changing the
  // selection; the function it returns waits until the page has seen the change.
  function watchSelection(doc, cap = 250) {
    let seen = false;
    const note = () => { seen = true; };
    doc.addEventListener('selectionchange', note);
    return async () => {
      const until = Date.now() + cap;
      while (!seen && Date.now() < until) await nextTask();
      doc.removeEventListener('selectionchange', note);
      await nextTask(); // and the page's own handler of it has had its turn
    };
  }

  // Runs fn and says whether the browser offered the page an edit (a beforeinput event) meanwhile.
  function offeredEdit(doc, fn) {
    const win = doc.defaultView;
    let offered = false;
    const note = (e) => { if (e.isTrusted) offered = true; };
    win.addEventListener('beforeinput', note, true);
    try { fn(); } finally { win.removeEventListener('beforeinput', note, true); }
    return offered;
  }

  // Safari corrects words as they are typed: "iphone" became "iPhone" and "i" became "I" in X's
  // post box. Claude types exactly what it means, so correction is off on the field while it
  // types, and put back as it was afterwards. Returns what puts it back.
  function holdCorrection(el) {
    const target = isEditable(el) ? editableRoot(el) : isTextControl(el) ? el : null;
    if (!target) return () => {};
    const saved = ['spellcheck', 'autocorrect'].map((name) => [name, target.getAttribute(name)]);
    try { target.setAttribute('spellcheck', 'false'); target.setAttribute('autocorrect', 'off'); } catch (e) { return () => {}; }
    return () => {
      for (const [name, value] of saved) {
        try { if (value == null) target.removeAttribute(name); else target.setAttribute(name, value); } catch (e) { /* gone from the page */ }
      }
    };
  }

  // The textInput event a browser sends just before typed text goes in. React hands it to editors
  // as onBeforeInput, and Draft.js (X's post box) inserts a first letter itself on it: without it
  // the browser's own insertion broke Draft's page and the text came out twice. Safari's default
  // action for it inserts the text, as the browser's typing does. False: the page cancelled it
  // and took the text itself.
  function sendTextInput(el, text) {
    const doc = el.ownerDocument;
    let ev;
    try {
      ev = doc.createEvent('TextEvent');
      ev.initTextEvent('textInput', true, true, doc.defaultView, text);
    } catch (e) { return true; } // no TextEvent here: nothing to tell the page
    return el.dispatchEvent(ev);
  }

  // Insert text where the caret is, the way the browser's own typing does. 'typed': the browser
  // offered the page the edit, or the page took the text itself on textInput, and whatever the
  // page did with it stands (an editor may cancel it and make the change itself, now or a moment
  // later, as Slate and Lexical do; a field may refuse a letter). 'set': the browser could not
  // insert here (no real focus, as in a frame from another site), so the text went in directly.
  // '': nothing here accepts text.
  function insertText(el, text) {
    if (!el) return '';
    const doc = el.ownerDocument;
    if (!(isTextControl(el) ? !(el.readOnly || el.disabled) : isEditable(el))) return '';
    let taken = false;
    const before = contentOf(el);
    if (offeredEdit(doc, () => { taken = !sendTextInput(el, text); }) || taken || contentOf(el) !== before) return 'typed';
    if (isTextControl(el)) {
      if (offeredEdit(doc, () => execCommand(doc, 'insertText', text))) return 'typed';
      const before = el.value;
      spliceControl(el, text);
      return el.value !== before ? 'set' : '';
    }
    if (isEditable(el)) {
      const root = editableRoot(el);
      if (offeredEdit(doc, () => execCommand(doc, 'insertText', text))) return 'typed';
      // No real focus here (a frame from another site): insert at the caret directly.
      try {
        const sel = winOf(el).getSelection();
        let range = sel.rangeCount ? sel.getRangeAt(0) : null;
        if (!range || !root.contains(range.startContainer)) {
          range = doc.createRange();
          range.selectNodeContents(root);
          range.collapse(false);
        }
        range.deleteContents();
        const node = doc.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        fireInput(root, 'insertText', text);
        return 'set';
      } catch (e) {
        return '';
      }
    }
    return '';
  }

  function tabbables(doc) {
    const list = Array.from(doc.querySelectorAll('a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"]'));
    const usable = list.filter((el) => {
      if (el.disabled || el.tabIndex < 0) return false;
      if (el.localName === 'input' && inputType(el) === 'hidden') return false;
      const cs = winOf(el).getComputedStyle(el);
      if (cs.visibility === 'hidden') return false;
      return el.getClientRects().length > 0;
    });
    const positive = usable.filter((el) => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
    return positive.concat(usable.filter((el) => el.tabIndex === 0));
  }

  function moveFocus(doc, direction) {
    const list = tabbables(doc);
    if (!list.length) return;
    const active = doc.activeElement;
    let index = list.indexOf(active);
    if (index < 0) {
      // Start from where the focused node sits in document order.
      index = direction > 0 ? -1 : list.length;
      if (active && active !== doc.body) {
        const after = list.findIndex((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        index = direction > 0 ? (after < 0 ? list.length : after) - 1 : (after < 0 ? list.length : after);
      }
    }
    const next = list[(index + direction + list.length) % list.length];
    try {
      next.focus();
      if (isTextControl(next)) next.select();
    } catch (e) { /* could not focus */ }
  }

  function implicitSubmit(input) {
    const form = input.form;
    if (!form) return;
    const submitter = Array.from(form.elements).find((e) => (e.localName === 'button' && (e.type === 'submit' || !e.getAttribute('type'))) || (e.localName === 'input' && ['submit', 'image'].includes(inputType(e))));
    if (submitter) { if (!submitter.disabled) submitter.click(); return; }
    const fields = Array.from(form.elements).filter((e) => e.localName === 'input' && TEXT_INPUT_TYPES.has(inputType(e)));
    if (fields.length === 1) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
  }

  function moveCaretInControl(el, key, mods) {
    let start;
    let end;
    try { start = el.selectionStart; end = el.selectionEnd; } catch (e) { return; }
    if (start == null) return;
    const length = el.value.length;
    const backward = el.selectionDirection === 'backward';
    let focusPos = backward ? start : end;
    const anchor = backward ? end : start;
    const lineStart = (pos) => el.value.lastIndexOf('\n', pos - 1) + 1;
    const lineEnd = (pos) => { const i = el.value.indexOf('\n', pos); return i < 0 ? length : i; };
    const toLineEdge = mods.metaKey;
    if (key === 'ArrowLeft') focusPos = toLineEdge ? lineStart(focusPos) : (!mods.shiftKey && start !== end ? start : Math.max(0, focusPos - 1));
    else if (key === 'ArrowRight') focusPos = toLineEdge ? lineEnd(focusPos) : (!mods.shiftKey && start !== end ? end : Math.min(length, focusPos + 1));
    else if (key === 'Home') focusPos = lineStart(focusPos);
    else if (key === 'End') focusPos = lineEnd(focusPos);
    else if (key === 'ArrowUp') {
      if (el.localName === 'textarea' && !mods.metaKey) { const ls = lineStart(focusPos); if (ls === 0) focusPos = 0; else { const col = focusPos - ls; const ps = lineStart(ls - 1); focusPos = Math.min(ps + col, ls - 1); } } else focusPos = 0;
    } else if (key === 'ArrowDown') {
      if (el.localName === 'textarea' && !mods.metaKey) { const le = lineEnd(focusPos); if (le === length) focusPos = length; else { const col = focusPos - lineStart(focusPos); focusPos = Math.min(le + 1 + col, lineEnd(le + 1)); } } else focusPos = length;
    }
    try {
      if (mods.shiftKey) el.setSelectionRange(Math.min(anchor, focusPos), Math.max(anchor, focusPos), focusPos < anchor ? 'backward' : 'forward');
      else el.setSelectionRange(focusPos, focusPos);
    } catch (e) { /* type without selection */ }
  }

  function scrollByKey(doc, key, mods) {
    const root = doc.scrollingElement || doc.documentElement;
    const page = Math.max(40, winOf(root).innerHeight * 0.9);
    const map = {
      ArrowDown: [0, 40], ArrowUp: [0, -40], ArrowLeft: [-40, 0], ArrowRight: [40, 0], PageDown: [0, page], PageUp: [0, -page],
      ' ': [0, mods.shiftKey ? -page : page],
    };
    if (key === 'Home' || (key === 'ArrowUp' && mods.metaKey)) root.scrollTo({ top: 0, behavior: 'instant' });
    else if (key === 'End' || (key === 'ArrowDown' && mods.metaKey)) root.scrollTo({ top: root.scrollHeight, behavior: 'instant' });
    else if (map[key]) root.scrollBy({ left: map[key][0], top: map[key][1], behavior: 'instant' });
  }

  // What the key would do if the user pressed it. Returns a short note when the key cannot be honoured.
  function defaultKeyAction(el, info, mods) {
    const doc = el.ownerDocument;
    const key = info.key;
    const text = isTextControl(el);
    const rich = isEditable(el);
    const command = mods.metaKey || mods.ctrlKey;
    const lower = key.toLowerCase();

    if (command && !mods.altKey) {
      if (lower === 'a') { if (text) { try { el.select(); } catch (e) { /* ignore */ } } else execCommand(doc, 'selectAll'); return ''; }
      if (lower === 'z') { execCommand(doc, mods.shiftKey ? 'redo' : 'undo'); return ''; }
      if (lower === 'y') { execCommand(doc, 'redo'); return ''; }
      if (lower === 'c' || lower === 'x') { return execCommand(doc, lower === 'c' ? 'copy' : 'cut') ? '' : 'Safari did not allow the clipboard command without a real key press.'; }
      if (lower === 'v') return 'Paste cannot be triggered from a script. Use the "type" action or form_input to enter the text instead.';
      if (lower === 'b' && rich) { execCommand(doc, 'bold'); return ''; }
      if (lower === 'i' && rich) { execCommand(doc, 'italic'); return ''; }
      if (lower === 'u' && rich) { execCommand(doc, 'underline'); return ''; }
      if (key === 'Backspace' && (text || rich)) {
        if (rich) { try { winOf(el).getSelection().modify('extend', 'backward', 'lineboundary'); } catch (e) { /* ignore */ } execCommand(doc, 'delete'); }
        else { try { const pos = el.selectionStart; const ls = el.value.lastIndexOf('\n', pos - 1) + 1; el.setSelectionRange(ls, el.selectionEnd); } catch (e) { /* ignore */ } if (!execCommand(doc, 'delete')) spliceControl(el, ''); }
        return '';
      }
      if (!key.startsWith('Arrow') && key !== 'Enter') return ''; // other shortcuts belong to the page's own handlers
    }

    switch (key) {
      case 'Enter':
        if (el.localName === 'textarea') { if (!execCommand(doc, 'insertLineBreak')) insertText(el, '\n'); return ''; }
        if (rich) { execCommand(doc, mods.shiftKey ? 'insertLineBreak' : 'insertParagraph'); return ''; }
        if (el.localName === 'input') { const t = inputType(el); if (t === 'checkbox' || t === 'radio' || t === 'file') return ''; if (['button', 'submit', 'reset', 'image'].includes(t)) { el.click(); return ''; } implicitSubmit(el); return ''; }
        if (el.localName === 'button' || el.localName === 'summary' || (el.localName === 'a' && el.hasAttribute('href')) || ['button', 'link', 'menuitem', 'tab', 'option'].includes(el.getAttribute('role'))) { el.click(); return ''; }
        return '';
      case ' ':
        if (text || rich) { insertText(el, ' '); return ''; }
        if (el.localName === 'button' || el.localName === 'summary' || (el.localName === 'input' && ['checkbox', 'radio', 'button', 'submit', 'reset'].includes(inputType(el))) || ['button', 'checkbox', 'switch', 'radio', 'tab', 'menuitem'].includes(el.getAttribute('role'))) { el.click(); return ''; }
        if (el.localName === 'select') return 'A native <select> menu cannot be opened by a synthetic key press. Use form_input.';
        scrollByKey(doc, key, mods);
        return '';
      case 'Tab':
        moveFocus(doc, mods.shiftKey ? -1 : 1);
        return '';
      case 'Backspace':
      case 'Delete': {
        if (!text && !rich) return '';
        const forward = key === 'Delete';
        if (mods.altKey) {
          if (rich) { try { winOf(el).getSelection().modify('extend', forward ? 'forward' : 'backward', 'word'); } catch (e) { /* ignore */ } }
          else { try { const v = el.value; let a = el.selectionStart; let b = el.selectionEnd; if (a === b) { if (forward) { while (b < v.length && /\s/.test(v[b])) b++; while (b < v.length && /\S/.test(v[b])) b++; } else { while (a > 0 && /\s/.test(v[a - 1])) a--; while (a > 0 && /\S/.test(v[a - 1])) a--; } el.setSelectionRange(a, b); } } catch (e) { /* ignore */ } }
        }
        if (!execCommand(doc, forward ? 'forwardDelete' : 'delete') && text) {
          try {
            let a = el.selectionStart; let b = el.selectionEnd;
            if (a === b) { if (forward) b = Math.min(el.value.length, b + 1); else a = Math.max(0, a - 1); }
            el.setRangeText('', a, b, 'end');
            fireInput(el, forward ? 'deleteContentForward' : 'deleteContentBackward', null);
          } catch (e) { /* type without selection */ }
        }
        return '';
      }
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': case 'Home': case 'End': case 'PageUp': case 'PageDown': {
        if (text && key !== 'PageUp' && key !== 'PageDown') { moveCaretInControl(el, key, mods); return ''; }
        if (rich) {
          const sel = winOf(el).getSelection();
          const alter = mods.shiftKey ? 'extend' : 'move';
          const table = {
            ArrowLeft: ['backward', mods.metaKey ? 'lineboundary' : mods.altKey ? 'word' : 'character'], ArrowRight: ['forward', mods.metaKey ? 'lineboundary' : mods.altKey ? 'word' : 'character'],
            ArrowUp: ['backward', mods.metaKey ? 'documentboundary' : 'line'], ArrowDown: ['forward', mods.metaKey ? 'documentboundary' : 'line'],
            Home: ['backward', 'lineboundary'], End: ['forward', 'lineboundary'], PageUp: ['backward', 'paragraph'], PageDown: ['forward', 'paragraph'],
          };
          try { sel.modify(alter, table[key][0], table[key][1]); } catch (e) { /* ignore */ }
          return '';
        }
        if (el.localName === 'select' && (key === 'ArrowUp' || key === 'ArrowDown')) {
          const next = el.selectedIndex + (key === 'ArrowDown' ? 1 : -1);
          if (next >= 0 && next < el.options.length && !el.options[next].disabled) { el.selectedIndex = next; fireInput(el, 'insertReplacementText', el.value); el.dispatchEvent(new (winOf(el).Event)('change', { bubbles: true })); }
          return '';
        }
        if (el.localName === 'input' && inputType(el) === 'radio' && key.startsWith('Arrow')) {
          const group = Array.from(doc.querySelectorAll('input[type="radio"]')).filter((r) => r.name === el.name && r.form === el.form && !r.disabled);
          const next = group[(group.indexOf(el) + (key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1) + group.length) % group.length];
          if (next && next !== el) { next.focus(); next.click(); }
          return '';
        }
        if (el.localName === 'input' && ['range', 'number'].includes(inputType(el)) && key.startsWith('Arrow')) {
          try { if (key === 'ArrowUp' || key === 'ArrowRight') el.stepUp(); else el.stepDown(); fireInput(el, 'insertReplacementText', el.value); el.dispatchEvent(new (winOf(el).Event)('change', { bubbles: true })); } catch (e) { /* no step */ }
          return '';
        }
        scrollByKey(doc, key, mods);
        return '';
      }
      case 'Escape': {
        const dialog = Array.from(doc.querySelectorAll('dialog[open]')).pop();
        if (dialog && dialog.matches(':modal')) {
          const cancel = new (winOf(el).Event)('cancel', { cancelable: true });
          if (dialog.dispatchEvent(cancel)) dialog.close();
        }
        return '';
      }
      default:
        if (info.printable && !command && (text || rich)) insertText(el, key);
        return '';
    }
  }

  function focusedTarget() {
    const active = deepActive(document);
    if (active && active.nodeType === 1 && active !== document.body && active !== document.documentElement) return active;
    const remembered = virtualFocus && virtualFocus.deref();
    if (remembered && remembered.isConnected) return remembered;
    if (active && active.nodeType === 1) return active;
    return document.body || document.documentElement;
  }

  function pressOne(chord) {
    const parts = chord.split('+').map((s) => s.trim());
    // "+" itself as a key: "cmd++" or "+".
    let keyPart = parts.pop();
    if (keyPart === '' && chord.endsWith('+')) keyPart = '+';
    const mods = parseModifiers(parts.join('+'));
    let key = KEY_ALIASES[keyPart.toLowerCase()] || keyPart;
    if (/^f\d{1,2}$/i.test(key)) key = key.toUpperCase();
    if ([...key].length > 1 && !NAMED_KEYS[key] && !/^F\d{1,2}$/.test(key)) {
      const known = Object.keys(NAMED_KEYS).find((k) => k.toLowerCase() === key.toLowerCase());
      if (!known) throw new Error(`Unknown key "${keyPart}". Use names like Enter, Tab, Escape, Backspace, ArrowDown, PageDown, or chords like cmd+a.`);
      key = known;
    }
    if ([...key].length === 1 && mods.shiftKey && /[a-z]/.test(key)) key = key.toUpperCase();
    const info = keyInfo(key);
    const el = focusedTarget();
    let note = '';
    const allowed = keyEvent(el, 'keydown', info, mods);
    if (allowed) {
      // A cancelled keypress, too, means the page handled the key itself.
      const pressed = (info.printable || key === 'Enter') && !mods.metaKey && !mods.ctrlKey ? keyEvent(el, 'keypress', info, mods) : true;
      if (pressed) note = defaultKeyAction(el, info, mods) || '';
    }
    keyEvent(el.isConnected ? el : focusedTarget(), 'keyup', info, mods);
    return note;
  }

  function focusElsewhere() {
    const active = deepActive(document);
    if (isForeignFrame(active)) throw new Elsewhere(tokenFor(active));
  }

  async function key(p) {
    focusElsewhere();
    const sequence = collapse(p.keys || '').split(' ').filter(Boolean);
    if (!sequence.length) throw new Error('The key action needs "text": a key or chord such as "Enter" or "cmd+a".');
    const repeat = Math.max(1, Math.min(Number(p.repeat) || 1, 100));
    const notes = new Set();
    actionTarget = new WeakRef(focusedTarget());
    let first = true;
    for (let r = 0; r < repeat; r++) {
      for (const chord of sequence) {
        if (!first) await nextTask();
        first = false;
        const note = pressOne(chord);
        if (note) notes.add(note);
      }
    }
    return { pressed: sequence.join(' ') + (repeat > 1 ? ` x${repeat}` : ''), focus: describe(focusedTarget()), notes: Array.from(notes) };
  }

  // Rich editors (Draft.js, as on TikTok) can re-render from their own copy of the text a moment
  // after the keys, and lose a letter that had already shown. Once the editor has been still for
  // a moment, check the typed text is in it, and say what it reads if not.
  async function keptTyping(start, text) {
    const root = editableRoot(start);
    if (!root || !root.isConnected) return '';
    const squash = (t) => String(t || '').replace(/[\s\u00a0\u200b]+/g, ' ').trim();
    const read = () => squash(root.innerText);
    const want = squash(text);
    if (!want) return '';
    const began = Date.now();
    let last = read();
    let still = Date.now();
    while (Date.now() - began < 600 && Date.now() - still < 120) {
      await new Promise((r) => setTimeout(r, 30));
      const now = read();
      if (now !== last) { last = now; still = Date.now(); }
    }
    if (last.includes(want)) return '';
    let k = want.length - 1;
    while (k > 0 && !last.includes(want.slice(0, k))) k--;
    const from = k > 0 ? Math.max(0, last.indexOf(want.slice(0, k))) : 0;
    const shown = last.slice(from, from + want.length + 10);
    return `The keys did not all stay: the editor changed the text after it showed, and it now reads ${JSON.stringify(clip(shown, 200))}. Read it back and fix the wrong part (select it and type again), or set the whole text with form_input.`;
  }

  async function type(p) {
    const text = String(p.text == null ? '' : p.text);
    if (!text) throw new Error('The type action needs non-empty "text".');
    focusElsewhere();
    const start = focusedTarget();
    actionTarget = new WeakRef(start);
    const noMods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    const notes = [];

    if (start.localName === 'input' && WHOLE_VALUE_TYPES.has(inputType(start))) {
      setWholeValue(start, text);
      return { typed: text.length, into: describe(start), value: start.value, notes: start.value === text ? [] : [`This ${inputType(start)} field did not accept "${clip(text, 40)}" as a value.`] };
    }

    let inserted = 0;
    let first = true;
    const visited = [isEditable(start) ? editableRoot(start) : start]; // the fields the keys went to, in order: a page may move the focus on
    const held = new Map(); // field -> what puts its correction back
    const hold = (el) => { const field = isEditable(el) ? editableRoot(el) : el; if (!held.has(field)) held.set(field, holdCorrection(el)); };
    try {
      for (const ch of Array.from(text.replace(/\r\n?/g, '\n'))) {
        if (!first) await nextTask();
        first = false;
        hold(focusedTarget());
        { const now = focusedTarget(); const field = isEditable(now) ? editableRoot(now) : now; if (!visited.includes(field)) visited.push(field); }
        if (ch === '\n') { pressOne('Enter'); inserted++; continue; }
        if (ch === '\t') { pressOne('Tab'); inserted++; continue; }
        const el = focusedTarget();
        const info = keyInfo(ch);
        const before = contentOf(el);
        // As in a browser: a page that cancels the key press has handled it, and nothing more is
        // inserted. ProseMirror and TipTap type over a selection themselves this way.
        if (keyEvent(el, 'keydown', info, noMods) && keyEvent(el, 'keypress', info, noMods)) insertText(focusedTarget(), ch);
        keyEvent(el.isConnected ? el : focusedTarget(), 'keyup', info, noMods);
        // A letter counts once the field holds something new; an editor may take a moment to show it.
        if (contentOf(el) === before) await nextTask();
        if (contentOf(el) !== before) inserted++;
      }
    } finally {
      for (const restore of held.values()) restore();
    }
    const target = focusedTarget();
    const accepts = isTextControl(start) || isEditable(start);
    if (!accepts) notes.push('No text field was focused, so the keys went to the page itself (useful for page shortcuts, but nothing was inserted). Click a field first.');
    else if (inserted < Array.from(text).length) notes.push('The page blocked or ignored some of the keystrokes.');
    else if (isEditable(start) && !text.includes('\t')) {
      const lost = await keptTyping(start, text);
      if (lost) notes.push(lost);
    }
    const result = { typed: inserted, into: describe(start), notes };
    const fields = visited.filter((el) => isTextControl(el) || isEditable(el));
    if (fields.length > 1) {
      // Code boxes that take one character each and move the focus on: say so, and read each,
      // so the last box's value is not taken for the first one's.
      result.across = fields.length;
      if (fields.every((el) => isTextControl(el) && !isSensitive(el)) && fields.length <= 12) result.values = fields.map((el) => clip(el.value, 40));
    } else if (isTextControl(target) && !isSensitive(target)) result.value = clip(target.value, 200);
    return result;
  }

  // ------------------------------------------------------------------ drag

  function drag(p) {
    // Either end may be given as a ref. The end is found first: finding the start may
    // scroll, and then the end is measured again where it now is.
    let endEl = null;
    if (p.toRef) endEl = resolveTarget({ ref: p.toRef }).el;
    const from = resolveTarget(p.fromRef ? { ref: p.fromRef } : { point: p.from });
    // from.x/y are in the start's own frame; the path is walked in the page's coordinates.
    p = Object.assign({}, p, { from: [from.topX, from.topY] });
    if (endEl) {
      const seenEnd = clipToVisible(endEl, boxOf(endEl));
      if (!(seenEnd.w > 0 && seenEnd.h > 0)) throw new Error('The start and the end of the drag are not on screen together. Scroll so that both are visible, or resize the window.');
      p.to = [Math.round(seenEnd.x + seenEnd.w / 2), Math.round(seenEnd.y + seenEnd.h / 2)];
    }
    const mods = parseModifiers(p.modifiers);
    const steps = 8;
    const notes = [];
    hoverTo(from.el, from.x, from.y, mods);
    pointerEvent(from.el, 'pointerdown', from.x, from.y, Object.assign({ button: 0, buttons: 1 }, mods));
    const downAllowed = pointerEvent(from.el, 'mousedown', from.x, from.y, Object.assign({ button: 0, buttons: 1, detail: 1 }, mods));
    if (downAllowed) focusFromPointer(from.el, from.x, from.y);

    const source = closestComposed(from.el, (n) => n.draggable === true);
    let transfer = null;
    let native = false;
    if (source && downAllowed) {
      try {
        transfer = new DataTransfer();
        native = pointerEvent(source, 'dragstart', from.x, from.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
      } catch (e) { native = false; }
    }

    // A drag that is not HTML drag and drop is paced a frame per step, as a hand would move:
    // the press is seen before the pointer moves, and the release after it arrives.
    if (!native) return pacedDrag({ p, from, mods, steps, notes });

    let last = from;
    let accepted = false;
    for (let i = 1; i <= steps; i++) {
      const tx = p.from[0] + ((p.to[0] - p.from[0]) * i) / steps;
      const ty = p.from[1] + ((p.to[1] - p.from[1]) * i) / steps;
      const at = elementAtPoint(Math.max(0, Math.min(tx, window.innerWidth - 1)), Math.max(0, Math.min(ty, window.innerHeight - 1)));
      if (!at.el) continue;
      if (native) {
        if (at.el !== last.el) pointerEvent(at.el, 'dragenter', at.x, at.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
        pointerEvent(source, 'drag', at.x, at.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
        accepted = !pointerEvent(at.el, 'dragover', at.x, at.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
        if (at.el !== last.el && last.el.isConnected) pointerEvent(last.el, 'dragleave', at.x, at.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
      } else {
        hoverTo(at.el, at.x, at.y, Object.assign({ buttons: 1 }, mods));
      }
      last = at;
    }
    if (native && p.holdMs > 0 && last.el) return holdThenDrop({ p, from, last, source, transfer, mods, notes, accepted });
    if (native) {
      if (accepted) pointerEvent(last.el, 'drop', last.x, last.y, Object.assign({ dataTransfer: transfer }, mods));
      else notes.push('The element under the release point did not accept the drop.');
      pointerEvent(source.isConnected ? source : last.el, 'dragend', last.x, last.y, Object.assign({ dataTransfer: transfer }, mods));
    }
    pointerEvent(last.el, 'pointerup', last.x, last.y, Object.assign({ button: 0, buttons: 0 }, mods));
    pointerEvent(last.el, 'mouseup', last.x, last.y, Object.assign({ button: 0, buttons: 0, detail: 1 }, mods));
    return { from: describe(from.el), to: describe(last.el), htmlDragAndDrop: native, notes };
  }

  // Asked to hold an HTML drag: stay over the target before the drop, firing drag and dragover
  // every 50 ms as a browser does while the button is held still.
  async function holdThenDrop({ p, from, last, source, transfer, mods, notes, accepted }) {
    const t0 = performance.now();
    while (performance.now() - t0 < p.holdMs) {
      await new Promise((r) => setTimeout(r, 50));
      if (!last.el.isConnected) break;
      pointerEvent(source, 'drag', last.x, last.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
      accepted = !pointerEvent(last.el, 'dragover', last.x, last.y, Object.assign({ dataTransfer: transfer, buttons: 1 }, mods));
    }
    const heldMs = Math.round(performance.now() - t0);
    if (accepted && last.el.isConnected) pointerEvent(last.el, 'drop', last.x, last.y, Object.assign({ dataTransfer: transfer }, mods));
    else notes.push('The element under the release point did not accept the drop.');
    pointerEvent(source.isConnected ? source : last.el, 'dragend', last.x, last.y, Object.assign({ dataTransfer: transfer }, mods));
    pointerEvent(last.el, 'pointerup', last.x, last.y, Object.assign({ button: 0, buttons: 0 }, mods));
    pointerEvent(last.el, 'mouseup', last.x, last.y, Object.assign({ button: 0, buttons: 0, detail: 1 }, mods));
    return { from: describe(from.el), to: describe(last.el), htmlDragAndDrop: true, heldMs, notes };
  }

  async function pacedDrag({ p, from, mods, steps, notes }) {
    let last = from;
    await nextFrame();
    for (let i = 1; i <= steps; i++) {
      const tx = p.from[0] + ((p.to[0] - p.from[0]) * i) / steps;
      const ty = p.from[1] + ((p.to[1] - p.from[1]) * i) / steps;
      const at = elementAtPoint(Math.max(0, Math.min(tx, window.innerWidth - 1)), Math.max(0, Math.min(ty, window.innerHeight - 1)));
      if (!at.el) continue;
      hoverTo(at.el, at.x, at.y, Object.assign({ buttons: 1 }, mods));
      last = at;
      await nextFrame();
    }
    await nextFrame();
    // Asked to hold: keep the button down at the end, moving on the spot each frame as a
    // resting hand does, so a game that reads the mouse every frame keeps the item held.
    let heldMs = 0;
    let el = last.el;
    try {
      heldMs = await holdStill(last, mods, p.holdMs);
    } finally {
      // Always let go, so the page never thinks the button is still down.
      el = last.el.isConnected ? last.el : (elementAtPoint(last.x, last.y).el || from.el);
      pointerEvent(el, 'pointerup', last.x, last.y, Object.assign({ button: 0, buttons: 0 }, mods));
      pointerEvent(el, 'mouseup', last.x, last.y, Object.assign({ button: 0, buttons: 0, detail: 1 }, mods));
    }
    return { from: describe(from.el), to: describe(el), htmlDragAndDrop: false, notes, heldMs };
  }

  async function holdStill(at, mods, ms) {
    if (!(ms > 0)) return 0;
    const start = performance.now();
    while (performance.now() - start < ms) {
      const el = at.el.isConnected ? at.el : (elementAtPoint(at.x, at.y).el || at.el);
      hoverTo(el, at.x, at.y, Object.assign({ buttons: 1 }, mods));
      await nextFrame();
    }
    return Math.round(performance.now() - start);
  }

  // ------------------------------------------------------------------ forms

  function formInput(p) {
    const el = elementFor(p.ref);
    actionTarget = new WeakRef(el);
    const win = winOf(el);
    const value = p.value;
    const tag = el.localName;
    if (el.disabled) throw new Error(`${describe(el)} is disabled.`);

    if (tag === 'select') {
      const wanted = Array.isArray(value) ? value.map(String) : [String(value)];
      const options = Array.from(el.options);
      const pick = (w) => options.find((o) => o.value === w) || options.find((o) => collapse(o.textContent) === collapse(w)) ||
        options.find((o) => collapse(o.textContent).toLowerCase() === collapse(w).toLowerCase()) || options.find((o) => collapse(o.textContent).toLowerCase().includes(collapse(w).toLowerCase()));
      const chosen = wanted.map(pick);
      if (chosen.some((o) => !o)) {
        throw new Error(`No option matches ${quote(wanted[chosen.findIndex((o) => !o)])}. Options: ${options.slice(0, 40).map((o) => quote(collapse(o.textContent))).join(', ')}`);
      }
      if (el.multiple) for (const o of options) o.selected = chosen.includes(o);
      else el.selectedIndex = options.indexOf(chosen[0]);
      fireInput(el, 'insertReplacementText', el.value);
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      return { target: describe(el), now: Array.from(el.selectedOptions).map((o) => collapse(o.textContent)).join(', ') };
    }

    if (tag === 'input' && (inputType(el) === 'checkbox' || inputType(el) === 'radio')) {
      const want = typeof value === 'string' ? !/^(false|0|off|no|unchecked|)$/i.test(value.trim()) : !!value;
      if (el.checked !== want) {
        if (inputType(el) === 'radio' && !want) throw new Error('A radio button cannot be unchecked directly; check another one in its group.');
        el.click();
      }
      return { target: describe(el), now: el.checked ? 'checked' : 'unchecked' };
    }

    const roleAttr = el.getAttribute('role');
    if (['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'].includes(roleAttr)) return (async () => {
      const want = typeof value === 'string' ? !/^(false|0|off|no|unchecked|)$/i.test(value.trim()) : !!value;
      const state = () => el.getAttribute('aria-checked') === 'true';
      const now = () => (state() ? 'checked' : 'unchecked');
      // Drawn radio buttons (YouTube Studio's audience question, 10 Dec 2026) behave as real ones.
      if (/radio$/.test(roleAttr) && state() && !want) throw new Error('A radio button cannot be unchecked directly; check another one in its group.');
      if (state() !== want) {
        // A whole press, as a person's click is: down, up, then click. Drawn checkboxes such as
        // Google Forms' change only on that; a bare click() left them as they were (7 Dec 2026).
        const t = resolveTarget({ ref: p.ref });
        simulateClicks({ target: t, el: t.el, x: t.x, y: t.y, mods: parseModifiers(), button: 0, buttons: 1, count: 1 });
        for (let i = 0; i < 10 && state() !== want; i++) await nextFrame();
        if (state() !== want) throw new Error(`${describe(el)} did not change: it is still ${now()}. Try computer left_click on it.`);
      }
      return { target: describe(el), now: now() };
    })();

    if (tag === 'input' && inputType(el) === 'file') throw new Error('This is a file input. Use file_upload with this ref.');

    if (tag === 'input' && WHOLE_VALUE_TYPES.has(inputType(el))) {
      try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      setWholeValue(el, String(value));
      if (el.value !== String(value) && inputType(el) !== 'color') throw new Error(`The ${inputType(el)} field did not accept ${quote(String(value))} (it now holds ${quote(el.value)}).`);
      return { target: describe(el), now: el.value };
    }

    if (isTextControl(el)) {
      if (el.readOnly) throw new Error(`${describe(el)} is read-only.`);
      const textValue = String(value);
      try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      try { el.select(); } catch (e) { /* ignore */ }
      const doc = el.ownerDocument;
      let done = false;
      const restore = holdCorrection(el);
      try {
        if (textValue === '') done = (el.value === '') || (execCommand(doc, 'delete') && el.value === '');
        else done = execCommand(doc, 'insertText', textValue) && el.value === textValue;
      } finally {
        restore();
      }
      if (!done) {
        const proto = tag === 'textarea' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, textValue);
        fireInput(el, 'insertReplacementText', textValue);
      }
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      const out = { target: describe(el) };
      if (el.value !== textValue) out.note = `The field now holds ${isSensitive(el) ? 'a different value' : quote(clip(el.value, 80))}: the page may have reformatted or limited the input.`;
      else out.now = isSensitive(el) ? '[hidden]' : clip(el.value, 120);
      return out;
    }

    if (isEditable(el)) return (async () => {
      const root = editableRoot(el);
      try { root.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(root);
      const sel = win.getSelection();
      const seen = watchSelection(el.ownerDocument);
      sel.removeAllRanges();
      sel.addRange(range);
      await seen();
      const textValue = String(value).replace(/\r\n?/g, '\n');
      const before = collapse(root.innerText || root.textContent || '');
      const restore = holdCorrection(root);
      let ok = true;
      try {
        if (textValue === '') ok = execCommand(el.ownerDocument, 'delete');
        else {
          // Text goes in the way typing puts it in. Line breaks are the Return key, which rich
          // editors handle themselves: a blank line starts a new paragraph, a single line break a
          // new line (Shift-Return). Before, every paragraph ended up in one.
          // Each blank line is one more Return, so "a\n\nb" keeps its gap in editors whose
          // paragraphs have no space between them (Threads').
          for (const piece of textValue.split(/(\n+)/)) {
            if (!piece) continue;
            if (piece === '\n') pressOne('shift+Enter');
            else if (piece[0] === '\n') for (let i = 0; i < piece.length; i++) pressOne('Enter');
            else if (!insertText(focusedTarget(), piece)) ok = false;
          }
        }
      } finally {
        restore();
      }
      if (!ok) throw new Error('The editor did not accept the text.');
      // Editors such as Lexical (Threads) draw an edit a moment later: read the field back once
      // they show the new text. Never report an empty field, or the text that was there before
      // (Threads' Edit post box), that is only not redrawn yet: a retry would put the text in twice.
      const wanted = collapse(textValue).slice(0, 40);
      let shown = '';
      const until = Date.now() + 600;
      for (;;) {
        shown = collapse(root.innerText || root.textContent || '');
        if (textValue === '' || shown.includes(wanted) || Date.now() > until) break;
        await nextTask();
      }
      if (textValue !== '' && !shown.includes(wanted) && (!shown || (shown === before && before !== collapse(textValue)))) {
        return { target: describe(root), note: `The text was put in, but the editor still shows ${shown ? 'what it held before' : 'nothing'}: it may draw it a moment later. Read the field back before trying again, so the text does not go in twice.` };
      }
      // Say plainly whether the whole text is there: a long post is shown cut, and a reader
      // should not need another call to be sure (Reddit's reply box, 30 Nov).
      return { target: describe(root), now: clip(shown, 120), exact: shown === collapse(textValue), length: textValue.length };
    })();

    throw new Error(`${describe(el)} is not a form control. Click it instead, or pick the input inside it with find.`);
  }

  // ------------------------------------------------------------------ files

  const uploads = new Map(); // upload id -> { name, type, parts: [] }

  function uploadChunk(p) {
    let entry = uploads.get(p.id);
    if (!entry) { entry = { name: p.name, type: p.type || 'application/octet-stream', parts: [] }; uploads.set(p.id, entry); }
    const binary = atob(p.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    entry.parts.push(bytes);
    return { received: entry.parts.length };
  }

  function uploadCommit(p) {
    const files = [];
    for (const id of p.ids || []) {
      const entry = uploads.get(id);
      uploads.delete(id);
      if (!entry) throw new Error('The upload data did not arrive in the page; try again.');
      files.push(new File(entry.parts, entry.name, { type: entry.type, lastModified: Date.now() }));
    }
    if (!files.length) throw new Error('No files to upload.');
    const target = p.ref ? { el: elementFor(p.ref) } : resolveTarget({ point: p.point });
    const el = target.el;
    const win = winOf(el);

    let input = null;
    if (el.localName === 'input' && inputType(el) === 'file') input = el;
    if (!input && el.localName === 'label' && el.control && el.control.localName === 'input' && inputType(el.control) === 'file') input = el.control;
    if (!input) input = el.querySelector && el.querySelector('input[type="file"]');
    if (!input) {
      const label = closestComposed(el, 'label');
      if (label && label.control && inputType(label.control) === 'file') input = label.control;
    }
    if (!input) {
      // A styled button next to a hidden input: look a few levels up for exactly one file input.
      let scope = el.parentElement;
      for (let i = 0; i < 4 && scope && !input; i++, scope = scope.parentElement) {
        const found = scope.querySelectorAll('input[type="file"]');
        if (found.length === 1) input = found[0];
        else if (found.length > 1) break;
      }
    }

    const transfer = new win.DataTransfer();
    if (input) {
      if (input.disabled) throw new Error('That file input is disabled.');
      if (!input.multiple && files.length > 1) throw new Error('That file input takes one file; you gave ' + files.length + '.');
      for (const f of files) transfer.items.add(f);
      input.files = transfer.files;
      // Read back before the events: pages often take the file and clear the input in their
      // change handler (X does), which left the answer naming no file at all.
      const given = Array.from(input.files).map((f) => `${f.name} (${f.size} bytes)`);
      const label = describe(input);
      input.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
      return { how: 'file input', target: label, files: given };
    }

    // No file input: treat the element as a drop zone.
    for (const f of files) transfer.items.add(f);
    const box = boxOf(el);
    const o = frameOffset(el);
    const x = box.x + box.w / 2 - o.x;
    const y = box.y + box.h / 2 - o.y;
    pointerEvent(el, 'dragenter', x, y, { dataTransfer: transfer });
    const accepted = !pointerEvent(el, 'dragover', x, y, { dataTransfer: transfer });
    if (!accepted) {
      pointerEvent(el, 'dragleave', x, y, { dataTransfer: transfer });
      throw new Error(`${describe(el)} is not a file input and did not accept a dropped file. Find the page's <input type="file"> (find "file" or read_page) and pass its ref.`);
    }
    pointerEvent(el, 'drop', x, y, { dataTransfer: transfer });
    return { how: 'drop', target: describe(el), files: files.map((f) => `${f.name} (${f.size} bytes)`) };
  }

  // ------------------------------------------------------------------ the "Claude is here" marker

  const overlay = { host: null, root: null, label: null, shown: false };

  function ensureOverlay() {
    if (overlay.host && overlay.host.isConnected) return;
    const host = document.createElement('claufari-marker');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; pointer-events: none !important; display: block !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .frame { position: fixed; inset: 0; pointer-events: none; box-shadow: inset 0 0 0 3px rgba(255, 138, 61, 0.95), inset 0 0 22px 2px rgba(255, 138, 61, 0.35); }
      .pill { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); pointer-events: auto; display: flex; align-items: center; gap: 10px;
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; color: #fff; background: rgba(28, 30, 38, 0.92);
        border: 1px solid rgba(255, 138, 61, 0.9); border-radius: 999px; padding: 7px 8px 7px 14px; box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35); white-space: nowrap; }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #ff8a3d; }
      button { all: unset; cursor: pointer; font: 600 12px/1 -apple-system, BlinkMacSystemFont, sans-serif; color: #1c1e26; background: #ff8a3d; border-radius: 999px; padding: 6px 12px; }
      button:hover { background: #ffa566; }
      .cursor { position: fixed; left: 0; top: 0; width: 1px; height: 1px; pointer-events: none; opacity: 0; transform: translate(-80px, -80px);
        transition: transform 0.18s ease-out; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35)); }
      .cursor.on { opacity: 1; }
      .cursor svg, .ripple svg { position: absolute; left: 0; top: 0; overflow: visible; }
      .cursor .breathe { transform-box: fill-box; transform-origin: center; }
      .cursor.fresh .breathe { animation: cfr-breathe 1.6s ease-in-out 2; }
      @keyframes cfr-breathe { 0%, 100% { transform: scale(1); opacity: 0.28; } 50% { transform: scale(1.3); opacity: 0.5; } }
      .ripple { position: fixed; width: 0; height: 0; pointer-events: none; }
      .ripple svg { transform-origin: 0 0; animation: cfr-ripple 0.55s ease-out forwards; }
      @keyframes cfr-ripple { from { transform: scale(0.35); opacity: 1; } to { transform: scale(1.45); opacity: 0; } }
      .stopped .cursor, .stopped .ripple { display: none; }
      .stopped .frame { box-shadow: inset 0 0 0 3px rgba(150, 150, 160, 0.9); }
      .stopped .dot { background: #9a9aa6; }
    `;
    const wrap = document.createElement('div');
    const frame = document.createElement('div');
    frame.className = 'frame';
    const pill = document.createElement('div');
    pill.className = 'pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.textContent = 'Claude is using this tab';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = 'Stop';
    // Only a real click from the person at the Mac counts: synthetic events (including
    // Claude's own, and anything the page dispatches) are not trusted.
    stop.addEventListener('click', (ev) => {
      if (!ev.isTrusted) return;
      ev.stopPropagation();
      label.textContent = 'Stopping\u2026';
      try { B.runtime.sendMessage({ type: 'cis-stop' }); } catch (e) { /* background unreachable */ }
    });
    pill.append(dot, label, stop);
    // Claude's pointer: a mark that moves to where Claude points, with a pulse on each click,
    // so someone watching can follow along. It is drawing only; it never receives events.
    // Its look is one of the styles in pointers.js, chosen by the person.
    const cursor = document.createElement('div');
    cursor.className = 'cursor';
    overlay.cursor = cursor;
    overlay.pointerStyle = '';
    wrap.append(frame, pill, cursor);
    root.append(style, wrap);
    overlay.host = host;
    overlay.root = wrap;
    overlay.label = label;
    overlay.stop = stop;
    (document.documentElement || document).appendChild(host);
  }

  // Moves Claude's visible pointer to a point of the page (top-frame coordinates) and, for a
  // click, draws a ring there. Only where the orange outline is showing.
  let pointerIdle = null;
  function pointerShow(p) {
    const looks = globalThis.CISPointers;
    if (!looks || !overlay.shown || !overlay.cursor || !overlay.host || !overlay.host.isConnected) return { shown: false };
    const x = Math.round(Number(p.x) || 0);
    const y = Math.round(Number(p.y) || 0);
    const kind = p.kind === 'move' ? 'move' : 'click';
    const style = looks.has(p.style) ? p.style : looks.DEFAULT;
    if (overlay.pointerStyle !== style) {
      overlay.cursor.textContent = '';
      overlay.cursor.appendChild(looks.make(document, looks.STYLES[style].body));
      overlay.pointerStyle = style;
    }
    const place = `translate(${x}px, ${y}px)`;
    if (!overlay.cursor.classList.contains('on')) {
      // First appearance: be there at once. Only later moves glide.
      overlay.cursor.style.transition = 'none';
      overlay.cursor.style.transform = place;
      overlay.cursor.classList.add('on');
      overlay.cursor.getBoundingClientRect();
      overlay.cursor.style.transition = '';
    } else {
      overlay.cursor.style.transform = place;
    }
    if (kind === 'click') {
      const pulse = document.createElement('div');
      pulse.className = 'ripple';
      pulse.style.left = x + 'px';
      pulse.style.top = y + 'px';
      pulse.appendChild(looks.make(document, looks.STYLES[style].pulse));
      overlay.root.insertBefore(pulse, overlay.cursor);
      setTimeout(() => pulse.remove(), 800);
    }
    // The halo breathes twice after each action and then rests: motion means "Claude just did
    // something here", and a page that is being read is not kept moving.
    overlay.cursor.classList.remove('fresh');
    overlay.cursor.getBoundingClientRect();
    overlay.cursor.classList.add('fresh');
    clearTimeout(pointerIdle);
    pointerIdle = setTimeout(() => { if (overlay.cursor) overlay.cursor.classList.remove('on'); }, 6000);
    overlay.host.setAttribute('data-pointer', `${x},${y},${kind}`);
    overlay.host.setAttribute('data-pointer-style', style);
    return { shown: true };
  }

  function setOverlay(p) {
    const mode = (p && p.mode) || 'show';
    if (mode === 'remove') {
      if (overlay.host) overlay.host.remove();
      overlay.host = null;
      overlay.shown = false;
      return { shown: false };
    }
    if (mode === 'hide') {
      if (overlay.host) overlay.host.style.setProperty('display', 'none', 'important');
      return { shown: false };
    }
    ensureOverlay();
    overlay.host.style.setProperty('display', 'block', 'important');
    overlay.shown = true;
    const stopped = !!(p && p.stopped);
    overlay.root.className = stopped ? 'stopped' : '';
    const normal = stopped ? 'Claude is stopped (resume from the toolbar button)' : (p && p.label) || 'Claude is using this tab';
    overlay.lastLabel = normal;
    // A note (Claufari just updated itself) stands in for the label for a few seconds; the
    // marker is shown again on every step meanwhile, which leaves the note in place.
    if (!stopped && p && p.note) {
      const token = (overlay.noteToken || 0) + 1;
      overlay.noteToken = token;
      overlay.label.textContent = String(p.note).slice(0, 140);
      overlay.host.setAttribute('data-note', String(p.noteKind || 'note').slice(0, 30));
      setTimeout(() => {
        if (overlay.noteToken !== token || !overlay.host) return;
        overlay.label.textContent = overlay.lastLabel || 'Claude is using this tab';
        overlay.host.removeAttribute('data-note');
      }, 4000);
    } else if (stopped || !overlay.host.hasAttribute('data-note')) {
      if (stopped) overlay.host.removeAttribute('data-note');
      overlay.label.textContent = normal;
    }
    overlay.stop.style.display = stopped ? 'none' : '';
    return { shown: true };
  }

  // ------------------------------------------------------------------ page facts

  function info() {
    const root = document.scrollingElement || document.documentElement;
    return {
      url: location.href,
      title: document.title,
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      pageWidth: root ? root.scrollWidth : 0,
      pageHeight: root ? root.scrollHeight : 0,
      readyState: document.readyState,
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      foreignFrames: Array.from(document.querySelectorAll('iframe, frame')).filter(isForeignFrame).length,
    };
  }

  function locate(p) {
    const target = resolveTarget(p);
    return { target: describe(target.refEl) };
  }

  function boxFor(p) {
    const el = elementFor(p.ref);
    const box = boxOf(el);
    return { target: describe(el), x: box.x, y: box.y, w: box.w, h: box.h, visible: inViewport(box) };
  }

  // ---- pictures of the whole page or of one element
  // The background page scrolls a screen at a time, captures each and stitches them. While it
  // does, sticky elements stay in their place in the page instead of riding along, and fixed
  // ones (headers, chat buttons) are hidden after the first screen so they appear once. All of
  // it is put back afterwards, and by a timer if the background page never comes back.
  let shot = null;
  function shotRestore() {
    if (!shot) return;
    clearTimeout(shot.timer);
    for (const c of shot.changed.reverse()) {
      if (c.value) c.el.style.setProperty(c.prop, c.value, c.priority);
      else c.el.style.removeProperty(c.prop);
    }
    window.scrollTo({ left: shot.x, top: shot.y, behavior: 'instant' });
    shot = null;
  }
  // A safety net only: if the background page never comes back, the page is put back (late, in
  // a window that is not on screen, but put back).
  function shotTimer() {
    if (!shot) return;
    clearTimeout(shot.timer);
    shot.timer = setTimeout(shotRestore, 20000);
  }
  function shotStyle(el, prop, value) {
    shot.changed.push({ el, prop, value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
    el.style.setProperty(prop, value, 'important');
  }
  function shotBegin(p) {
    shotRestore();
    const root = document.scrollingElement || document.documentElement;
    const target = p.ref ? elementFor(p.ref) : null;
    if (target && isForeignFrame(target)) throw new Error('That element is a frame from another site; take a screenshot of the page instead.');
    shot = { x: window.scrollX, y: window.scrollY, changed: [], fixed: [], target, hidden: false };
    shotTimer();
    const all = document.body ? document.body.getElementsByTagName('*') : [];
    for (let i = 0; i < all.length && i < 40000; i++) {
      const el = all[i];
      if (ownNode(el)) continue;
      const pos = getComputedStyle(el).position;
      if (pos === 'sticky' || pos === '-webkit-sticky') {
        // Where a sticky element sits when it is not stuck: relative, with no offset.
        shotStyle(el, 'position', 'relative');
        for (const side of ['top', 'bottom', 'left', 'right']) shotStyle(el, side, 'auto');
      }
      else if (pos === 'fixed' && !(target && (el.contains(target) || target.contains(el)))) shot.fixed.push(el);
    }
    const out = {
      innerWidth: window.innerWidth,
      viewW: root.clientWidth || window.innerWidth,
      viewH: window.innerHeight,
      pageW: root.scrollWidth,
      pageH: root.scrollHeight,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    };
    if (target) {
      const r = target.getBoundingClientRect();
      const o = frameOffset(target);
      if (!(r.width > 0 && r.height > 0)) { shotRestore(); throw new Error(`${describe(target)} has no size on the page, so there is nothing to picture.`); }
      out.target = describe(target);
      out.region = { left: r.left + o.x + window.scrollX, top: r.top + o.y + window.scrollY, width: r.width, height: r.height };
    }
    return out;
  }
  function shotScroll(p) {
    if (!shot) throw new Error('The page was put back before the picture was finished; try again.');
    shotTimer();
    if (p.hideFixed && !shot.hidden) {
      for (const el of shot.fixed) shotStyle(el, 'visibility', 'hidden');
      shot.hidden = true;
    }
    window.scrollTo({ left: Number(p.x) || 0, top: Number(p.y) || 0, behavior: 'instant' });
    return shotState();
  }
  // Where the page is, and how many pictures on screen are still loading (Wikipedia's and most
  // news sites' load as they scroll into view). The background page asks again until none are,
  // for up to 1.5 s: this file waits for nothing itself, as Safari stalls timers and frames in
  // windows that are not on screen, which is where Claude's window usually is.
  function shotState() {
    const root = document.scrollingElement || document.documentElement;
    const loading = Array.from(document.images).filter((img) => {
      // A picture with no address yet counts as complete; if a lazy loader is about to give it
      // one (data-src and the like), it is still to come.
      const waiting = !img.getAttribute('src') && !img.getAttribute('srcset') && ['data-src', 'data-srcset', 'data-lazy-src', 'data-original', 'data-lazy'].some((a) => img.hasAttribute(a));
      if (img.complete && !waiting) return false;
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
    }).length;
    return { x: Math.round(window.scrollX), y: Math.round(window.scrollY), pageH: root.scrollHeight, loading };
  }
  function shotEnd() {
    shotRestore();
    return { restored: true };
  }

  // ---- what changed after an action (docs/design/change-notes.md)
  // Right before an action the background page asks the top frame to watch; after the page has
  // settled it asks for a few lines naming what changed, with references for new controls. It
  // never claims that nothing changed: field values, shadow roots and frames are not watched.
  const POPUP_SELECTOR = 'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
  const LIVE_SELECTOR = '[role="alert"], [role="status"], [aria-live]:not([aria-live="off"])';
  let watch = null;
  let actionTarget = null; // WeakRef of the element the action was aimed at

  const ownNode = (n) => !!(overlay.host && (n === overlay.host || overlay.host.contains(n)));
  // On screen as a person sees it. aria-hidden and inert hide things from assistive technology,
  // not from the eye: a modal sets them on the rest of the page, which stays in view.
  function isShown(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (!el.getClientRects().length) return false;
    return winOf(el).getComputedStyle(el).visibility !== 'hidden';
  }
  // Text as shown, for quoting; plain text for telling a redraw from new text, since innerText
  // applies text-transform and line breaks and a removed node has no layout.
  const shownText = (n) => collapse(n.nodeType === 1 ? (n.innerText || n.textContent || '') : (n.textContent || ''));
  const plainText = (n) => collapse(n.textContent || '');

  // Screen-reader-only text: laid out, so isShown passes and innerText includes it, but a person
  // never sees it (moved far off screen, clipped or shrunk to a pixel, as Amazon's a-offscreen
  // and the usual sr-only classes do). `cache` is a Map shared across one look at the page.
  function unseen(el, cache) {
    if (!el || el.nodeType !== 1) return false;
    if (cache.has(el)) return cache.get(el);
    let hid = false;
    if (!el.isConnected || !el.getClientRects().length) hid = true;
    else {
      const cs = winOf(el).getComputedStyle(el);
      if (cs.visibility === 'hidden') hid = true;
      else if (cs.position === 'absolute' || cs.position === 'fixed') {
        const r = el.getBoundingClientRect();
        const clip = /rect\(\s*(-?[\d.]+)px[ ,]+(-?[\d.]+)px[ ,]+(-?[\d.]+)px[ ,]+(-?[\d.]+)px/.exec(cs.clip || '');
        // Shrunk to a pixel and cut there (sr-only). A small box whose content spills out of it,
        // as anchors for popovers are, still shows that content.
        if ((r.width <= 1 || r.height <= 1) && cs.overflow !== 'visible') hid = true;
        else if (clip && (+clip[2] - +clip[4] <= 1 || +clip[3] - +clip[1] <= 1)) hid = true;
        else if (/inset\(\s*50%/.test(cs.clipPath || '')) hid = true;
        else {
          // Off the page's left or top edge (left: -10000px). Text merely scrolled past is not hidden,
          // so absolute boxes are measured from the page, not the window.
          const win = winOf(el);
          const dx = cs.position === 'fixed' ? 0 : win.scrollX;
          const dy = cs.position === 'fixed' ? 0 : win.scrollY;
          if (r.right + dx < -500 || r.bottom + dy < -500) hid = true;
        }
      }
    }
    if (!hid && el.parentElement && el !== el.ownerDocument.body) hid = unseen(el.parentElement, cache);
    cache.set(el, hid);
    return hid;
  }

  // The text of `n` a person can see: text nodes under hidden elements are left out. Stops once
  // it has `max` characters, which is all a quote needs.
  function seenText(n, cache, max = 1000) {
    if (n.nodeType !== 1) return unseen(n.parentElement, cache) ? '' : collapse(n.textContent || '');
    if (unseen(n, cache)) return '';
    const walker = n.ownerDocument.createTreeWalker(n, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    // Words in separate blocks get a space between them; inline pieces ("$38<sup>.99</sup>") do not.
    const blockOf = (el) => {
      // Only plain inline pieces join up; an inline-block is a box of its own ("Buy it again" "View All").
      while (el && el !== n && /^(inline|contents)$/.test(winOf(el).getComputedStyle(el).display)) el = el.parentElement;
      return el || n;
    };
    let out = '';
    let last = null;
    for (let t = walker.nextNode(); t && out.length < max; t = walker.nextNode()) {
      if (t.nodeType === 1) { if (t.localName === 'br') out += ' '; continue; }
      const p = t.parentElement;
      if (!p || /^(script|style|noscript|template)$/i.test(p.localName) || unseen(p, cache)) continue;
      const block = blockOf(p);
      if (last && block !== last) out += ' ';
      out += t.nodeValue;
      last = block;
    }
    return collapse(out);
  }

  function stopWatching() {
    if (watch) watch.observer.disconnect();
    watch = null;
  }

  // Web components keep their parts in shadow roots, which a watch on the document does not
  // see: MDN's search suggestions appear inside one. Found afresh at each look, bounded.
  function shadowRootsIn(doc) {
    const roots = [];
    const scan = (root) => {
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length && i < 30000 && roots.length < 300; i++) {
        const sr = shadowOf(all[i]);
        if (sr && !ownNode(all[i])) { roots.push(sr); scan(sr); }
      }
    };
    scan(doc);
    return roots;
  }
  const deepAll = (doc, roots, selector) => [doc].concat(roots).flatMap((r) => Array.from(r.querySelectorAll(selector)));

  function watchChanges() {
    stopWatching();
    listenForAnnouncements();
    const doc = document;
    const roots = shadowRootsIn(doc);
    const w = {
      roots,
      popups: new Set(deepAll(doc, roots, POPUP_SELECTOR).filter(isShown)),
      live: new Map(deepAll(doc, roots, LIVE_SELECTOR).map((el) => [el, plainText(el)])),
      expanded: new Map(Array.from(doc.querySelectorAll('[aria-expanded]'), (el) => [el, el.getAttribute('aria-expanded')])),
      invalid: new Set(doc.querySelectorAll('[aria-invalid="true"]')),
      focus: deepActive(doc),
      added: new Set(),
      removed: [],
      edited: new Map(), // text node -> its text before the action
    };
    // Bounded, however busy the page is.
    w.take = (list) => {
      for (const m of list) {
        if (ownNode(m.target)) continue;
        if (m.type === 'characterData') {
          if (!w.edited.has(m.target) && w.edited.size < 2000) w.edited.set(m.target, m.oldValue || '');
          continue;
        }
        for (const n of m.addedNodes) if (w.added.size < 5000) w.added.add(n);
        for (const n of m.removedNodes) if (w.removed.length < 5000) w.removed.push(n);
      }
    };
    w.observer = new MutationObserver(w.take);
    const how = { subtree: true, childList: true, characterData: true, characterDataOldValue: true };
    w.observer.observe(doc.documentElement, how);
    for (const r of roots) w.observer.observe(r, how);
    watch = w;
    actionTarget = null;
    return { watching: true };
  }

  // The action failed: stop watching without a summary.
  function unwatch() {
    stopWatching();
    return { stopped: true };
  }

  function changes(p) {
    const w = watch;
    if (!w) return { lines: [] };
    w.take(w.observer.takeRecords());
    stopWatching();
    const doc = document;
    const lines = [];
    // full_text: each new text whole (to 2,000 characters), and up to ten of them.
    const full = !!(p && p.full);
    const textCut = full ? 2000 : 60;
    const say = (s) => { if (lines.length < 6) lines.push(clip(s, full ? 22000 : 220)); };
    const withRef = (el) => `${describe(el)} [${refFor(el)}]`;
    const target = actionTarget && actionTarget.deref();
    const focusNow = deepActive(doc);
    // Text typed into the field that has the focus is not news.
    const typedInto = p.typing && focusNow && focusNow !== doc.body ? (isEditable(focusNow) ? editableRoot(focusNow) : focusNow) : null;
    const inside = (root, n) => !!root && (root === n || containsComposed(root, n));

    // Only the outermost of the added nodes: one inside another is part of it.
    const tops = [];
    for (const n of w.added) {
      if (tops.length >= 300) break;
      if (!n.isConnected || ownNode(n)) continue;
      let nested = false;
      for (let a = n.parentNode; a; a = a.parentNode) if (w.added.has(a)) { nested = true; break; }
      if (!nested) tops.push(n);
    }

    const rootsNow = shadowRootsIn(doc);
    const popupsNow = deepAll(doc, rootsNow, POPUP_SELECTOR).filter(isShown);
    const opened = popupsNow.filter((el) => !w.popups.has(el) && !popupsNow.some((o) => o !== el && containsComposed(o, el) && !w.popups.has(o)));
    for (const el of opened) {
      const role = roleOf(el) || (el.localName === 'dialog' ? 'dialog' : '');
      const heading = el.querySelector('h1, h2, h3, legend');
      const name = ariaName(el) || (heading ? shownText(heading) : '');
      const kind = role === 'alertdialog' ? 'An alert dialog' : role === 'menu' ? 'A menu' : role === 'listbox' ? 'A list' : 'A dialog';
      const controls = Array.from(el.querySelectorAll('*')).filter((c) => INTERACTIVE_ROLES.has(roleOf(c)) && isShown(c)).slice(0, role === 'menu' || role === 'listbox' ? 3 : 4);
      const list = controls.map(withRef).join(', ');
      if (role === 'menu' || role === 'listbox') say(`${kind} opened` + (list ? `: ${list}` : ''));
      else say(`${kind} opened` + (name ? `: "${clip(name, 60)}"` : '') + (list ? `, with ${list}` : ''));
    }
    let closedOne = false;
    for (const el of w.popups) {
      if (isShown(el)) continue;
      const role = roleOf(el);
      if (role === 'menu' || role === 'listbox') continue; // a menu closing after a choice is not news
      const name = ariaName(el);
      say(`The dialog${name ? ` "${clip(name, 60)}"` : ''} closed.`);
      closedOne = true;
    }
    // A button pressed in a dialog that is still open (X's "Post all" while the post goes out):
    // saying so tells Claude to wait for it to close rather than guess.
    const holder = target && target.isConnected && roleOf(target) === 'button' && !closedOne && !opened.length
      ? target.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]') : null;
    if (holder && isShown(holder)) {
      const name = ariaName(holder);
      say(`The dialog${name ? ` "${clip(name, 60)}"` : ''} is still open.`);
    }
    for (const el of deepAll(doc, rootsNow, LIVE_SELECTOR)) {
      if (!isShown(el) || inside(typedInto, el)) continue;
      const before = w.live.has(el) ? w.live.get(el) : '';
      const now = plainText(el);
      if (!now || now === before) continue;
      // What was added, not the start of a long log.
      const addedHere = tops.filter((n) => el.contains(n)).map(plainText).filter(Boolean).join(' ');
      const news = addedHere || (before && now.startsWith(before) ? now.slice(before.length) : now);
      if (collapse(news)) say(`The page announced: "${clip(collapse(news), 140)}"`);
    }
    if (focusNow && focusNow !== w.focus && focusNow !== doc.body && focusNow !== doc.documentElement && !inside(target, focusNow) && !opened.some((o) => containsComposed(o, focusNow))) {
      say(`Focus moved to ${withRef(focusNow)}`);
    }
    for (const [el, was] of w.expanded) {
      const now = el.isConnected ? el.getAttribute('aria-expanded') : null;
      if (now && now !== was) say(`${now === 'true' ? 'Expanded' : 'Collapsed'}: ${describe(el)}`);
    }
    for (const el of doc.querySelectorAll('[aria-invalid="true"]')) if (!w.invalid.has(el) && isShown(el)) say(`Marked invalid: ${describe(el)}`);

    // New text, new controls, and controls that are gone. Text removed and added again
    // unchanged is a redraw.
    const removedText = new Set();
    const removedControls = [];
    let budget = 3000; // a page that redraws thousands of nodes costs no more than this
    for (const n of w.removed) {
      if (budget <= 0) break;
      // Something that appeared during the action and was drawn again (a suggestion list rebuilt
      // at each key) was never there before it: its text is still news.
      if (n.isConnected || ownNode(n) || w.added.has(n)) continue;
      const t = plainText(n);
      if (t) removedText.add(t);
      if (n.nodeType === 1) {
        for (const c of [n].concat(Array.from(n.querySelectorAll('*')))) {
          if (--budget <= 0) break;
          if (INTERACTIVE_ROLES.has(roleOf(c))) removedControls.push(describe(c));
          const ct = plainText(c);
          if (ct) removedText.add(ct);
        }
      }
    }
    const fresh = [];
    const newControls = [];
    const addedControls = new Set();
    const hiddenCache = new Map();
    const quiet = (el) => !el || !isShown(el) || unseen(el, hiddenCache) || inside(typedInto, el) || /^(script|style|noscript|template)$/i.test(el.localName) ||
      opened.some((o) => o === el || containsComposed(o, el)) || !!el.closest(LIVE_SELECTOR);
    for (const n of tops) {
      const el = n.nodeType === 1 ? n : n.parentElement;
      if (quiet(el)) continue;
      const all = n.nodeType === 1 ? [n].concat(Array.from(n.querySelectorAll('*'))).filter((c) => INTERACTIVE_ROLES.has(roleOf(c))) : [];
      // An option wrapping a link of the same name (MDN's search suggestions) is one thing: the inner one is listed.
      const names = all.length > 200 ? null : new Map(all.map((c) => [c, nameFor(c)]));
      const controls = all.length > 200 ? all : all.filter((c) => !names.get(c) || !all.some((o) => o !== c && c.contains(o) && names.get(o) === names.get(c)));
      for (const c of all) addedControls.add(describe(c));
      const plain = plainText(n);
      if (plain.length < 2 || removedText.has(plain)) continue; // nothing to say, or drawn again unchanged
      // New controls come with references; their names are not repeated as new text.
      for (const c of controls) if (newControls.length < 4 && isShown(c)) newControls.push(c);
      const shown = seenText(n, hiddenCache);
      if (shown && shown !== collapse(controls.map((c) => seenText(c, hiddenCache)).join(' '))) fresh.push(`"${clip(shown, textCut)}"`);
    }
    // Text changed in place, as frameworks do it ("Enter your email" becoming an error message).
    for (const [node, before] of w.edited) {
      const el = node.parentElement;
      if (!node.isConnected || quiet(el) || ownNode(el) || tops.some((t) => t === el || (t.nodeType === 1 && t.contains(el)))) continue;
      const now = collapse(node.nodeValue || '');
      if (now.length >= 2 && now !== collapse(before)) fresh.push(`"${clip(now, textCut)}"`);
    }
    if (newControls.length) say(`New: ${newControls.map(withRef).join(', ')}`);
    const shownCount = full ? 10 : 3;
    if (fresh.length) say(`New text: ${fresh.slice(0, shownCount).join(', ')}${fresh.length > shownCount ? ` and ${fresh.length - shownCount} more` : ''}`);
    const gone = removedControls.filter((d) => !addedControls.has(d));
    for (const d of Array.from(new Set(gone)).slice(0, 2)) say(`Gone: ${d}`);
    return { lines };
  }

  // ---- waiting
  // The background page asks these two repeatedly to learn when a page has gone quiet or
  // when some text has shown up. The waiting itself happens there, because Safari throttles
  // timers in a page that is not on screen. The background page's own timers can be held back
  // too, so its waits between two looks also end on a message from the bridge (shortWait).
  let mutationCount = 0;
  let mutationWatcher = null;
  function pulse() {
    if (!mutationWatcher && document.documentElement) {
      mutationWatcher = new MutationObserver((list) => {
        for (const m of list) if (m.target !== overlay.host && !(overlay.host && overlay.host.contains(m.target))) mutationCount++;
      });
      mutationWatcher.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    }
    return { n: mutationCount };
  }

  function hasText(params) {
    const want = foldQuotes(collapse(params && params.text).toLowerCase());
    const body = document.body;
    listenForAnnouncements();
    if (!want || !body) return { found: false };
    if (foldQuotes(collapse(body.innerText).toLowerCase()).includes(want)) return { found: true };
    // Text inside shadow roots is not part of innerText.
    if (foldQuotes(composedText(body, []).join(' ').toLowerCase()).includes(want)) return { found: true };
    // A toast that came and went ("Your post was sent") counts when it was announced since then.
    const since = Number(params.since) || 0;
    const said = since ? heard.find((a) => a.at >= since && foldQuotes(a.text.toLowerCase()).includes(want)) : null;
    return said ? { found: false, announced: said.text, at: said.at } : { found: false };
  }

  // Announcements (alerts, status lines, aria-live regions) heard since the first action or
  // wait in this page. Kept so that a toast gone in two seconds is not missed between calls.
  const heard = [];
  let announcementEar = null;
  function listenForAnnouncements() {
    if (announcementEar || !document.documentElement) return;
    const note = (el) => {
      const text = clip(collapse(el.textContent || ''), 200);
      if (!text || ownNode(el)) return;
      const last = heard[heard.length - 1];
      if (last && last.text === text && Date.now() - last.at < 1000) return;
      heard.push({ at: Date.now(), text });
      if (heard.length > 30) heard.shift();
    };
    announcementEar = new MutationObserver((list) => {
      for (const m of list) {
        const at = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        const region = at && at.closest ? at.closest(LIVE_SELECTOR) : null;
        if (region) { note(region); continue; }
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const inner = n.matches(LIVE_SELECTOR) ? n : n.querySelector(LIVE_SELECTOR);
          if (inner) note(inner);
        }
      }
    });
    announcementEar.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  }

  function announcements(params) {
    const since = Number(params && params.since) || 0;
    return { heard: heard.filter((a) => a.at >= since) };
  }

  const methods = { info, readPage, find, pageText, pdfSource, pdfBytes, downloadBytes, click, hover, scroll, scrollTo, key, type, drag, formInput, uploadChunk, uploadCommit, setOverlay, boxFor, hoverClear, shotBegin, shotScroll, shotState, shotEnd,
    locate, listFrames, frameToken, setFrame, frameOrigin, pulse, hasText, announcements, finishClick, beginInput, finishInput, pointerShow, watchChanges, unwatch, changes };

  globalThis.__cis = {
    version: VERSION,
    call(method, params) {
      const done = (value) => {
        const out = { ok: value === undefined ? null : value };
        if (takeNavigationHint()) out.navigating = true;
        return out;
      };
      const failed = (e) => {
        if (e instanceof Elsewhere) return { cross: { token: e.token, x: e.x, y: e.y } };
        return { __cisError: (e && e.message) || String(e) };
      };
      try {
        const fn = methods[method];
        if (!fn) return { __cisError: `Unknown page method "${method}".` };
        navigationExpected = false;
        const value = fn(params || {});
        // Typing gives the page a turn between keys, so those methods answer with a promise;
        // Safari's executeScript waits for it.
        if (value && typeof value.then === 'function') return value.then(done, failed);
        return done(value);
      } catch (e) {
        return failed(e);
      }
    },
  };
})();
