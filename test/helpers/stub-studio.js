// Replace studio rendering with fake jobs; use before requiring src/factory/variants.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { fixtureMp4 } = require('./fixture-mp4');

const JOBS = path.join(__dirname, '..', '..', 'studio', 'jobs');

function stubStudio() {
  const original = cp.execFile;
  const state = { calls: [], jobs: [], failAt: 0, failConcat: false };
  const option = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  cp.execFile = (bin, args, opts, cb) => {
    if (!Array.isArray(args) || !String(args[0]).endsWith(path.join('studio', 'cli.mjs'))) return original(bin, args, opts, cb);
    if (args[1] === 'make') {
      const deferred = args.includes('--no-render');
      state.calls.push({ cmd: 'make', deferred, style: option(args, '--starter'), title: option(args, '--title'), lines: option(args, '--lines').split('|') });
      if (state.failAt && state.calls.filter(c => c.cmd === 'make').length === state.failAt) {
        return setImmediate(() => cb(new Error('stub render failed'), '', 'stub render failed'));
      }
      const id = `test-r2-${process.pid}-${Date.now()}-${state.jobs.length}`;
      const dir = path.join(JOBS, id);
      fs.mkdirSync(path.join(dir, 'scene'), { recursive: true });
      state.jobs.push(dir);
      const data = { times: { title: 0, cta: 8, gap: 1, lines: [2], duration: 10 } };
      fs.writeFileSync(path.join(dir, 'scene', 'index.html'), `<script id="lr-data" type="application/json">${JSON.stringify(data)}</script>`);
      fs.writeFileSync(path.join(dir, 'scene', 'audio.json'), JSON.stringify({ sfx: [] }));
      if (!deferred) fs.copyFileSync(fixtureMp4(), path.join(dir, 'out.mp4'));
      return setImmediate(() => cb(null, JSON.stringify({ id, status: deferred ? 'queued' : 'done', durationS: 10 }), ''));
    }
    if (args[1] === 'render') {
      const dir = path.join(JOBS, args[2]);
      const html = fs.readFileSync(path.join(dir, 'scene', 'index.html'), 'utf8');
      const data = JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
      state.calls.push({ cmd: 'render', id: args[2], duration: data.times.duration });
      fs.copyFileSync(fixtureMp4(), path.join(dir, 'out.mp4'));
      return setImmediate(() => cb(null, JSON.stringify({ id: args[2], status: 'done' }), ''));
    }
    state.calls.push({ cmd: args[1], id: args[2] });
    return setImmediate(() => cb(null, JSON.stringify({ id: args[2], status: 'done' }), ''));
  };
  const originalSync = cp.execFileSync;
  cp.execFileSync = (bin, args, opts) => {
    if (state.failConcat && bin === 'ffmpeg' && args.includes('concat')) throw new Error('stub concat failed');
    return originalSync(bin, args, opts);
  };
  state.restore = () => {
    cp.execFile = original;
    cp.execFileSync = originalSync;
    for (const d of state.jobs) fs.rmSync(d, { recursive: true, force: true });
  };
  return state;
}

module.exports = { stubStudio };
