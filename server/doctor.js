'use strict';
// claufari doctor: checks every link of the chain and says exactly what to do about the
// first thing that is wrong. Install trouble is the most common complaint about tools like
// this one, and "it does not work" is hard to act on.
//
// It only looks. Nothing is changed, started in Safari or sent anywhere.

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { paths, readConfig } = require('./lib/config.js');

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs || 8000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout || ''), err: String(stderr || ''), missing: !!(error && error.code === 'ENOENT') });
    });
  });
}

// The app this server belongs to, when it runs from inside one; otherwise the usual place.
function appPath() {
  if (process.env.CIS_APP) return process.env.CIS_APP;
  const inside = path.resolve(__dirname, '..', '..', '..');
  if (inside.endsWith('.app')) return inside;
  return path.join(os.homedir(), 'Applications', 'Claufari.app');
}

// One call to safari_status through a real server process, as a Claude session would make it.
function askStatus() {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(__dirname, 'mcp-server.js')], { env: { ...process.env, CIS_NO_LAUNCH: '1', CIS_CHECK: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); try { proc.kill(); } catch (e) { /* gone */ } resolve(value); };
    const timer = setTimeout(() => finish({ text: '', error: 'no answer within 20 s' }), 20000);
    proc.on('error', (e) => finish({ text: '', error: e.message }));
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (msg.id === 1) proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'safari_status', arguments: {} } }) + '\n');
        if (msg.id === 2) {
          const result = msg.result || {};
          finish({ text: (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), isError: !!result.isError });
        }
      }
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claufari doctor', version: '1' } } }) + '\n');
  });
}

