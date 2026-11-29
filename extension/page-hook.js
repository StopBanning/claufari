// Claufari: the part that runs in the page's own JavaScript world.
//
// It does three jobs, only in tabs Claude is using:
//   1. keeps a short log of console output and errors for read_console_messages;
//   2. answers JavaScript dialogs, which would otherwise freeze a background tab until a
//      person clicked, and notes pop-ups Safari blocked;
//   3. keeps the page running although its window is not on screen (see "staying alive").
//
// It can arrive two ways. Normally the extension injects it into a tab it knows is Claude's
// and confirms it at once. While Claude is in the middle of navigating, it is also
// registered to run at the very start of new documents, before the page's own scripts; in
// that case it cannot yet know whose tab it is in, so it installs only the harmless parts,
// waits for the extension to confirm, and removes itself again if no confirmation comes.

(() => {
  if (window.__cisHook) return;

  const LIMIT = 500;
  const given = window.__cisOptions || null; // present when the extension injected us itself
  const hook = { entries: [], dialogs: [], popups: [], seq: 0, next: null, confirmed: false, touched: Date.now() };
  Object.defineProperty(window, '__cisHook', { value: hook, enumerable: false, configurable: true });
  const undo = [];
  const undoKeepAlive = [];

  const nativeSetTimeout = window.setTimeout;
  const nativeClearTimeout = window.clearTimeout;
  const later = (fn, ms) => nativeSetTimeout.call(window, fn, ms);

  // ---------------------------------------------------------------- console and errors

  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '\u2026' : s);

  function show(value, depth) {
    try {
      if (typeof value === 'string') return value;
      if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
      if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
      if (typeof value === 'symbol') return value.toString();
      if (value instanceof Error) return value.stack ? String(value.stack) : value.name + ': ' + value.message;
      if (typeof Node !== 'undefined' && value instanceof Node) {
        if (value.nodeType === 1) return '<' + value.localName + (value.id ? '#' + value.id : '') + '>';
        return '[' + value.nodeName + ']';
      }
      if (depth > 2) return Array.isArray(value) ? '[\u2026]' : '{\u2026}';
      if (Array.isArray(value)) return '[' + value.slice(0, 30).map((v) => show(v, depth + 1)).join(', ') + (value.length > 30 ? ', \u2026' : '') + ']';
      const keys = Object.keys(value).slice(0, 30);
      return '{' + keys.map((k) => { let v; try { v = value[k]; } catch (e) { v = '[threw]'; } return k + ': ' + show(v, depth + 1); }).join(', ') + '}';
    } catch (e) {
      return '[unprintable]';
    }
  }

  function record(level, args, extra) {
    const entry = Object.assign({ seq: ++hook.seq, level, time: Date.now(), text: clip(Array.prototype.map.call(args, (a) => show(a, 0)).join(' '), 4000) }, extra || {});
    hook.entries.push(entry);
    if (hook.entries.length > LIMIT) hook.entries.shift();
  }

  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[level];
    if (typeof original !== 'function') continue;
    const wrapped = function () {
      try { record(level, arguments); } catch (e) { /* never break the page's logging */ }
      return original.apply(this, arguments);
    };
    console[level] = wrapped;
    undo.push(() => { if (console[level] === wrapped) console[level] = original; });
  }

  const onError = (ev) => {
    try {
      if (ev.target && ev.target !== window && ev.target.nodeType === 1) {
        record('error', ['Failed to load <' + ev.target.localName + '>: ' + (ev.target.src || ev.target.href || '')], { source: 'resource' });
      } else {
        const where = ev.filename ? ' (' + ev.filename + ':' + ev.lineno + ':' + ev.colno + ')' : '';
        record('error', [(ev.error && ev.error.stack) || ev.message || 'Script error'], { source: 'uncaught' + where });
      }
    } catch (e) { /* ignore */ }
  };
  const onRejection = (ev) => { try { record('error', ['Unhandled promise rejection:', ev.reason], { source: 'uncaught' }); } catch (e) { /* ignore */ } };
  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', onRejection);
  undo.push(() => { window.removeEventListener('error', onError, true); window.removeEventListener('unhandledrejection', onRejection); });

  // ---------------------------------------------------------------- dialogs and pop-ups
  // Installed only once the extension has confirmed this is Claude's tab: a person's own
  // tab must never have its dialogs answered for it.

  function installDialogs() {
    const nativeOpen = window.open;
    // A real click gives the page a genuine user gesture, and with it the right to open a
    // file picker from script. That would put a system dialog on a window nobody is looking
    // at, so for the moment the content script marks around a real click it is refused.
    const guarded = (input) => {
      try { return !!input && input.type === 'file' && Number(document.documentElement.getAttribute('data-cfr-guard') || 0) > Date.now(); } catch (e) { return false; }
    };
    for (const name of ['click', 'showPicker']) {
      const native = HTMLInputElement.prototype[name];
      if (typeof native !== 'function') continue;
      HTMLInputElement.prototype[name] = function () {
        if (guarded(this)) { hook.pickers = (hook.pickers || 0) + 1; return undefined; }
        return native.apply(this, arguments);
      };
    }
    const noteDialog = (type, message, answer) => {
      hook.dialogs.push({ type, message: clip(String(message == null ? '' : message), 1000), answer, time: Date.now() });
      if (hook.dialogs.length > 50) hook.dialogs.shift();
    };
    // Confirm and prompt are answered "Cancel" unless Claude armed the next one, so nothing
    // destructive is approved before it has seen the question.
    window.alert = function (message) { noteDialog('alert', message, 'closed'); };
    window.confirm = function (message) {
      const armed = hook.next;
      hook.next = null;
      const accept = !!(armed && armed.accept);
      noteDialog('confirm', message, accept ? 'OK' : 'Cancel');
      return accept;
    };
    window.prompt = function (message, fallback) {
      const armed = hook.next;
      hook.next = null;
      if (armed && armed.accept) {
        const value = armed.text != null ? String(armed.text) : (fallback == null ? '' : String(fallback));
        noteDialog('prompt', message, 'OK with ' + JSON.stringify(value));
        return value;
      }
      noteDialog('prompt', message, 'Cancel');
      return null;
    };
    window.open = function () {
      const opened = nativeOpen.apply(this, arguments);
      if (!opened) {
        try {
          hook.popups.push({ url: new URL(String(arguments[0] || 'about:blank'), location.href).href, time: Date.now() });
          if (hook.popups.length > 20) hook.popups.shift();
        } catch (e) { /* unparseable URL */ }
      }
      return opened;
    };
  }

  // ---------------------------------------------------------------- staying alive in the background
  //
  // Safari stops delivering repeating timers and animation frames, and freezes CSS
  // animations, in any page whose window is not actually visible on screen. Claude's window
  // usually sits behind the person's own windows, so without help pages stall: spinners
  // never finish, polling loops stop, fade-ins stay invisible. Chrome's debugger can tell a
  // page to behave as if focused; Safari offers nothing like it, so this does the same job
  // from inside the page.

  function installKeepAlive() {
    const nativeSetInterval = window.setInterval;
    const nativeClearInterval = window.clearInterval;
    const nativeRaf = window.requestAnimationFrame;
    const nativeCaf = window.cancelAnimationFrame;
    const rethrow = (e) => later(() => { throw e; }, 0);
    let active = true;

    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    const reallyHidden = () => { try { return visibility.get.call(document) !== 'visible'; } catch (e) { return false; } };

    // A task that arrives through a MessageChannel starts with timer-nesting level zero.
    // WebKit only throttles timers it sees as repeating (nested five deep), so a one-shot
    // timer armed from such a task always fires on time, even in a hidden page.
    const channel = new MessageChannel();
    const jobs = [];
    channel.port1.onmessage = () => {
      const run = jobs.splice(0);
      for (let i = 0; i < run.length; i++) { try { run[i](); } catch (e) { rethrow(e); } }
    };
    const fresh = (job) => { jobs.push(job); channel.port2.postMessage(0); };

    const timers = new Map();
    let timerSeq = 0x40000000; // far from the ids Safari itself hands out
    let depth = 0; // nesting level of the timer callback that is running now

    const arm = (entry) => fresh(() => { if (!entry.dead) entry.handle = later(() => fire(entry), entry.delay); });
    function fire(entry) {
      if (entry.dead) return;
      if (!entry.repeat) { entry.dead = true; timers.delete(entry.id); }
      const outer = depth;
      depth = entry.level;
      try {
        entry.fn.apply(window, entry.args);
      } finally {
        depth = outer;
        if (entry.repeat && !entry.dead) {
          if (entry.level < 6) entry.level++;
          if (entry.level > 5 && entry.delay < 4) entry.delay = 4; // the same floor browsers apply
          arm(entry);
        }
      }
    }
    function add(fn, delay, args, repeat) {
      const level = depth + 1;
      let ms = Number(delay);
      if (!(ms > 0) || ms > 2147483647) ms = 0;
      if (level > 5 && ms < 4) ms = 4;
      if (repeat && ms < 1) ms = 1;
      const entry = { id: ++timerSeq, fn, args, delay: ms, repeat, level, dead: false, handle: 0 };
      timers.set(entry.id, entry);
      arm(entry);
      return entry.id;
    }
    function cancel(id, nativeClear) {
      const entry = timers.get(id);
      if (!entry) return nativeClear.call(window, id); // a timer made outside this shim
      entry.dead = true;
      timers.delete(id);
      if (entry.handle) nativeClearTimeout.call(window, entry.handle);
      return undefined;
    }
    const mine = {
      setTimeout: function (handler, delay) {
        if (typeof handler !== 'function') return nativeSetTimeout.apply(window, arguments);
        return add(handler, delay, Array.prototype.slice.call(arguments, 2), false);
      },
      setInterval: function (handler, delay) {
        if (typeof handler !== 'function') return nativeSetInterval.apply(window, arguments);
        return add(handler, delay, Array.prototype.slice.call(arguments, 2), true);
      },
      clearTimeout: function (id) { return cancel(id, nativeClearTimeout); },
      clearInterval: function (id) { return cancel(id, nativeClearInterval); },
    };

    // Animation frames: Safari supplies them while the page is visible; while it is hidden
    // they are supplied here, faster while Claude is actively working on the tab.
    const frames = new Map();
    let frameSeq = 0x40000000;
    let frameQueued = false;
    const frameGap = () => (Date.now() - hook.touched < 20000 ? 33 : 120);
    function runFrames() {
      frameQueued = false;
      if (!frames.size || !active || !reallyHidden()) return;
      const batch = Array.from(frames.values());
      frames.clear();
      const now = performance.now();
      for (const frame of batch) {
        if (frame.nativeId) nativeCaf.call(window, frame.nativeId);
        try { frame.callback.call(window, now); } catch (e) { rethrow(e); }
      }
    }
    const queueFrames = () => { if (!frameQueued && reallyHidden()) { frameQueued = true; fresh(() => later(runFrames, frameGap())); } };
    mine.requestAnimationFrame = function (callback) {
      if (typeof callback !== 'function') return nativeRaf.apply(window, arguments);
      const id = ++frameSeq;
      const frame = { callback, nativeId: 0 };
      frames.set(id, frame);
      frame.nativeId = nativeRaf.call(window, (t) => { if (frames.delete(id)) callback.call(window, t); });
      queueFrames();
      return id;
    };
    mine.cancelAnimationFrame = function (id) {
      const frame = frames.get(id);
      if (!frame) return nativeCaf.call(window, id);
      frames.delete(id);
      if (frame.nativeId) nativeCaf.call(window, frame.nativeId);
      return undefined;
    };

    const natives = { setTimeout: nativeSetTimeout, setInterval: nativeSetInterval, clearTimeout: nativeClearTimeout, clearInterval: nativeClearInterval, requestAnimationFrame: nativeRaf, cancelAnimationFrame: nativeCaf };
    for (const name of Object.keys(mine)) window[name] = mine[name];

    // CSS transitions and animations do not advance in a hidden page, so anything that fades
    // or slides in would stay at its starting state. Jump finite ones to their end and
    // deliver the end event the page is waiting for.
    const ended = new WeakMap();
    function settleAnimations() {
      if (!active || !reallyHidden() || !document.getAnimations) return;
      let list;
      try { list = document.getAnimations(); } catch (e) { return; }
      for (const animation of list) {
        try {
          if (animation.playState !== 'running' && animation.playState !== 'pending') continue;
          const timing = animation.effect && animation.effect.getComputedTiming ? animation.effect.getComputedTiming() : null;
          if (!timing || !isFinite(timing.endTime)) continue; // endless ones (spinners) are left alone
          const target = animation.effect.target;
          animation.finish();
          if (!target || ended.get(animation)) continue;
          ended.set(animation, true);
          const seconds = (Number(timing.activeDuration) || 0) / 1000;
          if (animation.transitionProperty) {
            target.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, cancelable: true, propertyName: animation.transitionProperty, elapsedTime: seconds }));
          } else if (animation.animationName) {
            target.dispatchEvent(new AnimationEvent('animationend', { bubbles: true, cancelable: true, animationName: animation.animationName, elapsedTime: seconds }));
          }
        } catch (e) { /* an animation that cannot be finished stays as it is */ }
      }
    }
    hook.settleAnimations = settleAnimations;
    const settler = mine.setInterval(settleAnimations, 200);

    // To the page, a tab Claude is working in is a tab somebody is looking at.
    const quiet = (ev) => { if (active && ev.isTrusted) ev.stopImmediatePropagation(); };
    let spoofed = false;
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.hasFocus = () => true;
      window.addEventListener('visibilitychange', quiet, true);
      document.addEventListener('visibilitychange', quiet, true);
      spoofed = true;
    } catch (e) { /* the page keeps Safari's own answers */ }

    hook.keepAlive = { timers: () => timers.size, frames: () => frames.size, hidden: reallyHidden };

    undoKeepAlive.push(() => {
      active = false;
      mine.clearInterval(settler);
      // Timers already handed out keep working; new ones go back to Safari's own.
      for (const name of Object.keys(natives)) if (window[name] === mine[name]) window[name] = natives[name];
      if (spoofed) {
        try { delete document.visibilityState; delete document.hidden; delete document.hasFocus; } catch (e) { /* ignore */ }
        window.removeEventListener('visibilitychange', quiet, true);
        document.removeEventListener('visibilitychange', quiet, true);
      }
      hook.keepAlive = null;
      hook.settleAnimations = null;
    });
  }

  // ---------------------------------------------------------------- what the page's requests returned
  // For read_network_requests with bodies: what the page's own scripts sent and got back (fetch
  // and XMLHttpRequest). Kept in the page, read only when Claude asks, and shown only on a site
  // the person allowed. Credential-like values are hidden before anything leaves the page.
  // Installed only in Claude's tabs, like the dialogs. The page gets exactly what it asked for.

  const BODY_LIMIT = 4000;
  // As javascript_tool's results hide them; "author" is not "auth".
  const SECRET_KEY = /pass(word|wd)?|secret|token|auth(?!or)|session|cookie|api[-_]?key|credential|private[-_]?key|csrf|xsrf|jwt|bearer/i;
  const secretish = (s) => /^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}$/.test(s) ||
    (s.length >= 40 && s.length <= 4096 && /^[A-Za-z0-9+/_=.-]+$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) ||
    (s.length >= 40 && /^[0-9a-f]+$/i.test(s));
  function hideSecrets(text) {
    const trimmed = text.trim();
    if (/^[[{]/.test(trimmed)) {
      try {
        const walk = (v, key) => {
          if (key && SECRET_KEY.test(key) && v !== null && typeof v !== 'object' && v !== '') return '[hidden]';
          if (typeof v === 'string') return secretish(v) ? '[hidden]' : v;
          if (Array.isArray(v)) return v.map((x) => walk(x, ''));
          if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = walk(v[k], k); return o; }
          return v;
        };
        return JSON.stringify(walk(JSON.parse(trimmed), ''));
      } catch (e) { /* cut short, or not JSON after all: the passes below */ }
    }
    if (/^[\w.%~-]+=[^&\s]*(&[\w.%~-]+=[^&\s]*)*$/.test(trimmed)) {
      return trimmed.split('&').map((pair) => {
        const at = pair.indexOf('=');
        let key = pair.slice(0, at);
        try { key = decodeURIComponent(key); } catch (e) { /* keep as written */ }
        return SECRET_KEY.test(key) ? pair.slice(0, at) + '=[hidden]' : pair;
      }).join('&');
    }
    return text
      .replace(/("((?:[^"\\]|\\.)*)"\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (m, head, key) => (SECRET_KEY.test(key) ? head + '"[hidden]"' : m))
      .replace(/[A-Za-z0-9+/_=.-]{40,}/g, (m) => (secretish(m) ? '[hidden]' : m));
  }
  const textual = (type) => !type || /json|text|xml|javascript|x-www-form-urlencoded|graphql/i.test(type);
  function bodyText(body) {
    try {
      if (body == null) return '';
      if (typeof body === 'string') return body;
      if (body instanceof URLSearchParams) return body.toString();
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        const parts = [];
        for (const [k, v] of body.entries()) parts.push(encodeURIComponent(k) + '=' + (typeof v === 'string' ? encodeURIComponent(v) : '[file ' + (v.name || '') + ']'));
        return parts.join('&');
      }
      if (typeof Blob !== 'undefined' && body instanceof Blob) return '[' + (body.type || 'binary') + ', ' + body.size + ' bytes]';
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return '[binary, ' + body.byteLength + ' bytes]';
    } catch (e) { /* unreadable */ }
    return '';
  }
  // Reads no more of a response than is shown: a large body costs nothing extra.
  async function readSome(response) {
    const reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
    if (!reader) { const t = await response.text(); return { text: t.slice(0, BODY_LIMIT * 2), total: t.length }; }
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > BODY_LIMIT * 2) { try { reader.cancel(); } catch (e) { /* already done */ } return { text, total: null }; }
    }
    return { text, total: text.length };
  }

  function installNetwork() {
    hook.requests = [];
    const note = (entry) => { hook.requests.push(entry); if (hook.requests.length > 100) hook.requests.shift(); };
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
      window.fetch = function (input, init) {
        let entry = null;
        try {
          const req = typeof Request !== 'undefined' && input instanceof Request ? input : null;
          entry = {
            kind: 'fetch', time: Date.now(), host: location.host,
            method: String((init && init.method) || (req && req.method) || 'GET').toUpperCase(),
            url: new URL(req ? req.url : String(input), location.href).href,
            sent: bodyText(init && 'body' in init ? init.body : null), status: null,
          };
        } catch (e) { entry = null; }
        const result = nativeFetch.apply(this, arguments);
        if (entry) {
          note(entry);
          result.then((response) => {
            entry.status = response.status;
            entry.ms = Date.now() - entry.time;
            entry.type = response.headers.get('content-type') || '';
            if (!textual(entry.type)) { entry.got = '[' + (entry.type || 'binary') + ']'; return; }
            readSome(response.clone()).then((r) => { entry.got = r.text; entry.total = r.total; }, () => {});
          }, (err) => { entry.error = String((err && err.message) || err || 'failed'); entry.ms = Date.now() - entry.time; });
        }
        return result;
      };
    }
    const XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      const pending = new WeakMap();
      const nativeOpen = XHR.prototype.open;
      const nativeSend = XHR.prototype.send;
      XHR.prototype.open = function (method, url) {
        try { pending.set(this, { kind: 'xhr', host: location.host, method: String(method || 'GET').toUpperCase(), url: new URL(String(url), location.href).href, status: null }); } catch (e) { /* not ours to note */ }
        return nativeOpen.apply(this, arguments);
      };
      XHR.prototype.send = function (body) {
        const entry = pending.get(this);
        if (entry) {
          try {
            entry.time = Date.now();
            entry.sent = bodyText(body);
            note(entry);
            this.addEventListener('loadend', () => {
              try {
                entry.status = this.status;
                entry.ms = Date.now() - entry.time;
                entry.type = this.getResponseHeader('content-type') || '';
                if (this.status === 0) entry.error = 'failed';
                const kind = this.responseType;
                if (kind === '' || kind === 'text') {
                  const t = textual(entry.type) ? String(this.responseText || '') : '';
                  entry.got = textual(entry.type) ? t.slice(0, BODY_LIMIT * 2) : '[' + (entry.type || 'binary') + ']';
                  entry.total = t.length;
                } else if (kind === 'json') {
                  const t = JSON.stringify(this.response);
                  entry.got = String(t).slice(0, BODY_LIMIT * 2);
                  entry.total = String(t).length;
                } else entry.got = '[' + kind + ']';
              } catch (e) { /* the page's request goes on regardless */ }
            });
          } catch (e) { /* the page's request goes on regardless */ }
        }
        return nativeSend.apply(this, arguments);
      };
    }
    // What read_network_requests shows: secrets hidden, bodies cut.
    hook.requestsFor = (needle, limit) => hook.requests.filter((e) => !needle || e.url.toLowerCase().includes(needle)).slice(-limit).map((e) => {
      const shown = (raw, total) => {
        if (raw == null || raw === '') return null;
        const hidden = hideSecrets(String(raw));
        // total: null means there was more than was read; undefined, not applicable (a placeholder).
        const cut = hidden.length > BODY_LIMIT || total === null || (typeof total === 'number' && total > BODY_LIMIT);
        return { text: hidden.slice(0, BODY_LIMIT), cut, total: total == null ? null : total };
      };
      return { kind: e.kind, host: e.host, method: e.method, url: e.url, status: e.status, error: e.error || '', ms: e.ms == null ? null : e.ms, type: e.type || '', sent: shown(e.sent, e.sent ? e.sent.length : 0), got: shown(e.got, e.total) };
    });
  }

  // ---------------------------------------------------------------- confirm, or leave

  hook.confirm = (options) => {
    if (hook.confirmed) return true;
    hook.confirmed = true;
    installDialogs();
    installNetwork();
    if (options && options.keepAlive === false) { for (const fn of undoKeepAlive.splice(0)) { try { fn(); } catch (e) { /* ignore */ } } }
    return true;
  };

  installKeepAlive();

  if (given) {
    hook.confirm(given);
  } else {
    // Started on our own at document start: this may be somebody's own tab. If the
    // extension does not claim it shortly, take everything back out.
    later(() => {
      if (hook.confirmed) return;
      for (const fn of undoKeepAlive.splice(0).concat(undo.splice(0))) { try { fn(); } catch (e) { /* ignore */ } }
      try { delete window.__cisHook; } catch (e) { /* ignore */ }
    }, 2500);
  }
})();
