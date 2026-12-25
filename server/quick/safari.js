/* global $, ObjC, Application, delay */
// Run by osascript (JavaScript for Automation), not by Node: the quick engine's hands in Safari.
// One request per line on standard input, { id, op, ... }, one answer per line, { id, ok } or
// { id, err, code }. See osa.js for the other end.
//
// Every request names a Safari window by its number, together with the process id Safari had when
// that window was opened: another run of Safari can give the same number to a window of the
// person's. A window that holds anything but the one tab Claude opened is left alone.

ObjC.import('AppKit');

function problem(code, message) { const e = new Error(message || code); e.code = code; return e; }

// macOS's list of running programs is empty now and then for a moment (seen twice in 40 runs on
// 24 Dec 2026), so an answer other than `expected` is looked at again before it is believed.
function safariPid(expected) {
  let pid = 0;
  for (let i = 0; i < 6; i++) {
    const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.Safari');
    pid = Number(running.count) ? running.objectAtIndex(0).processIdentifier : 0; // counts come as text
    if (expected ? pid === expected : pid) return pid;
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.03));
  }
  return pid;
}

// Claude's window with the address of its tab, if it is still there and holds just that one tab.
// One question to Safari: each costs a screen refresh, about 17 ms.
function own(m) {
  const pid = safariPid(m.pid);
  if (!pid || pid !== m.pid) throw problem('gone', `Safari runs as ${pid}, not ${m.pid}`);
  const win = Application('Safari').windows.byId(m.w);
  const urls = win.tabs.url();
  if (!urls.length) throw problem('gone'); // Safari keeps a closed window in its list for a while
  if (urls.length !== 1) throw problem('tabs');
  return { win, tab: win.tabs[0], url: String(urls[0] || '') };
}

const ops = {
  pid() { return safariPid(); },
  // Whether macOS lets us at all; it does not start Safari for that.
  may() { if (safariPid()) void Application('Safari').windows.length; return null; },
  // A new window on a blank page whose address holds a token only this request knows. The window
  // is found by that, never as "the newest one".
  open(m) {
    const S = Application('Safari');
    if (!safariPid()) S.launch();
    // While macOS asks whether Claude may control Safari, or Safari shows a question of its own, a
    // request waits, and it is carried out later even if this program has long been ended. Then it
    // had better be a harmless one: a window asked for right away turned up as a stray.
    void S.windows.length;
    S.Document({ url: 'about:blank#' + m.token }).make();
    const has = (t) => { try { return String(t.url()).endsWith('#' + m.token); } catch (e) { return false; } };
    for (let i = 0; i < 60; i++) {
      for (const win of S.windows()) {
        let tabs = [];
        try { tabs = win.tabs(); } catch (e) { continue; } // settings and the like have no tabs
        if (tabs.length === 1 && has(tabs[0])) return win.id();
        // Safari put it in one of the person's windows: take that tab away again.
        const stray = tabs.length > 1 && tabs.find(has);
        if (stray) { stray.close(); throw problem('no-window'); }
      }
      delay(0.05);
    }
    throw problem('no-window');
  },
  go(m) { own(m).tab.url = m.url; return null; },
  url(m) { return own(m).url; },
  // The address, and what the page says about itself (page.js).
  look(m) {
    const { tab, url } = own(m);
    if (!/^https?:/i.test(url)) return { url, page: null };
    const page = Application('Safari').doJavaScript(m.code, { in: tab });
    return { url, page: typeof page === 'string' ? page : null };
  },
  // `origin` is the site the script is meant for, by Safari's own word. The script checks it once
  // more from inside, in the same step as it runs.
  js(m) {
    const { tab, url } = own(m);
    if (m.origin && !url.toLowerCase().startsWith(m.origin + '/')) throw problem('moved');
    const r = Application('Safari').doJavaScript(m.code, { in: tab });
    return { url, r: typeof r === 'string' ? r : null };
  },
  bounds(m) {
    const { win } = own(m);
    const b = win.bounds();
    if (m.width || m.height) win.bounds = { x: b.x, y: b.y, width: m.width || b.width, height: m.height || b.height };
    const now = m.width || m.height ? win.bounds() : b;
    return { x: now.x, y: now.y, width: now.width, height: now.height };
  },
  front(m) { own(m).win.index = 1; return null; },
  close(m) { own(m).win.close(); return null; },
};

function codeOf(e) {
  if (e.code) return e.code;
  if (e.errorNumber === -1743) return 'automation';
  if (/Allow JavaScript from Apple Events/i.test(e.message)) return 'javascript';
  if (e.errorNumber === -1728 || e.errorNumber === -1719 || e.errorNumber === -600 || e.errorNumber === -609) return 'gone'; // no such window, Safari has quit
  return 'other';
}

function run() { // eslint-disable-line no-unused-vars
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  const answer = (r) => output.writeData($(JSON.stringify(r) + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
  let parts = [];
  for (;;) {
    const data = input.availableData;
    if (!Number(data.length)) return; // the engine is gone ("0", as text)
    const piece = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
    parts.push(piece);
    if (!piece.includes('\n')) continue; // a big request comes in many pieces
    const lines = parts.join('').split('\n');
    parts = [lines.pop()];
    for (const line of lines) {
      if (!line) continue;
      const m = JSON.parse(line);
      let r;
      try { r = { id: m.id, ok: ops[m.op](m) }; } catch (e) { r = { id: m.id, err: String(e.message || e), code: codeOf(e), n: e.errorNumber }; }
      answer(r);
    }
  }
}
