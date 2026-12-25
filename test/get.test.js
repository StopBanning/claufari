'use strict';
// scripts/get.sh and its quick start: a stand-in for the claude command, an empty home folder and
// a bundle from this tree. Building the full version is covered by the harness (command line).
//   node --test test/get.test.js

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GET = path.join(ROOT, 'scripts', 'get.sh');
const mac = { skip: process.platform !== 'darwin' && 'macOS only' };
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function lab({ registered = '', node = '' } = {}) {
  const home = fs.mkdtempSync('/tmp/cis-g-');
  made.push(home);
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  if (node) fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\ncase "$1" in -v) echo v${node}.0.0;; *) echo 0;; esac\n`, { mode: 0o755 });
  else fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "$*" >> "${home}/claude.txt"\nif [ "$2" = get ]; then [ -n "${registered}" ] && echo "  Args: ${registered}" && exit 0; exit 1; fi\n`, { mode: 0o755 });
  execFileSync('/bin/bash', [path.join(ROOT, 'scripts', 'build-bundle.sh'), home], { stdio: 'ignore' });
  // Should a mistake ever lead to the full version here: there is nothing to download it from, and
  // the installer would leave Safari and a running Claufari alone.
  const env = { CLAUFARI_REPO: '/nowhere', SKIP_REGISTER: '1', HOME: home, PATH: bin + ':/usr/bin:/bin', CLAUFARI_BUNDLE: 'file://' + path.join(home, 'Claufari.mcpb') };
  return {
    home, env,
    server: path.join(home, '.claufari-quick', 'server', 'index.js'),
    claude: () => { try { return fs.readFileSync(path.join(home, 'claude.txt'), 'utf8').trim().split('\n'); } catch (e) { return []; } },
    run: (...args) => { const r = spawnSync('/bin/bash', [GET, ...args], { env, encoding: 'utf8', timeout: 20000 }); return { code: r.status, out: r.stdout + r.stderr }; },
    // At a keyboard: expect gives it a terminal of its own.
    typed: (answer) => {
      const r = spawnSync('/usr/bin/expect', ['-c', `set timeout 15; spawn /bin/bash ${GET}; expect "1/2"; send "${answer}\\r"; expect eof`], { env, encoding: 'utf8', timeout: 20000 });
      return { code: r.status, out: r.stdout + r.stderr };
    },
  };
}

test('the quick start needs Node only: it unpacks the file and tells Claude Code about it', mac, () => {
  const l = lab();
  const r = l.run('quick');
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(fs.existsSync(l.server));
  assert.deepStrictEqual(l.claude().filter((c) => c.includes(' add ')), [`mcp add claufari -s user -- node ${l.server}`]);
  assert.match(r.out, /new Claude session/i);
  fs.writeFileSync(path.join(l.home, '.claufari-quick', 'old.txt'), 'from an older version');
  assert.strictEqual(l.run('quick').code, 0);
  assert.ok(fs.existsSync(l.server));
  assert.ok(!fs.existsSync(path.join(l.home, '.claufari-quick', 'old.txt')), 'the newer copy takes the place of the older one');
});

test('a Claufari that Claude Code already knows is left as it is', mac, () => {
  const l = lab({ registered: '/Applications/Claufari.app/x/mcp-server.js' });
  const r = l.run('quick');
  assert.deepStrictEqual(l.claude().filter((c) => c.includes(' add ')), []);
  assert.match(r.out, /claude mcp remove claufari -s user/);
});

test('at a keyboard it asks first; anything but a clear answer changes nothing', mac, () => {
  const l = lab();
  const r = l.typed('1');
  assert.match(r.out, /Quick start/);
  assert.match(r.out, /Full version/);
  assert.ok(fs.existsSync(l.server), r.out);
  const m = lab();
  const none = m.typed('x');
  assert.ok(!fs.existsSync(m.server));
  assert.match(none.out, /Nothing was installed/);
});

test('an old Node, a missing file and a file without the quick start are named, and nothing is left', mac, () => {
  const old = lab({ node: '18' });
  assert.match(old.run('quick').out, /Node 22 or newer/);
  const l = lab();
  l.env.CLAUFARI_BUNDLE = 'file:///nowhere/Claufari.mcpb';
  const gone = l.run('quick');
  assert.notStrictEqual(gone.code, 0);
  assert.match(gone.out, /could not be downloaded/);
  const thin = path.join(l.home, 'thin');
  fs.mkdirSync(path.join(thin, 'server'), { recursive: true });
  fs.writeFileSync(path.join(thin, 'server', 'index.js'), '');
  execFileSync('/usr/bin/zip', ['-q', '-r', path.join(l.home, 'thin.zip'), 'server'], { cwd: thin });
  l.env.CLAUFARI_BUNDLE = 'file://' + path.join(l.home, 'thin.zip');
  const without = l.run('quick');
  assert.notStrictEqual(without.code, 0);
  assert.match(without.out, /does not have the quick start/);
  assert.ok(!fs.existsSync(path.join(l.home, '.claufari-quick')));
  assert.deepStrictEqual(l.claude(), []);
});
