'use strict';
// claufari setup: the handful of choices and switches a new person has, asked once, in order.
//
// It tells you where things stand, asks what you want, opens the right settings page, and
// checks that each step took. What it cannot do for you, it says plainly:
//   * ticking the extension and choosing websites is Safari's own switch;
//   * "Allow everything" is a real click in the Claufari toolbar button, on purpose, so that
//     nothing running in a shell can grant it;
//   * the Accessibility permission for real clicks is macOS's switch;
//   * installing an extension into the Claude desktop app is that app's own Install button.

const { execFile } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { paths, readConfig } = require('./lib/config.js');
const doctor = require('./doctor.js');
const helper = require('./lib/axclient.js');

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs || 15000 }, (error, stdout) => resolve({ ok: !error, missing: !!(error && error.code === 'ENOENT'), out: String(stdout || '') }));
  });
}

// Answers come from the keyboard, or (for tests and scripted installs) from CIS_SETUP_ANSWERS
// as a comma-separated list. With neither, setup only reports and explains.
function asker() {
  const scripted = process.env.CIS_SETUP_ANSWERS !== undefined ? process.env.CIS_SETUP_ANSWERS.split(',') : null;
  const interactive = !scripted && process.stdin.isTTY;
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  return {
    canAsk: !!scripted || interactive,
    async ask(question, fallback) {
      if (scripted) { const a = (scripted.shift() || '').trim(); console.log(`${question} ${a || '(' + fallback + ')'}`); return a || fallback; }
      if (!rl) return fallback;
      return new Promise((resolve) => rl.question(question + ' ', (a) => resolve(a.trim() || fallback)));
    },
    close() { if (rl) rl.close(); },
  };
}

const say = (line) => console.log(line === undefined ? '' : line);
const step = (n, title) => say(`\n${n}. ${title}`);

async function liveStatus() {
  const s = await doctor.askStatus();
  const text = s.text || '';
  return {
    connected: /Connected\./.test(text),
    everyWebsite: /Website access granted in Safari: every website/.test(text),
    access: (/Website access granted in Safari: (.*?)\.?$/m.exec(text) || [])[1] || '',
    allowEverything: /switched on "Allow everything"/.test(text),
  };
}

// Whether the Claude desktop app already has the Claufari extension. Only looks.
// 'on', 'off' (installed but switched off in the Claude app) or '' (not installed).
function claudeBundleState() {
  const dir = process.env.CIS_CLAUDE_EXTENSIONS || path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'Claude Extensions');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return ''; }
  const id = names.find((name) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, name, 'manifest.json'), 'utf8')).name === 'claufari'; } catch (e) { return false; }
  });
  if (!id) return '';
  try {
    if (JSON.parse(fs.readFileSync(path.join(path.dirname(dir), 'Claude Extensions Settings', id + '.json'), 'utf8')).isEnabled === false) return 'off';
  } catch (e) { /* no settings file: Claude counts it as on */ }
  return 'on';
}

