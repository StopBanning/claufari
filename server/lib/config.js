'use strict';
// Where the bridge keeps its files, and the port + shared secret the Safari extension
// uses to find and authenticate it.
//
// CIS_HOME overrides the folder (tests use a throwaway one).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 47821;
const VERSION = '0.8.11';

function homeDir() {
  return process.env.CIS_HOME || path.join(os.homedir(), 'Library', 'Application Support', 'Claufari');
}

function paths() {
  const home = homeDir();
  return {
    home,
    config: path.join(home, 'config.json'),
    socket: path.join(home, 'hub.sock'),
    ax: path.join(home, 'ax.sock'), // the helper that makes real clicks listens here
    log: path.join(home, 'hub.log'),
    pid: path.join(home, 'hub.pid'),
  };
}

function ensureHome() {
  const { home } = paths();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(home, 0o700); } catch (e) { /* not ours to change */ }
  return home;
}

function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(paths().config, 'utf8'));
    if (typeof cfg.token === 'string' && cfg.token.length >= 32 && Number.isInteger(cfg.port)) return cfg;
  } catch (e) { /* missing or unreadable */ }
  return null;
}

// Creates the config on first use. The token never leaves this Mac: it is written here
// (owner-only) and baked into the extension build by scripts/setup.js.
function loadOrCreateConfig() {
  const existing = readConfig();
  if (existing) return existing;
  ensureHome();
  const cfg = { port: DEFAULT_PORT, token: crypto.randomBytes(32).toString('hex'), created: new Date().toISOString() };
  fs.writeFileSync(paths().config, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return cfg;
}

function hmac(token, message) {
  return crypto.createHmac('sha256', token).update(message).digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { DEFAULT_PORT, VERSION, paths, ensureHome, readConfig, loadOrCreateConfig, hmac, safeEqual };
