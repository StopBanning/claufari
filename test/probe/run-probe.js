'use strict';
// node run-probe.js <rig binary> <mv2|mv3> <plain|csp> [seconds]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { start } = require('./probe-server.js');

(async () => {
  const [rigBin, mv, page, secs] = process.argv.slice(2);
  const seen = [];
  const nativeKinds = new Set();
  const { server, port } = await start((e) => seen.push(e));
  const extDir = path.join(__dirname, 'ext-' + mv);
  fs.writeFileSync(path.join(extDir, 'config.js'), `globalThis.PROBE_CONFIG = { port: ${port} };\n`);
  const rig = spawn(rigBin, ['--extension', extDir, '--url', `http://127.0.0.1:${port}/${page}.html`], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  rig.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try {
        const j = JSON.parse(line);
        if (j.event === 'native-message') { nativeKinds.add(j.message.kind); seen.push({ from: 'native', ...j.message }); }
        else seen.push({ from: 'rig', ...j });
      } catch (e) { seen.push({ from: 'rig-raw', line }); }
    }
  });
  rig.stderr.on('data', (d) => seen.push({ from: 'rig-stderr', text: String(d).slice(0, 400) }));
  await new Promise((r) => setTimeout(r, (Number(secs) || 12) * 1000));
  rig.stdin.write(JSON.stringify({ cmd: 'tabs', id: 1 }) + '\n');
  rig.stdin.write(JSON.stringify({ cmd: 'errors', id: 2 }) + '\n');
  await new Promise((r) => setTimeout(r, 500));
  rig.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
  await new Promise((r) => setTimeout(r, 300));
  rig.kill();
  server.close();
  // Prefer the WebSocket copy of a report when both channels delivered it.
  const byKind = new Map();
  for (const e of seen) {
    if (e.from === 'ws' || e.from === 'native') {
      const key = e.kind + ':' + e.t;
      if (!byKind.has(key)) byKind.set(key, e);
    }
  }
  const out = { mv, page, port, rig: seen.filter((e) => e.from.startsWith('rig') || e.from === 'server'), reports: [...byKind.values()], channels: { ws: seen.filter((e) => e.from === 'ws').length, native: seen.filter((e) => e.from === 'native').length } };
  fs.writeFileSync(path.join(process.env.OUT_DIR || '.', `probe-${mv}-${page}.json`), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})();