// How the installed app is signed. An ad hoc signature (no Apple certificate) is what Safari
// calls unsigned: it keeps the extension out of its list until the person allows that.
async function signature(app) {
  const verify = await run('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
  const detail = await run('/usr/bin/codesign', ['-dv', app]);
  return { broken: verify.code !== 0, adhoc: /Signature=adhoc/.test(detail.err + detail.out) };
}

// Where Safari 27 keeps the switch (measured in 27.2: Settings > Developer, which only shows
// once "Show features for web developers" is ticked under Advanced).
const UNSIGNED_STEPS = [
  'Safari > Settings > Advanced: tick "Show features for web developers".',
  'Safari > Settings > Developer: tick "Allow unsigned extensions" (Safari asks for your password).',
  'Safari > Settings > Extensions: tick "Claufari".',
];

// The quick start has no app and no extension to look for: only Safari, the Mac and the bridge.
async function diagnoseQuick(add) {
  const config = readConfig();
  add(!!config, config ? 'Settings are in place' : 'There are no settings yet', 'Ask Claude to do something in Safari once: that makes them.');
  const running = (await run('/usr/bin/pgrep', ['-x', 'Safari'])).code === 0;
  add(running ? true : 'warn', running ? 'Safari is running' : 'Safari is not running', 'Nothing to fix: Claufari starts Safari in the background when a session needs it.');
  const { text = '', error } = await askStatus();
  if (!/Connected through the quick start/.test(text)) { add(/^Connected\./.test(text) ? true : false, /^Connected\./.test(text) ? 'Safari\'s Claufari extension is connected and does the work' : 'The quick start does not answer', error || text.split('\n')[0]); return; }
  add(true, 'The quick start is running (Claufari without Safari\'s extension)');
  const not = /NOT READY: (.*)/.exec(text);
  if (not) add(false, 'Safari or the Mac does not allow Claufari to work yet', not[1]);
  const newer = /A newer Claufari \((.*?)\)/.exec(text);
  if (newer) add('warn', `A newer Claufari (${newer[1]}) is out`, 'Get it from https://github.com/StopBanning/claufari/releases/latest and open it.');
  if (/STOPPED/.test(text)) add('warn', 'Claude is stopped: someone pressed Stop', 'The small window on this Mac lets Claude go on.');
}

async function diagnose() {
  const checks = [];
  // area: 'safari' for Safari and the chain to it, 'other' for the rest (real clicks, updating,
  // Claude Code). Only Safari's decide whether an update left Safari answering (safariFailed).
  let area = 'safari';
  const add = (ok, title, fix) => checks.push({ ok, title, fix: ok === true ? '' : fix || '', area });

  // 1. Node
  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 18, `Node ${process.versions.node}`, 'Claufari needs Node 18 or newer. Install a current Node (for example: brew install node).');

  if (process.env.CIS_QUICK === '1') { await diagnoseQuick(add); return checks; }

  // 2. The app and its signature
  const app = appPath();
  const appThere = fs.existsSync(path.join(app, 'Contents', 'Info.plist'));
  let appVersion = '';
  if (!appThere) {
    add(false, `The app is not installed (${app.replace(os.homedir(), '~')})`, 'Run scripts/install.sh in the Claufari folder.');
  } else {
    try { appVersion = JSON.parse(fs.readFileSync(path.join(app, 'Contents', 'PlugIns', 'Claufari Extension.appex', 'Contents', 'Resources', 'manifest.json'), 'utf8')).version || ''; } catch (e) { appVersion = ''; }
    const { broken, adhoc } = await signature(app);
    if (broken) add(false, 'The app\'s signature is broken', 'Rebuild and reinstall it: scripts/install.sh.');
    else if (adhoc) add('warn', 'The app is signed ad hoc, so Safari treats its extension as unsigned', 'After every launch of Safari: Settings > Developer > tick "Allow unsigned extensions", then Settings > Extensions > tick "Claufari" (claufari setup walks through it). To avoid that, create an "Apple Development" certificate on this Mac (Xcode > Settings > Apple Accounts > Manage Certificates, a free Apple ID is enough) and run scripts/install.sh again; it says so if macOS does not accept the certificate.');
    else add(true, `The app is installed and signed${appVersion ? ' (extension ' + appVersion + ')' : ''}`);

    // 3. Safari's own switch
    const state = (await run(path.join(app, 'Contents', 'MacOS', 'Claufari'), ['--state'], 10000)).out.trim();
    if (state === 'enabled') add(true, 'The extension is switched on in Safari');
    else if (state === 'disabled') add(false, 'The extension is switched off in Safari', 'Safari > Settings > Extensions: tick "Claufari", then choose "Always Allow on Every Website" (or the sites you want).');
    else add('warn', 'Safari did not say whether the extension is switched on', 'Open the Claufari app once so Safari notices it, then look in Safari > Settings > Extensions.');
  }

  // 4. Bridge settings
  const config = readConfig();
  if (!config) add(false, 'There are no bridge settings yet', 'Run scripts/install.sh: it creates the secret the extension and the bridge share.');
  else {
    let mode = 0;
    try { mode = fs.statSync(paths().config).mode & 0o777; } catch (e) { mode = 0; }
    if (mode & 0o077) add('warn', 'The settings file can be read by other users of this Mac', `Run: chmod 600 "${paths().config}"`);
    else add(true, `Bridge settings are in place (port ${config.port})`);
  }

  // 5. Safari
  const safari = await run('/usr/bin/pgrep', ['-x', 'Safari']);
  const safariRunning = safari.code === 0;
  add(safariRunning ? true : 'warn', safariRunning ? 'Safari is running' : 'Safari is not running', 'Nothing to fix: Claufari starts Safari in the background when a session needs it.');

  // 6-8. The live chain: server -> bridge -> extension
  if (config) {
    let status = await askStatus();
    // The very first call after the bridge starts can come back with only half the picture.
    if (/Connected\./.test(status.text || '') && !/Website access granted/.test(status.text || '')) status = await askStatus();
    const text = status.text || '';
    if (/Connected\./.test(text) && !/not answering its tab and window requests/.test(text)) {
      add(true, 'The bridge reaches the extension in Safari');
      const live = (/extension (\d+\.\d+\.\d+)/.exec(text) || [])[1] || '';
      if (appVersion && live && live !== appVersion) add(false, `Safari is running extension ${live}, but ${appVersion} is installed`, 'Quit Safari and open it again so it loads the installed version.');
      const access = (/Website access granted in Safari: (.*?)\.?$/m.exec(text) || [])[1] || '';
      if (/every website/.test(access)) add(true, 'Safari lets the extension work on every website');
      else if (!access) add('warn', 'Could not read which websites Safari lets the extension work on', 'Run claufari doctor again in a moment.');
      else add('warn', `Safari lets the extension work on: ${access}`, 'Claufari can only touch sites allowed here. To allow all: Safari > Settings > Extensions > Claufari > "Always Allow on Every Website".');
      const prof = /Claufari is on in (\d+) Safari profiles(?:: (.*?)\. This session)?/.exec(text) || [];
      if (Number(prof[1]) > 1) add(true, `Claufari is on in ${prof[1]} Safari profiles${prof[2] ? ': ' + prof[2] : ''}`, 'Name each one, and choose where Claude starts, from the Claufari toolbar button in that profile.');
      if (/STOPPED/.test(text)) add('warn', 'Claude is stopped: someone pressed Stop', 'Click the Claufari toolbar button in Safari and choose Resume.');
    } else if (/not answering its tab and window requests/.test(text)) {
      add(true, 'The bridge reaches the extension in Safari');
      add(false, 'Safari is not answering the extension\'s tab and window requests', 'Safari itself has hung for Claufari. Quit Safari and open it again; retrying without that will not help.');
    } else {
      const why = safariRunning ? `Safari is running but the extension did not answer${status.error ? ` (${status.error})` : ''}.` : 'Safari is not running, and doctor does not start it.';
      add(safariRunning ? false : 'warn', 'The bridge cannot reach the extension', `${why} Open Safari; if it still fails, check that the extension is switched on (above), then quit and reopen Safari.`);
    }
  }

  // Real clicks (optional)
  area = 'other';
  if (config) {
    const helper = require('./lib/axclient.js');
    const installed = !!helper.helperApp();
    if (!config.realClicks) {
      add(true, 'Real clicks are off (clicks are simulated in the page)' + (installed ? '' : '; the helper is not installed'));
    } else if (!installed && !process.env.CIS_AX_HELPER) {
      add(false, 'Real clicks are switched on but the helper is not installed', 'Run scripts/install.sh: it builds the helper into the app.');
    } else {
      let allowed = null;
      try { allowed = !!(await helper.askStarting('status')).allowed; } catch (e) { allowed = null; }
      if (allowed === true) add(true, 'Real clicks are on and the helper is allowed to use Accessibility');
      else if (allowed === false) add(false, 'Real clicks are switched on but macOS has not allowed the helper', 'System Settings > Privacy & Security > Accessibility: switch on "Claufari Helper". Until then clicks stay simulated.');
      else add(false, 'Real clicks are switched on but the helper does not answer', 'Run: claufari real-clicks on');
    }
  }

  // 8b. Updating by itself (docs/design/auto-update.md)
  {
    const U = require('./lib/updates.js');
    const st = U.readState();
    const cfg = readConfig() || {};
    const when = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (cfg.autoUpdate === false) add(true, 'Updates by itself: off (autoUpdate is false in config.json); claufari update installs the newest release by hand');
    else if (st.lastError && st.lastError.message) add('warn', `Updates by itself: the last update failed on ${when(st.lastError.at)}: ${String(st.lastError.message).slice(0, 160)}`, 'It tries again the next day while Claude uses Safari. To see the whole build output, run: claufari update');
    else if (st.skipped) add(true, `Updates by itself: on, but this copy is left alone (${st.skipped})`);
    else add(true, `Updates by itself: on, last checked ${st.checkedAt ? when(st.checkedAt) : 'not yet'}`);
  }

  // 9. Registration with Claude Code
  if (!process.env.CIS_DOCTOR_SKIP_CLAUDE) {
    const reg = await run('claude', ['mcp', 'get', 'claufari'], 20000);
    if (reg.missing) add('warn', 'The claude command is not on your PATH, so registration was not checked', 'If you use Claude Code, register the server: claude mcp add claufari -s user -- node "' + path.join(app, 'Contents', 'Resources', 'server', 'mcp-server.js') + '"');
    else if (/Connected/.test(reg.out)) add(true, 'Claude Code has the server registered and can start it');
    else if (/claufari/.test(reg.out)) add(false, 'Claude Code has the server registered but could not start it', 'Run: claude mcp get claufari   and check the path it shows still exists.');
    else add(false, 'Claude Code does not have the server registered', 'Run: claude mcp add claufari -s user -- node "' + path.join(app, 'Contents', 'Resources', 'server', 'mcp-server.js') + '"   (new sessions get the tools; open ones can use the claufari command).');
  }

  return checks;
}

function format(checks) {
  const lines = [];
  for (const c of checks) {
    lines.push(`${c.ok === true ? 'ok   ' : c.ok === 'warn' ? 'note ' : 'FAIL '} ${c.title}`);
    if (c.fix) lines.push(`      ${c.fix}`);
  }
  const failed = checks.filter((c) => c.ok === false).length;
  const notes = checks.filter((c) => c.ok === 'warn').length;
  lines.push('');
  lines.push(failed ? `${failed} problem${failed === 1 ? '' : 's'} to fix${notes ? `, ${notes} note${notes === 1 ? '' : 's'}` : ''}. Start with the first FAIL.` : `Everything needed is in place${notes ? ` (${notes} note${notes === 1 ? '' : 's'} above)` : ''}.`);
  return { text: lines.join('\n'), failed };
}

// Whether a check about Safari or the chain to it failed (warnings do not count).
const safariFailed = (checks) => checks.some((c) => c.ok === false && c.area !== 'other');

module.exports = { safariFailed, diagnose, format, askStatus, appPath, signature, UNSIGNED_STEPS };
