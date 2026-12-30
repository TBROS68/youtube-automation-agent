const fs = require('fs');
const path = require('path');

// Secrets live in .env (gitignored). Values are never returned in full.
const ENV_FILE = () => process.env.FACTORY_ENV_FILE || path.join(__dirname, '..', '..', '.env');
const DEFAULT_ALIASMODE_URL = 'http://127.0.0.1:50400';
const KEYS = ['ZERNIO_API_KEY', 'ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'X_BEARER_TOKEN'];

function readEnvFile() {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(ENV_FILE(), 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

// Load saved settings into process.env (shell variables win, like dotenv).
function loadSettings() {
  const saved = readEnvFile();
  for (const k of KEYS) if (saved[k] && !process.env[k]) process.env[k] = saved[k];
}

function writeSettings(values) {
  let text = '';
  try { text = fs.readFileSync(ENV_FILE(), 'utf8'); } catch { /* new file */ }
  const lines = text ? text.split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex(l => new RegExp('^\\s*' + k + '\\s*=').test(l));
    if (i >= 0) lines[i] = k + '=' + v;
    else {
      if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, k + '=' + v);
      else lines.push(k + '=' + v);
    }
    if (v === '') delete process.env[k];
    else process.env[k] = v;
  }
  fs.writeFileSync(ENV_FILE(), lines.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });
  fs.chmodSync(ENV_FILE(), 0o600); // mode above only applies when the file is created
}

function mask(key) {
  if (!key) return null;
  return '••••' + key.slice(-4);
}

function getSettings() {
  loadSettings();
  return {
    zernioKeySet: Boolean(process.env.ZERNIO_API_KEY),
    zernioKeyMasked: mask(process.env.ZERNIO_API_KEY),
    aliasmodeApiUrl: process.env.ALIASMODE_API_URL || DEFAULT_ALIASMODE_URL,
    aliasmodeKeySet: Boolean(process.env.ALIASMODE_API_KEY),
    aliasmodeKeyMasked: mask(process.env.ALIASMODE_API_KEY)
  };
}

const bad = message => Object.assign(new Error(message), { status: 400 });

function saveSettings(input) {
  const values = {};
  if (input.zernioApiKey !== undefined) {
    const k = String(input.zernioApiKey).trim();
    if (k && !/^(sk|zrk)_[A-Za-z0-9_-]{20,200}$/.test(k)) throw bad('ZERNIO_API_KEY must look like sk_... or zrk_...');
    values.ZERNIO_API_KEY = k;
  }
  if (input.aliasmodeApiUrl !== undefined) {
    const u = String(input.aliasmodeApiUrl).trim() || DEFAULT_ALIASMODE_URL;
    let parsed;
    try { parsed = new URL(u); } catch { throw bad('Invalid aliasmode URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw bad('Invalid aliasmode URL');
    values.ALIASMODE_API_URL = u.replace(/\/+$/, '');
  }
  if (input.aliasmodeApiKey !== undefined) {
    const k = String(input.aliasmodeApiKey).trim();
    if (/\s/.test(k)) throw bad('Invalid aliasmode API key');
    values.ALIASMODE_API_KEY = k;
  }
  writeSettings(values);
  return getSettings();
}

module.exports = { loadSettings, getSettings, saveSettings, DEFAULT_ALIASMODE_URL };
