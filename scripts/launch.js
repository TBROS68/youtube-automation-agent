// What the desktop shortcut runs: opens the app when it is already running, otherwise starts it
// on the first free port and opens the browser. Use --no-browser to only start it.
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORTS_TO_TRY = 20;
const START_TIMEOUT_MS = 90 * 1000;
const APP_NAME = require('../package.json').name;

// The folder of the copy of this app answering on the port, or null when it is something else
function appOn(port) {
  return new Promise(resolve => {
    const request = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          const { app, directory } = JSON.parse(body);
          resolve(app === APP_NAME ? directory : null);
        } catch (error) {
          resolve(null);
        }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

function isFree(port) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

// { port, running }: where this copy already runs, or else the first free port
async function choosePort(first, directory = ROOT) {
  let free = null;
  for (let port = first; port < first + PORTS_TO_TRY; port++) {
    if (await isFree(port)) free = free ?? port;
    else if (await appOn(port) === directory) return { port, running: true };
  }
  if (!free) throw new Error(`Không còn cổng trống từ ${first} đến ${first + PORTS_TO_TRY - 1}`);
  return { port: free, running: false };
}

function openBrowser(url) {
  const [command, args] = {
    win32: ['rundll32', ['url.dll,FileProtocolHandler', url]],
    darwin: ['open', [url]]
  }[process.platform] || ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Mở trình duyệt và vào: ${url}`));
  child.unref();
}

async function main() {
  process.chdir(ROOT);
  require('../utils/env');
  // Saved by the Windows installer
  if (process.env.EXTRA_PATH) process.env.PATH += path.delimiter + process.env.EXTRA_PATH;
  const { port, running } = await choosePort(Number(process.env.PORT) || 3456);
  const url = `http://localhost:${port}`;
  const show = () => {
    if (!process.argv.includes('--no-browser')) openBrowser(url);
  };

  if (running) {
    console.log(`Ứng dụng đang chạy ở ${url}`);
    return show();
  }

  process.env.PORT = String(port);
  const { YouTubeAutomationAgent } = require('../index.js');
  await new YouTubeAutomationAgent().start();
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (await appOn(port) !== ROOT) {
    if (Date.now() > deadline) throw new Error('Ứng dụng không khởi động được');
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  // Windows start.cmd passes --with-worker: start the worker only for a fresh app, never a second one
  if (process.argv.includes('--with-worker')) {
    const worker = spawn(process.execPath, [path.join(ROOT, 'scripts', 'worker.js')], { cwd: ROOT, stdio: 'inherit' });
    let closing = false;
    process.on('exit', () => { closing = true; worker.kill(); });
    // Say it when the worker dies on its own, so the user knows scheduled posts stopped.
    worker.on('exit', (code, signal) => {
      if (closing) return;
      console.error(`\nLỗi: worker đăng video đã dừng (${signal ? 'tín hiệu ' + signal : 'mã thoát ' + code}). Video sẽ không tự đăng theo lịch. Đóng cửa sổ này rồi mở lại ứng dụng để chạy lại worker.`);
    });
    worker.on('error', err => console.error(`\nLỗi: không chạy được worker đăng video: ${err.message}`));
  }
  console.log(`\nĐang chạy ở ${url}\nGiữ cửa sổ này mở để video lên đúng lịch. Đóng cửa sổ là tắt ứng dụng.\n`);
  show();
}

if (require.main === module) {
  main().catch(error => {
    console.error(`\nLỗi: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { choosePort };
