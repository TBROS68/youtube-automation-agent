// Fake AliasMode local API (AdsPower shape) that really launches headless Chrome with a CDP port.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

async function startMockAliasmode({ profiles = ['prof_test'], apiKey = null } = {}) {
  const running = new Map();
  const calls = [];

  const launch = async id => {
    if (running.has(id)) return running.get(id);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-aliasmode-'));
    const child = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0',
      '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore', detached: process.platform !== 'win32' });
    const portFile = path.join(dir, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await new Promise(r => setTimeout(r, 100));
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    let version;
    for (let i = 0; i < 50 && !version; i++) {
      version = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.json()).catch(() => null);
      if (!version) await new Promise(r => setTimeout(r, 100));
    }
    const entry = { child, dir, port, ws: version.webSocketDebuggerUrl };
    running.set(id, entry);
    return entry;
  };

  const stop = async id => {
    const entry = running.get(id);
    if (!entry) return false;
    running.delete(id);
    // Kill the whole process group (chrome forks children that keep writing the profile),
    // then wait until the main process has really exited before removing the dir.
    const exited = entry.child.exitCode === null && entry.child.signalCode === null
      ? new Promise(r => entry.child.once('exit', r)) : null;
    {
      try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(entry.child.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-entry.child.pid, 'SIGKILL');
      } catch { entry.child.kill('SIGKILL'); }
      if (exited) await exited;
    }
    await fs.promises.rm(entry.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    return true;
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const id = u.searchParams.get('user_id');
    calls.push(u.pathname + '?' + u.searchParams.toString());
    const send = (code, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code, ...body })); };
    if (apiKey && req.headers.authorization !== 'Bearer ' + apiKey) return send(-1, { msg: 'missing or wrong API key', data: {} }, 401);
    if (u.pathname === '/api/v1/browser/start') {
      if (!profiles.includes(id)) return send(-1, { msg: 'no such profile: ' + id, data: {} });
      const e = await launch(id);
      return send(0, { msg: 'success', data: { ws: { puppeteer: e.ws, selenium: '' }, debug_port: String(e.port), webdriver: '' } });
    }
    if (u.pathname === '/api/v1/browser/stop') {
      return (await stop(id)) ? send(0, { msg: 'success', data: {} }) : send(-1, { msg: 'browser teardown unconfirmed: ' + id, data: {} });
    }
    if (u.pathname === '/api/v1/browser/active') {
      return send(0, { msg: 'success', data: { status: running.has(id) ? 'Active' : 'Inactive' } });
    }
    return send(-1, { msg: 'unknown route: ' + u.pathname, data: {} });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    running,
    pid: id => running.get(id)?.child.pid,
    close: async () => {
      for (const id of [...running.keys()]) await stop(id);
      await new Promise(r => server.close(r));
    }
  };
}

module.exports = { startMockAliasmode };
