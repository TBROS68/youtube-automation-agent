// Opens the installed app the way its shortcut does, then has it read a sentence aloud, render a
// ready-made scene and take that video into the channel. Needs no AI key. Run after an installer.
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');

const WINDOWS = process.platform === 'win32';
const LAUNCHER = WINDOWS
  ? path.join(process.env.LOCALAPPDATA, 'KenhVideo', 'app', 'install', 'start.cmd')
  : path.join(os.homedir(), '.kenh-video', 'start.command');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(what, minutes, check) {
  const deadline = Date.now() + minutes * 60 * 1000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) {
      console.log(`OK: ${what}`);
      return result;
    }
    await wait(2000);
  }
  throw new Error(`Timed out: ${what}`);
}

async function main() {
  let output = '';
  const app = WINDOWS
    ? spawn('cmd', ['/c', LAUNCHER, '--no-browser'], { env: { ...process.env } })
    : spawn(LAUNCHER, ['--no-browser']);
  for (const stream of [app.stdout, app.stderr]) {
    stream.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
  }
  let closed = false;
  app.on('exit', () => { closed = true; });

  try {
    const url = await until('the app opens', 2, () => {
      if (closed) throw new Error('The app closed while starting');
      return output.match(/Đang chạy ở (http:\/\/localhost:\d+)/)?.[1];
    });
    const call = async (route, body) => {
      const response = await fetch(url + route, body && {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
      return response;
    };
    const json = async (route, body) => (await call(route, body)).json();

    await until('the studio and a voice are ready', 2, async () => {
      const { studio } = await json('/channel/state');
      return studio.ready && studio.voice;
    });
    const speech = await (await call(`/api/audio/preview?voice=${encodeURIComponent('Hải Đăng')}`)).arrayBuffer();
    if (speech.byteLength < 10000) throw new Error('The voice sample is empty');
    console.log(`OK: a sentence was read aloud (${speech.byteLength} bytes)`);

    const { id } = await json('/api/jobs', { mode: 'starter', starter: { id: 'poster' } });
    await until('a video is rendered', 10, async () => {
      const job = await json(`/api/jobs/${id}`);
      if (job.status === 'error') throw new Error(job.error);
      return job.status === 'done';
    });

    await json('/channel/import', { ref: `job/${id}`, title: 'Kiểm tra cài đặt' });
    await until('the video is in the channel', 2, async () => {
      const { task } = await json('/channel/task');
      if (task.status === 'error') throw new Error(task.error);
      return (await json('/channel/videos')).some(video => video.hasVideo && video.hasThumbnail);
    });
  } finally {
    if (WINDOWS) spawn('taskkill', ['/pid', String(app.pid), '/t', '/f']);
    else app.kill();
  }
}

main().then(() => process.exit(0), error => {
  console.error(error);
  process.exit(1);
});