async function main() {
  const q = asker();
  let problems = 0;
  say('Claufari setup');
  say(q.canAsk ? 'A few questions, in order. Press Return to accept the answer in brackets.' : 'Not run from a keyboard, so this only reports where things stand and what to do.');

  // 1. The app
  step(1, 'The app');
  const app = doctor.appPath();
  const binary = path.join(app, 'Contents', 'MacOS', 'Claufari');
  if (!fs.existsSync(binary) || !readConfig()) {
    say('   Claufari is not installed yet. Run scripts/install.sh in the Claufari folder, then run this again.');
    q.close();
    return 1;
  }
  say('   Installed.');

  // 2. Safari's switch
  step(2, "Safari's switch");
  let state = (await run(binary, ['--state'])).out.trim();
  // A copy built without an Apple certificate is what Safari calls unsigned: it is not even
  // in the Extensions list until the person allows unsigned extensions, so "tick Claufari"
  // alone would be a dead end.
  const unsigned = (await doctor.signature(app)).adhoc;
  const again = '   Safari forgets that permission whenever it quits, so b and c are needed again after each restart of Safari.';
  const explained = unsigned && state !== 'enabled';
  if (explained) {
    say('   This copy was built without an Apple certificate, so Safari counts its extension as unsigned');
    say('   and keeps it out of its list until you allow unsigned extensions. Three ticks, in this order:');
    doctor.UNSIGNED_STEPS.forEach((line, i) => say(`     ${'abc'[i]}. ${line}`));
    say(again);
    say('   A free Apple ID certificate avoids that for good: see "About signing" in the README.');
  }
  for (let tries = 0; state !== 'enabled' && tries < 3; tries++) {
    if (!unsigned || tries > 0) say('   The extension is not switched on in Safari yet.');
    if (!q.canAsk) { if (!unsigned) say('   Do this: Safari > Settings > Extensions > tick "Claufari".'); break; }
    if (unsigned) {
      await q.ask(tries ? '   Check a, b and c above, then press Return here.' : '   Press Return here when all three are ticked.', '');
    } else {
      await run(binary, ['--show-settings'], 20000);
      await q.ask('   Safari\'s Extensions settings should be open. Tick "Claufari", then press Return here.', '');
    }
    state = (await run(binary, ['--state'])).out.trim();
  }
  if (state === 'enabled') {
    say('   The extension is switched on.');
    if (unsigned && !explained) {
      say('   This copy is unsigned (built without an Apple certificate). After each restart of Safari it needs:');
      doctor.UNSIGNED_STEPS.slice(1).forEach((line) => say(`     ${line}`));
    }
  } else problems++;

  // 3. Websites
  step(3, 'Which websites Safari lets the extension touch');
  let live = state === 'enabled' ? await liveStatus() : { connected: false };
  if (!live.connected) {
    say(state === 'enabled' ? '   Safari is not running, or the extension has not connected yet. Open Safari and run this again to check this step.' : '   (Checked once the extension is switched on.)');
  } else if (live.everyWebsite) {
    say('   Every website. Claude can still only act where you allow it (next step).');
  } else {
    say(`   At the moment: ${live.access || 'none'}.`);
    say('   Claufari can only work on sites allowed here. For all of them: Safari > Settings > Extensions > Claufari > "Always Allow on Every Website".');
    if (q.canAsk) { await q.ask('   Press Return when you have chosen.', ''); live = await liveStatus(); say(live.everyWebsite ? '   Every website.' : `   Now: ${live.access || 'none'}.`); }
  }

  // 4. How Claude gets permission to act
  step(4, 'How Claude gets permission to act on a site');
  say('   Claude can always read a site. Clicking, typing and filling forms need your yes.');
  if (live.connected) {
    say(`   Right now: ${live.allowEverything ? 'allow everything (except your never-list)' : 'you are asked the first time, per site'}.`);
    if (q.canAsk) {
      const want = await q.ask('   [1] Ask me the first time, per site (recommended)   [2] Allow everything except the never-list   Choose 1 or 2:', live.allowEverything ? '2' : '1');
      const wantAll = want === '2';
      if (wantAll !== live.allowEverything) {
        say(`   That switch is a real click, so that no program can flip it for you: click the Claufari button in Safari's toolbar and turn "Allow everything" ${wantAll ? 'on' : 'off'}.`);
        await q.ask('   Press Return when you have done it.', '');
        live = await liveStatus();
        say(live.allowEverything === wantAll ? '   Done.' : '   It has not changed yet. You can do it any time from the toolbar button.');
      } else say('   Kept as it is.');
    }
  } else {
    say('   Asked per site by default. To change it, use the Claufari button in Safari\'s toolbar ("Allow everything").');
  }

  // 5. Real clicks
  step(5, 'Real clicks');
  say('   Normally Claude\'s clicks are made by script inside the page. Some sites only accept a genuine click.');
  say('   With real clicks on, a small helper presses the element through macOS Accessibility: your pointer does not move and Safari stays in the background.');
  const config = readConfig();
  let allowed = false;
  if (config.realClicks) { try { allowed = !!(await helper.askStarting('status')).allowed; } catch (e) { allowed = false; } }
  say(`   Right now: ${config.realClicks ? (allowed ? 'on, and macOS has allowed the helper' : 'switched on, but macOS has not allowed the helper yet') : 'off'}.`);
  if (q.canAsk && !(config.realClicks && allowed)) {
    const yes = /^y/i.test(await q.ask('   Turn real clicks on? [y/N]', 'n'));
    if (yes) {
      config.realClicks = true;
      fs.writeFileSync(paths().config, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      try { allowed = !!(await helper.askStarting('ask')).allowed; } catch (e) { say(`   The helper could not be started (${e.message}). Run: claufari doctor`); }
      if (!allowed) {
        await run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']);
        await q.ask('   System Settings > Privacy & Security > Accessibility should be open. Switch on "Claufari Helper", then press Return here.', '');
        try { allowed = !!(await helper.askStarting('status')).allowed; } catch (e) { allowed = false; }
      }
      say(allowed ? '   Real clicks are on.' : '   Switched on, but the helper is not allowed yet. Until it is, clicks stay simulated. Check later with: claufari real-clicks status');
    } else if (config.realClicks) say('   Left as it is. Turn it off with: claufari real-clicks off');
    else say('   Left off. Turn it on later with: claufari real-clicks on');
  }

  // 6. Claude Code
  step(6, 'Claude Code and other AI tools');
  const server = path.join(app, 'Contents', 'Resources', 'server', 'mcp-server.js');
  let codeHasIt = false;
  if (process.env.CIS_DOCTOR_SKIP_CLAUDE) say('   (Skipped.)');
  else {
    const reg = await run('claude', ['mcp', 'get', 'claufari'], 20000);
    if (reg.missing) say(`   The claude command was not found. If you use Claude Code, register Claufari with:\n   claude mcp add claufari -s user -- node "${server}"`);
    else if (/claufari/.test(reg.out) && reg.ok) { codeHasIt = true; say('   Claude Code: registered. New sessions get the Safari tools.'); }
    else if (q.canAsk && /^y/i.test(await q.ask('   Not registered with Claude Code yet. Register it now? [Y/n]', 'y'))) {
      const added = await run('claude', ['mcp', 'add', 'claufari', '-s', 'user', '--', 'node', server], 30000);
      codeHasIt = added.ok;
      say(added.ok ? '   Claude Code: registered. New sessions get the Safari tools.' : '   That did not work. Run: claufari doctor');
    } else say(`   Claude Code: not registered. To do it yourself:\n   claude mcp add claufari -s user -- node "${server}"`);
    await require('./clients.js').offer(q, say, server);
  }

  // 7. The Claude desktop app
  const claudeApp = [process.env.CIS_CLAUDE_APP, '/Applications/Claude.app', path.join(os.homedir(), 'Applications', 'Claude.app')].filter(Boolean).find((p) => fs.existsSync(p));
  if (claudeApp) {
    step(7, 'The Claude app');
    const bundle = path.join(app, 'Contents', 'Resources', 'Claufari.mcpb');
    const state = claudeBundleState();
    // The Claude app hands its extensions to its own Code chats too, so with Claude Code
    // registered as well, every Code chat there would load the Safari tools twice.
    if (codeHasIt && state === 'on') {
      say('   Claufari is in the Claude app and in Claude Code, so the app\'s Code chats load the Safari tools twice.');
      say('   If you only use Code chats there, switch Claufari off in the Claude app\'s extension settings.');
    } else if (state === 'off') say('   The Claude app has Claufari, switched off in the Claude app.');
    else if (state === 'on') say('   Already added to the Claude app.');
    else if (codeHasIt) {
      say('   Not offered: Claude Code already has Claufari, and the Claude app passes its extensions to its Code');
      say('   chats, so adding it would load every Safari tool twice there. Only for Safari in the app\'s other chats,');
      say(`   double-click: ${bundle}`);
    } else {
      say('   The Claude desktop app\'s own chats can use Safari too, through an extension that only starts this');
      say('   same Claufari; nothing extra runs, and nothing leaves this Mac that Claude did not read.');
      if (!fs.existsSync(bundle)) say('   This copy has no bundle for it. Run claufari update (or scripts/install.sh), then this again.');
      else if (q.canAsk && /^y/i.test(await q.ask('   Add Claufari to the Claude app? Claude will show its own Install button. [y/N]', 'n'))) {
        const opened = await run('/usr/bin/open', ['-a', claudeApp, bundle]);
        say(opened.ok ? '   Claude should be showing "Claufari" with an Install button. That click is yours; then Safari tools appear in new chats.' : `   That did not open. Double-click this file instead: ${bundle}`);
      } else say(`   Left out. To add it later, double-click: ${bundle}`);
    }
  }

  q.close();
  say('\nThat is everything. Start a new Claude session and ask it to do something in Safari;');
  say('a session that is already open can use the claufari command (claufari help).');
  say('If anything misbehaves: claufari doctor');
  return problems ? 1 : 0;
}

module.exports = { main };
