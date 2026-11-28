'use strict';
// node test/call.js <tool> '<json args>' [<tool> '<json args>' ...]  — one-off calls through the installed bridge.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const SERVER = process.env.MCP_SERVER || path.join(__dirname, '..', 'server', 'mcp-server.js');
(async () => {
  const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, CIS_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map(); let nextId = 1; let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(line); } catch (e) { continue; } const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } } });
  const rpc = (method, params) => new Promise((res) => { const id = nextId++; pending.set(id, res); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'call', version: '1' } });
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    const started = Date.now();
    const r = await rpc('tools/call', { name: args[i], arguments: JSON.parse(args[i + 1] || '{}') });
    const res = r.result || { content: [{ type: 'text', text: JSON.stringify(r.error) }] };
    console.log(`--- ${args[i]} (${Date.now() - started} ms)${res.isError ? ' ERROR' : ''}`);
    let n = 0;
    for (const c of res.content || []) {
      if (c.type === 'text') console.log(c.text);
      else if (c.type === 'image') { const f = path.join(process.env.OUT_DIR || '/tmp', `call-${Date.now()}-${n++}.${c.mimeType === 'image/png' ? 'png' : 'jpg'}`); fs.writeFileSync(f, Buffer.from(c.data, 'base64')); console.log(`[image ${c.mimeType} saved ${f}]`); }
    }
  }
  proc.kill(); process.exit(0);
})();
