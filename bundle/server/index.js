#!/usr/bin/env node
'use strict';
// Claufari for the Claude desktop app.
//
// Where the Claufari app is installed on this Mac, this starts the app's MCP server, so the
// Claude app, Claude Code and the `claufari` command all run the same version, and updating
// Claufari updates all three. Without the app it starts the copy in this bundle, which drives
// Safari without an extension (the quick start). On a Node too old for that, it answers with one
// tool that says what is missing.

const fs = require('fs');
const os = require('os');
const path = require('path');

const INSTALL = 'curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash';

function installedServer() {
  const apps = [process.env.CIS_APP, path.join(os.homedir(), 'Applications', 'Claufari.app'), '/Applications/Claufari.app'].filter(Boolean);
  return apps.map((app) => path.join(app, 'Contents', 'Resources', 'server', 'mcp-server.js')).find((file) => fs.existsSync(file)) || '';
}

const server = installedServer();
const own = path.join(__dirname, '..', 'claufari', 'server', 'mcp-server.js');
if (server) {
  require(server);
} else if (typeof WebSocket === 'function') {
  process.env.CIS_QUICK = '1';
  require(own);
} else {
  const help = () => (installedServer()
    ? 'Claufari is installed now. Switch this extension off and on again in Claude (Settings > Extensions), or restart Claude, and the Safari tools appear.'
    : [
      `Claufari needs Node 22 or newer to work by itself, and Claude runs it with Node ${process.versions.node}, so there are no Safari tools.`,
      'Updating Claude usually brings a newer one. Or install the full version of Claufari: paste this line into Terminal and answer its few questions:',
      '',
      '  ' + INSTALL,
      '',
      'Then switch this extension off and on again in Claude (Settings > Extensions), or restart Claude.',
      'More: https://github.com/StopBanning/claufari',
    ].join('\n'));
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  const handle = (msg) => {
    if (!msg || msg.id === undefined || msg.id === null) return; // notifications need no answer
    const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return reply({
          protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'claufari', version: '0' },
          instructions: 'Claufari cannot start yet. Call safari_status and tell the person what it says.',
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: [{ name: 'safari_status', description: 'Says what is missing before Claude can use Safari, and how to install it.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] });
      case 'tools/call':
        return reply({ content: [{ type: 'text', text: help() }], isError: !installedServer() });
      default:
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
    }
  };
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
    let nl;
    while ((nl = input.indexOf('\n')) >= 0) {
      const line = input.slice(0, nl).trim();
      input = input.slice(nl + 1);
      if (!line) continue;
      try { handle(JSON.parse(line)); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
