// Claufari: the part that runs in the page's own JavaScript world.
//
// It does four jobs, only in tabs Claude is using:
//   1. keeps a short log of console output and errors for read_console_messages;
//   2. answers JavaScript dialogs, which would otherwise freeze a background tab until a
//      person clicked, and notes pop-ups Safari blocked;
//   3. keeps the page running although its window is not on screen (see "staying alive");
//   4. keeps what the page's own requests sent and got back, for read_network_requests;
//   5. notes which media queries the page listens to, so emulate_media can tell those
//      listeners when the dark mode or print setting it fakes changes what they match;
//   6. while save_download waits, keeps the file a Download button makes.
//
// It can arrive two ways. Normally the extension injects it into a tab it knows is Claude's
// and confirms it at once. While Claude is in the middle of navigating, it is also
// registered to run at the very start of new documents, before the page's own scripts; in
// that case it cannot yet know whose tab it is in, so it installs only the harmless parts
// (the logs, the request recorder, staying alive), waits for the extension to confirm, and
// removes itself again, with everything it kept, if no confirmation comes.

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

  // Undone when the person stops sharing the tab (see "confirm, or leave").
  const undoDialogs = [];
  function swap(target, name, replacement) {
    const native = target[name];
    target[name] = replacement;
    undoDialogs.push(() => { if (target[name] === replacement) target[name] = native; });
    return native;
  }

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
      swap(HTMLInputElement.prototype, name, function () {
        if (guarded(this)) { hook.pickers = (hook.pickers || 0) + 1; return undefined; }
        return native.apply(this, arguments);
      });
    }
    const noteDialog = (type, message, answer) => {
      hook.dialogs.push({ type, message: clip(String(message == null ? '' : message), 1000), answer, time: Date.now() });
      if (hook.dialogs.length > 50) hook.dialogs.shift();
    };
    // Confirm and prompt are answered "Cancel" unless Claude armed the next one, so nothing
    // destructive is approved before it has seen the question.
    swap(window, 'alert', function (message) { noteDialog('alert', message, 'closed'); });
    swap(window, 'confirm', function (message) {
      const armed = hook.next;
      hook.next = null;
      const accept = !!(armed && armed.accept);
      noteDialog('confirm', message, accept ? 'OK' : 'Cancel');
      return accept;
    });
    swap(window, 'prompt', function (message, fallback) {
      const armed = hook.next;
      hook.next = null;
      if (armed && armed.accept) {
        const value = armed.text != null ? String(armed.text) : (fallback == null ? '' : String(fallback));
        noteDialog('prompt', message, 'OK with ' + JSON.stringify(value));
        return value;
      }
      noteDialog('prompt', message, 'Cancel');
      return null;
    });
    swap(window, 'open', function () {
      const opened = nativeOpen.apply(this, arguments);
      if (!opened) {
        try {
          hook.popups.push({ url: new URL(String(arguments[0] || 'about:blank'), location.href).href, time: Date.now() });
          if (hook.popups.length > 20) hook.popups.shift();
        } catch (e) { /* unparseable URL */ }
      }
      return opened;
    });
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
      // Timers already handed out keep working; new ones go back to Safari's own. The clear
      // functions stay this shim's (they pass any id they do not know to Safari's), so a timer
      // or frame handed out while the hook was in the page can still be stopped.
      const keep = ['clearTimeout', 'clearInterval', 'cancelAnimationFrame'];
      for (const name of Object.keys(natives)) if (window[name] === mine[name] && (!keep.includes(name) || (!timers.size && !frames.size))) window[name] = natives[name];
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
  // and XMLHttpRequest), shown only on a site the person allowed and only when Claude asks.
  // Credential-like values and card numbers are hidden, and bodies cut, the moment anything is
  // kept, and what is kept is out of the page's reach: only those cleaned copies ever leave.
  // The page gets exactly what it asked for. A body is recorded as the page reads it; one the
  // page leaves unread is read from a copy for at most a second and a half. Streams are never
  // copied, so a page can always stop one at once.
  // Like the console log, this starts at the very start of the document, before the extension
  // can say whose tab it is: a page's first requests are often the ones that matter. In a tab
  // that turns out not to be Claude's it stops, and what it kept is dropped unread, when the
  // hook takes itself back out.

  // ---- secrets (test/secrets.test.js runs this part on its own)
  const BODY_LIMIT = 4000; // shown per body
  const KEEP = BODY_LIMIT * 2; // kept per body
  const HIDDEN = '[hidden]';

  // Names whose values are hidden, matched after normalizing: lower case, camelCase split, and
  // everything but letters and digits turned into "_", so "cardNumber", "card[number]" and
  // "X-Auth-Token" all count. "author", "authority", "passenger" and "max_tokens" do not.
  const STRONG = new RegExp([
    'pass(word|wd|phrase|code)', '(^|_)pass(_|$)', 'passport_?(number|num|no)', '(^|_)pwd?(_|$)', 'secret', 'token(?!s(_|$))', 'cookie',
    'credential', 'csrf', 'xsrf', 'jwt', 'bearer', '(api|access|secret|private|signing|encryption|client|master|license)_?key',
    'signature', '(^|_)sig(_|$)', 'assertion', 'code_?verifier', '(^|_)(otp|totp|hotp|mfa|2fa)(_|$)', 'one_?time',
    '(verification|recovery|backup|security)_?code', '(^|_)pin(_?code)?(_|$)', 'cvc', 'cvv', 'cvn', '(^|_)csc(_|$)',
    '(^|_)cvd(_|$)', '(^|_)cid(_|$)', '(^|_)cv2(_|$)', 'verification_?value', 'card_?(verification|security)',
    'card_?(number|num|no|code)(_|$)', '(^|_)cc_?(num|number)(_|$)', '(^|_)pan(_|$)', '(^|_)ssn(_|$)', 'social_?security', 'iban',
    'routing_?number', 'account_?(number|num|no)(_|$)',
  ].join('|'));
  // These hide a value given straight to them, but not everything inside an object under them.
  const WEAK = /session|(^|_)sid(_|$)|auth(?!or(?!i[sz]))/;
  // Numbers are hidden only under names for numbers people keep secret.
  const NUMERIC = /pass|(^|_)pwd?(_|$)|(^|_)pin(_|$)|pin_?code|otp|cvc|cvv|cvn|csc|cvd|(^|_)cid(_|$)|cv2|verification|card|(^|_)cc_|(^|_)pan(_|$)|ssn|iban|routing|account|code/;
  const normal = (name) => String(name).replace(/%5B/gi, '[').replace(/%5D/gi, ']').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const secretName = (name) => { const n = normal(name); return STRONG.test(n) || WEAK.test(n); };

  function luhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = digits.charCodeAt(digits.length - 1 - i) - 48;
      if (i % 2) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0;
  }
  // A card number: 13 to 19 digits that start like a card network's and pass the check digit.
  const cardLike = (digits) => digits.length >= 13 && digits.length <= 19 && /^(4|5[1-5]|2[2-7]|3[47]|3[0689]|6(011|5|4[4-9]|2)|35)/.test(digits) && luhn(digits);
  // A token's look: long, mixing both cases with digits, or long hex. Paths and file names are not tokens.
  function secretish(s) {
    if (/^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}$/.test(s)) return true;
    if (s.length < 40 || (s.match(/\//g) || []).length > 1 || /\.(m?js|css|png|jpe?g|gif|svg|webp|avif|woff2?|ttf|json|html?|map)$/i.test(s)) return false;
    return (s.length <= 4096 && /^[A-Za-z0-9+/_=.-]+$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) || /^[0-9a-f]+$/i.test(s);
  }
  const keyLooking = (t) => /\d/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t)) || /=$/.test(t) || t.length >= 20;
  // name=value, name: value, "name": value, 'name': value, and \"name\": \"value\" inside a JSON
  // string. Only names are matched, and a value is taken only after a secret name, so this is
  // one pass, and the value of an ordinary name is still searched (next=https://...?token=...).
  const NAME = '[A-Za-z_][\\w.%\\[\\]-]{0,63}';
  // Quotes escaped once or more (JSON inside a JSON string, at any depth) count as quotes.
  const NAMED = new RegExp('(?:\\\\+"(' + NAME + ')\\\\+"|"(' + NAME + ')"|\'(' + NAME + ')\'|(' + NAME + '))\\s*[:=]\\s*(?!//)', 'g');
  const VALUE = /\\+"(?:(?!\\+")[\s\S])*\\+"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:\[hidden\]|[^\s&,;)}\]"'<>])+/y;
  function pairs(text) {
    let out = '';
    let from = 0;
    NAMED.lastIndex = 0;
    for (let m = NAMED.exec(text); m; m = NAMED.exec(text)) {
      if (!secretName(m[1] || m[2] || m[3] || m[4])) continue;
      const at = m.index + m[0].length;
      VALUE.lastIndex = at;
      const value = VALUE.exec(text);
      if (!value || /^\\?["']?(true|false|null)\\?["']?$/.test(value[0])) continue;
      out += text.slice(from, at) + HIDDEN;
      from = at + value[0].length;
      NAMED.lastIndex = from;
    }
    return out + text.slice(from);
  }

  // Values hidden wherever they appear: in plain text, in form bodies, in URLs and inside JSON strings.
  function scrubText(text) {
    let s = String(text)
      .replace(/-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----[\s\S]*?(-----END ([A-Z ]+ )?PRIVATE KEY-----|$)/g, HIDDEN)
      .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g, HIDDEN)
      .replace(/\b((sk|rk)_(live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|sk-(ant-)?[\w-]{20,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36})\b/g, HIDDEN)
      .replace(/\b(Bearer|bearer|Basic|Digest|Negotiate)(\s+)([A-Za-z0-9._~+/=-]{6,})/g, (m, scheme, gap, t) => (keyLooking(t) ? scheme + gap + HIDDEN : m))
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@"'\\]+):([^\s/@"'\\]+)@/gi, '$1$2:' + HIDDEN + '@')
      // webhook links carry their secret in the path
      .replace(/(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]+/g, '$1' + HIDDEN)
      .replace(/(discord(?:app)?\.com\/api\/webhooks\/\d+\/)[\w-]+/g, '$1' + HIDDEN)
      // JSON sent URL-encoded in a form value: shown decoded, if anything in it had to be hidden
      .replace(/([=:]\s*)((?:%7B|%5B)[^&\s"']*)/gi, (m, lead, coded) => {
        let plain;
        try { plain = decodeURIComponent(coded); } catch (e) { return m; }
        const clean = hideSecrets(plain);
        return clean === plain ? m : lead + clean;
      });
    s = pairs(s);
    return s
      .replace(/[A-Za-z0-9+/_=.-]{40,}/g, (m) => (secretish(m) ? HIDDEN : m))
      .replace(/(^|[^\d])(\d(?:[ -]?\d){12,18})(?!\d)/g, (m, lead, num) => (cardLike(num.replace(/[ -]/g, '')) ? lead + HIDDEN : m));
  }

  // JSON, read leniently so a body cut short works too, and written back as it came: numbers
  // keep every digit. A value under a secret name is hidden; under a strong one, so is
  // everything inside it. {"name": "Authorization", "value": ...} pairs count as well.
  // Anything that only looks like JSON (a log line in brackets, a JavaScript object) goes to the
  // plain-text rules instead.
  function scrubJson(text) {
    let out = '';
    const stack = []; // one per open object or array: { obj, hide, label, spot }
    let atName = false; // in an object, where a name comes next
    let name = null; // the name the next value belongs to
    const n = text.length;
    let i = 0;
    const top = () => stack[stack.length - 1] || null;
    const hiddenHere = (numeric) => {
      const t = top();
      if (t && t.hide) return true;
      if (name == null) return false;
      const k = normal(name);
      if (t && t.label && /^(value|val|content)$/.test(k)) return true;
      return (STRONG.test(k) || WEAK.test(k)) && (!numeric || NUMERIC.test(k));
    };
    while (i < n) {
      const ch = text[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
        const raw = text.slice(i + 1, Math.min(j, n));
        const end = j < n ? '"' : '';
        const t = top();
        if (t && t.obj && atName) {
          out += '"' + raw + end;
          name = raw;
          atName = false;
        } else {
          if (t && t.obj && name != null && /^(name|key|field|header|param)$/.test(normal(name)) && secretName(raw) && !t.label) {
            t.label = true;
            // {"value": "...", "name": "password"}: the value came first, so hide it now.
            if (t.spot) { out = out.slice(0, t.spot[0]) + '"' + HIDDEN + '"' + out.slice(t.spot[1]); t.spot = null; }
          }
          const start = out.length;
          out += '"' + (hiddenHere(false) ? HIDDEN : scrubText(raw.replace(/\\\//g, '/'))) + end;
          if (t && t.obj && !t.label && name != null && /^(value|val|content)$/.test(normal(name))) t.spot = [start, out.length];
        }
        i = j + 1;
        continue;
      }
      if (ch === '{' || ch === '[') {
        const t = top();
        stack.push({ obj: ch === '{', hide: !!((t && t.hide) || (name != null && STRONG.test(normal(name)))), label: false, spot: null });
        atName = ch === '{';
        name = null;
        out += ch;
        i++;
        continue;
      }
      if (ch === '}' || ch === ']') { stack.pop(); name = null; atName = false; out += ch; i++; continue; }
      if (ch === ',') { const t = top(); atName = !!(t && t.obj); name = null; out += ch; i++; continue; }
      let j = i;
      while (j < n && !/[\s,:{}[\]"]/.test(text[j])) j++;
      if (j === i) { out += ch; i++; continue; }
      const bare = text.slice(i, j);
      if (/^(true|false|null)$/.test(bare)) out += bare;
      else if (/^-?\d[\d.eE+-]*$/.test(bare)) out += hiddenHere(true) || cardLike(bare.replace(/^-/, '')) ? '"' + HIDDEN + '"' : bare;
      else return scrubText(text); // not JSON after all
      i = j;
    }
    return out;
  }

  function hideSecrets(text) {
    const s = String(text);
    const lead = (/^\s*\)\]\}'[^\n]*\n/.exec(s) || [''])[0];
    return /^\s*[[{]/.test(s.slice(lead.length)) ? lead + scrubJson(s.slice(lead.length)) : scrubText(s);
  }
  // A copy that shares no memory with the page's string, which may be very large.
  const fresh = (s) => JSON.parse(JSON.stringify(String(s)));
  // What is kept of a body: no more than can be shown, never ending in half a token, secrets hidden.
  function keep(raw, total) {
    let s = String(raw == null ? '' : raw);
    let cut = total === null || (typeof total === 'number' && total > s.length);
    if (s.length > KEEP) {
      s = s.slice(0, KEEP);
      const tail = /[^\s,&;{}[\]"]*$/.exec(s);
      if (tail && tail[0].length < 2048) s = s.slice(0, s.length - tail[0].length);
      cut = true;
    }
    return { text: fresh(hideSecrets(s)), cut, total: typeof total === 'number' ? total : null };
  }
  // ---- end of secrets

  const textual = (type) => !type || /json|text|xml|javascript|x-www-form-urlencoded|graphql/i.test(type);
  // Responses that may never end are read only by the page.
  const streaming = (type) => /event-stream|ndjson|jsonl|json-seq|stream\+json|x-mixed-replace|^\s*multipart\//i.test(type || '');
  const placeholder = (text) => ({ text, cut: false, total: null });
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

  function installNetwork() {
    if (hook.requestsFor) return;
    const requests = []; // out of the page's reach: only cleaned copies leave
    let recording = true;
    const readers = new Set();
    const note = (entry) => { if (!recording) return; requests.push(entry); if (requests.length > 100) requests.shift(); };
    const settle = (entry, raw, total) => { try { entry.got = keep(raw, total); } catch (e) { /* never break the page */ } };

    // A copy of a body the page left unread, read for at most `ms`.
    async function readCopy(copy, ms) {
      const reader = copy.body && typeof copy.body.getReader === 'function' ? copy.body.getReader() : null;
      if (!reader) return { text: '', total: null };
      readers.add(reader);
      const decoder = new TextDecoder();
      let text = '';
      let stopped = false;
      const stop = () => { stopped = true; try { reader.cancel().catch(() => {}); } catch (e) { /* already done */ } };
      const timer = later(stop, ms);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { if (!stopped) text += decoder.decode(); break; }
          text += decoder.decode(value, { stream: true });
          if (text.length > KEEP) { stop(); break; }
        }
      } finally {
        nativeClearTimeout.call(window, timer);
        readers.delete(reader);
      }
      return { text, total: stopped ? null : text.length };
    }

    const pages = new WeakMap(); // Response -> its entry, for the page's own fetch calls
    const nativeFetch = window.fetch;
    let wrappedFetch = null;
    if (typeof nativeFetch === 'function') {
      wrappedFetch = function (input, init) {
        if (!recording) return nativeFetch.apply(this, arguments);
        let entry = null;
        try {
          const req = typeof Request !== 'undefined' && input instanceof Request ? input : null;
          const sent = bodyText(init && 'body' in init ? init.body : null);
          entry = {
            kind: 'fetch', time: Date.now(),
            method: String((init && init.method) || (req && req.method) || 'GET').toUpperCase(),
            url: fresh(scrubText(new URL(req ? req.url : String(input), location.href).href)),
            sent: sent ? keep(sent, sent.length) : null, status: null,
          };
        } catch (e) { entry = null; }
        const result = nativeFetch.apply(this, arguments);
        if (entry) {
          note(entry);
          result.then((response) => {
            try {
              entry.status = response.status;
              entry.ms = Date.now() - entry.time;
              entry.type = response.headers.get('content-type') || '';
              if (!textual(entry.type)) { entry.got = placeholder('[' + (entry.type.split(';')[0].trim() || 'binary') + ']'); return; }
              if (streaming(entry.type)) { entry.got = placeholder('[a stream, read only by the page: not recorded]'); return; }
              pages.set(response, entry);
              // By the next task the page has had its turn. If it has not started on the body
              // (it may only check the status), read a copy instead.
              later(() => {
                if (!recording || entry.got || response.bodyUsed) return;
                let copy;
                try { copy = response.clone(); } catch (e) { return; }
                readCopy(copy, 1500).then((r) => { if (!entry.got) settle(entry, r.text, r.total); }, () => {});
              }, 0);
            } catch (e) { /* never break the page */ }
          }, (err) => { entry.error = String((err && err.message) || err || 'failed'); entry.ms = Date.now() - entry.time; });
        }
        return result;
      };
      window.fetch = wrappedFetch;
    }

    // What the page reads with text() or json() is recorded as it arrives, with no second read.
    const NativeResponse = typeof Response !== 'undefined' ? Response : null;
    const RP = NativeResponse ? NativeResponse.prototype : null;
    const nativeText = RP && RP.text;
    const nativeJson = RP && RP.json;
    let wrappedText = null;
    let wrappedJson = null;
    if (typeof nativeText === 'function' && typeof nativeJson === 'function') {
      wrappedText = function () {
        const entry = recording ? pages.get(this) : undefined;
        const read = nativeText.apply(this, arguments);
        if (entry) read.then((t) => settle(entry, t, t.length), () => {});
        return read;
      };
      wrappedJson = function () {
        const entry = recording ? pages.get(this) : undefined;
        if (!entry) return nativeJson.apply(this, arguments);
        // Parsed by Safari itself, so the page gets exactly the result, or the error, it would have.
        return nativeText.call(this).then((t) => { settle(entry, t, t.length); return nativeJson.call(new NativeResponse(t)); });
      };
      RP.text = wrappedText;
      RP.json = wrappedJson;
    }

    const XP = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    const nativeOpen = XP && XP.open;
    const nativeSend = XP && XP.send;
    let wrappedOpen = null;
    let wrappedSend = null;
    if (typeof nativeOpen === 'function' && typeof nativeSend === 'function') {
      const states = new WeakMap(); // XMLHttpRequest -> the request it is on now
      // Read while the object still holds this request's answer.
      const finish = (xhr, state) => {
        state.done = true;
        const entry = state.entry;
        try {
          entry.status = xhr.status;
          entry.ms = Date.now() - entry.time;
          entry.type = xhr.getResponseHeader('content-type') || '';
          if (xhr.status === 0) { entry.error = entry.error || 'failed'; return; }
          const kind = xhr.responseType;
          if ((kind === '' || kind === 'text') && textual(entry.type)) { const t = String(xhr.responseText || ''); settle(entry, t, t.length); }
          else if (kind === 'json') { const t = String(JSON.stringify(xhr.response)); settle(entry, t, t.length); }
          else entry.got = placeholder('[' + (kind || entry.type.split(';')[0].trim() || 'binary') + ']');
        } catch (e) { /* the page's request goes on regardless */ }
      };
      wrappedOpen = function (method, url) {
        if (recording) {
          try {
            const before = states.get(this);
            if (before && before.sent && !before.done) {
              // Pages often send the next request from the last one's onload, before our own
              // listener runs: the answer is still here now, and gone once open() has run.
              if (this.readyState === 4) finish(this, before);
              else { before.done = true; before.entry.error = 'ended by the page'; }
            }
            states.set(this, { sent: false, done: false, entry: { kind: 'xhr', method: String(method || 'GET').toUpperCase(), url: fresh(scrubText(new URL(String(url), location.href).href)), status: null } });
          } catch (e) { /* not ours to note */ }
        }
        return nativeOpen.apply(this, arguments);
      };
      wrappedSend = function (body) {
        const state = recording ? states.get(this) : undefined;
        if (state && !state.sent) {
          state.sent = true;
          const entry = state.entry;
          const xhr = this;
          try {
            entry.time = Date.now();
            const sent = bodyText(body);
            entry.sent = sent ? keep(sent, sent.length) : null;
            note(entry);
            const onEnd = () => {
              if (state.done || states.get(xhr) !== state) { xhr.removeEventListener('loadend', onEnd); return; }
              if (xhr.readyState !== 4) return; // the end of the request before this one
              xhr.removeEventListener('loadend', onEnd);
              finish(xhr, state);
            };
            xhr.addEventListener('loadend', onEnd);
          } catch (e) { /* the page's request goes on regardless */ }
        }
        return nativeSend.apply(this, arguments);
      };
      XP.open = wrappedOpen;
      XP.send = wrappedSend;
    }

    // Not Claude's tab after all, or no longer: stop, drop what was kept, and give the page its
    // own functions back. If the page has wrapped ours since, ours stays and only passes things on.
    undo.push(() => {
      recording = false;
      requests.length = 0;
      for (const reader of readers) { try { reader.cancel().catch(() => {}); } catch (e) { /* already done */ } }
      readers.clear();
      if (wrappedFetch && window.fetch === wrappedFetch) window.fetch = nativeFetch;
      if (wrappedText && RP.text === wrappedText) RP.text = nativeText;
      if (wrappedJson && RP.json === wrappedJson) RP.json = nativeJson;
      if (wrappedOpen && XP.open === wrappedOpen) XP.open = nativeOpen;
      if (wrappedSend && XP.send === wrappedSend) XP.send = nativeSend;
    });

    // What read_network_requests shows: copies, secrets already hidden, cut to what is shown.
    const shown = (b) => (b ? { text: b.text.slice(0, BODY_LIMIT), cut: !!b.cut || b.text.length > BODY_LIMIT, total: b.total } : null);
    hook.requestsFor = (needle, limit) => requests
      .filter((e) => !needle || e.url.toLowerCase().includes(String(needle).toLowerCase()))
      .slice(-Math.max(1, Math.min(Number(limit) || 50, 100)))
      .map((e) => ({ kind: e.kind, time: e.time, method: e.method, url: e.url, status: e.status, error: e.error || '', ms: e.ms == null ? null : e.ms, type: e.type || '', sent: shown(e.sent), got: shown(e.got) }));
  }

  // ---------------------------------------------------------------- media query listeners

  // Pages usually ask matchMedia('(prefers-color-scheme: dark)') once while loading and then
  // wait for "change". Only lists with a listener are kept, weakly, so nothing is held alive.
  function installMediaLists() {
    const lists = hook.mediaLists = new Set();
    const MP = window.MediaQueryList && window.MediaQueryList.prototype;
    if (!MP) return;
    const seen = new WeakSet();
    const keep = (list) => { if (list && !seen.has(list)) { seen.add(list); lists.add(new WeakRef(list)); } };
    const nativeAdd = EventTarget.prototype.addEventListener;
    const nativeAddListener = MP.addListener;
    const onchange = Object.getOwnPropertyDescriptor(MP, 'onchange');
    const added = function addEventListener(type) { if (type === 'change') keep(this); return nativeAdd.apply(this, arguments); };
    const addListener = function addListener() { keep(this); return nativeAddListener.apply(this, arguments); };
    Object.defineProperty(MP, 'addEventListener', { value: added, configurable: true, writable: true });
    if (nativeAddListener) MP.addListener = addListener;
    if (onchange && onchange.set) Object.defineProperty(MP, 'onchange', { configurable: true, enumerable: onchange.enumerable, get: onchange.get, set: function (f) { keep(this); onchange.set.call(this, f); } });
    undo.push(() => {
      if (MP.addEventListener === added) delete MP.addEventListener;
      if (nativeAddListener && MP.addListener === addListener) MP.addListener = nativeAddListener;
      if (onchange) Object.defineProperty(MP, 'onchange', onchange);
      lists.clear();
    });
  }

  // ---------------------------------------------------------------- downloads
  //
  // save_download clicks a page's Download button and keeps the file the page makes. Pages
  // build such a file in memory (a Blob), point an <a download> at a blob: link, click it and
  // revoke the link at once, so the file must be held at the moment it is made. Only while
  // save_download is waiting (armed): the Blobs the page makes are kept, and the save itself is
  // caught and kept from Safari, so no second copy or download prompt comes of it.
  let downloadsInstalled = false;
  function installDownloads() {
    if (downloadsInstalled) return;
    downloadsInstalled = true;
    const state = hook.download = { until: 0, blobs: new Map(), caught: null };
    const armed = () => Date.now() < state.until;
    const U = window.URL;
    const nativeCreate = U.createObjectURL;
    const create = function createObjectURL(obj) {
      const url = nativeCreate.apply(this, arguments);
      try {
        if (armed() && obj instanceof Blob) {
          state.blobs.set(url, obj);
          if (state.blobs.size > 20) state.blobs.delete(state.blobs.keys().next().value);
        }
      } catch (e) { /* keep the page working */ }
      return url;
    };
    U.createObjectURL = create;
    undo.push(() => { if (U.createObjectURL === create) U.createObjectURL = nativeCreate; });

    // An anchor that saves: one with a download attribute, or one pointing at a blob: or data: link.
    const saving = (a) => {
      try {
        if (!a || a.localName !== 'a' || !a.href) return false;
        return a.hasAttribute('download') || /^(blob|data):/i.test(a.href);
      } catch (e) { return false; }
    };
    const take = (a) => {
      if (state.caught) return;
      state.caught = { href: String(a.href), name: String(a.getAttribute('download') || ''), at: Date.now() };
    };
    const A = HTMLAnchorElement.prototype;
    const nativeClick = A.click;
    const click = function click() {
      if (armed() && saving(this)) { take(this); return undefined; }
      return nativeClick.apply(this, arguments);
    };
    A.click = click;
    // FileSaver-style code dispatches its own click event at an anchor not in the page.
    const hadDispatch = Object.prototype.hasOwnProperty.call(A, 'dispatchEvent');
    const nativeDispatch = A.dispatchEvent;
    const dispatch = function dispatchEvent(event) {
      if (armed() && event && event.type === 'click' && saving(this)) { take(this); return false; }
      return nativeDispatch.apply(this, arguments);
    };
    A.dispatchEvent = dispatch;
    // An anchor in the page, clicked by the person-like click save_download sends.
    const onClick = (event) => {
      if (!armed()) return;
      const a = event.target && event.target.closest ? event.target.closest('a') : null;
      if (saving(a)) { take(a); event.preventDefault(); }
    };
    window.addEventListener('click', onClick, true);
    undo.push(() => {
      if (A.click === click) A.click = nativeClick;
      if (A.dispatchEvent === dispatch) { if (hadDispatch) A.dispatchEvent = nativeDispatch; else delete A.dispatchEvent; }
      window.removeEventListener('click', onClick, true);
      state.blobs.clear();
      state.caught = null;
      if (hook.download === state) hook.download = null;
    });

    hook.armDownload = (ms) => {
      state.blobs.clear();
      state.caught = null;
      state.until = Date.now() + Math.max(0, Math.min(Number(ms) || 0, 60000));
      return true;
    };
    hook.disarmDownload = () => { state.until = 0; return true; };
    // What was caught: its link, the name the page gave, and the file's size and type when the
    // page made it in memory. The bytes are read with downloadPiece.
    hook.caughtDownload = () => {
      const c = state.caught;
      if (!c) return null;
      const blob = state.blobs.get(c.href) || null;
      return { href: c.href.slice(0, 2000), name: c.name.slice(0, 300), held: !!blob, size: blob ? blob.size : null, type: blob ? String(blob.type || '') : '' };
    };
    hook.downloadPiece = (offset, length) => {
      const c = state.caught;
      const blob = c ? state.blobs.get(c.href) : null;
      if (!blob) return Promise.resolve({ error: 'The file the page made is no longer held.' });
      const from = Math.max(0, Number(offset) || 0);
      const part = blob.slice(from, Math.min(from + Math.max(1, Number(length) || 1), blob.size));
      return part.arrayBuffer().then((buf) => {
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return { data: btoa(bin), end: from + bytes.length, total: blob.size };
      });
    };
    hook.forgetDownload = () => { state.until = 0; state.blobs.clear(); state.caught = null; return true; };
  }

  // ---------------------------------------------------------------- confirm, or leave

  hook.confirm = (options) => {
    if (hook.confirmed) return true;
    hook.confirmed = true;
    installDialogs();
    installDownloads();
    if (options && options.keepAlive === false) { for (const fn of undoKeepAlive.splice(0)) { try { fn(); } catch (e) { /* ignore */ } } }
    return true;
  };

  // Takes everything back out, as if Claude had never been in the tab, and forgets what was
  // kept. Also used when the person stops sharing a tab; sharing it again starts afresh.
  // Once only, and only this hook: a newer one may have taken its place by the time a timer
  // of this one fires.
  let left = false;
  function leave() {
    if (left) return;
    left = true;
    for (const fn of undoDialogs.splice(0).concat(undoKeepAlive.splice(0), undo.splice(0))) { try { fn(); } catch (e) { /* ignore */ } }
    try { if (window.__cisHook === hook) delete window.__cisHook; } catch (e) { /* ignore */ }
  }
  hook.release = () => { leave(); return true; };

  installKeepAlive();
  installNetwork();
  installMediaLists();

  if (given) {
    hook.confirm(given);
  } else {
    // Started on our own at document start: this may be somebody's own tab. If the
    // extension does not claim it shortly, take everything back out.
    later(() => { if (!hook.confirmed) leave(); }, 2500);
  }
})();
