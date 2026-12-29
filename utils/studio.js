const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { pathToFileURL } = require('url');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const { Logger } = require('./logger');

const HOST = '127.0.0.1';
const PREFERRED_PORT = 4400;
const START_TIMEOUT_MS = 60 * 1000;
const MAX_RESTART_DELAY_MS = 60 * 1000;
const POLL_INTERVAL_MS = 3000;
const NARRATION_TIMEOUT_MS = 20 * 60 * 1000;
const FINISHED = ['done', 'error', 'waiting_agent'];

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function isPortFree(port) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, HOST, () => probe.close(() => resolve(true)));
  });
}

function anyFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Runs LumReels (the studio/ folder) as a child process and talks to its local API.
 * LumReels itself is left unmodified, so newer versions can be pulled into studio/.
 */
class Studio extends EventEmitter {
  constructor({ directory = path.join(__dirname, '..', 'studio') } = {}) {
    super();
    this.directory = directory;
    this.logger = new Logger('Studio');
    this.port = null;
    this.child = null;
    this.ready = false;
    this.error = null;
    this.stopping = false;
    this.restartDelay = 1000;
  }

  isInstalled() {
    return fs.existsSync(path.join(this.directory, 'server', 'server.mjs'))
      && fs.existsSync(path.join(this.directory, 'node_modules'));
  }

  get url() {
    return `http://${HOST}:${this.port}`;
  }

  // Resolves to true once LumReels answers. Never throws: the rest of the app works without it.
  async start() {
    if (!this.isInstalled()) {
      this.error = 'LumReels is not installed. Run: npm run studio:install';
      this.logger.warn(this.error);
      return false;
    }

    this.stopping = false;
    try {
      const wanted = Number(process.env.STUDIO_PORT) || PREFERRED_PORT;
      this.port = await isPortFree(wanted) ? wanted : await anyFreePort();
      this.launch();
      await this.waitUntilReady();
      this.ready = true;
      this.error = null;
      this.restartDelay = 1000;
      this.logger.info(`LumReels is running on ${this.url}`);
      return true;
    } catch (error) {
      this.error = error.message;
      this.logger.error('LumReels did not start:', error);
      return false;
    }
  }

  launch() {
    const watch = pathToFileURL(path.join(__dirname, 'studio-parent-watch.mjs')).href;
    const child = spawn(process.execPath, ['--import', watch, path.join('server', 'server.mjs')], {
      cwd: this.directory,
      // LumReels updates itself with git, which would act on this repository instead
      env: { ...process.env, PORT: String(this.port), LUMREELS_SKIP_UPDATE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });
    this.child = child;

    let lastOutput = '';
    const log = chunk => {
      const text = chunk.toString().trimEnd();
      lastOutput = text.slice(-500);
      if (text) this.logger.info(text);
    };
    child.stdout.on('data', log);
    child.stderr.on('data', log);
    child.on('error', error => { this.error = error.message; });
    child.on('exit', code => {
      if (this.child !== child) return;
      const wasReady = this.ready;
      this.child = null;
      this.ready = false;
      if (this.stopping) return;
      this.error = `LumReels stopped (code ${code}). ${lastOutput}`;
      this.emit('stopped');
      if (wasReady) this.scheduleRestart();
    });
  }

  scheduleRestart() {
    this.logger.warn(`LumReels stopped, restarting in ${this.restartDelay / 1000}s`);
    const timer = setTimeout(async () => {
      if (this.stopping) return;
      if (!await this.start() && !this.stopping) this.scheduleRestart();
    }, this.restartDelay);
    timer.unref();
    this.restartDelay = Math.min(this.restartDelay * 2, MAX_RESTART_DELAY_MS);
  }

  async waitUntilReady() {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.child) throw new Error(this.error || 'LumReels stopped while starting');
      try {
        const response = await fetch(`${this.url}/api/version`, { signal: AbortSignal.timeout(2000) });
        if (response.ok) return;
      } catch (error) {
        // Not listening yet
      }
      await delay(250);
    }
    this.stop();
    throw new Error('LumReels did not answer in time');
  }

  stop() {
    this.stopping = true;
    this.ready = false;
    if (this.child) this.child.kill();
  }

  async request(method, route, body) {
    if (!this.ready) throw new Error(this.error || 'LumReels is still starting');
    const response = await fetch(this.url + route, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `LumReels answered ${response.status}`);
    return data;
  }

  listVideos() {
    return this.request('GET', '/api/publish/videos').then(data => data.videos || data);
  }

  listTemplates() {
    return this.request('GET', '/api/templates');
  }

  // Which AI writes the scenes: 'api', 'claude', or null when none is set up
  async sceneEngine() {
    const { autoResolves } = await this.request('GET', '/api/config');
    return autoResolves === 'manual' ? null : autoResolves;
  }

  /**
   * Make a video and wait for it. Returns the finished LumReels job.
   * onProgress is called with the job each time its status changes.
   */
  async makeVideo(input, onProgress = () => {}) {
    let job = await this.request('POST', '/api/jobs', { mode: 'auto', source: 'channel', ...input });
    let status = null;
    let failures = 0;

    for (;;) {
      if (job.status !== status) {
        status = job.status;
        onProgress(job);
      }
      if (FINISHED.includes(status)) break;
      await delay(POLL_INTERVAL_MS);
      try {
        job = await this.request('GET', `/api/jobs/${job.id}`);
        failures = 0;
      } catch (error) {
        // LumReels may be restarting. It marks interrupted jobs as failed when it comes back.
        if (++failures > 40) throw error;
      }
    }

    if (status === 'error') throw new Error(job.error || 'LumReels could not make the video');
    if (status === 'waiting_agent') throw new Error('LumReels has no AI set up to write the scene');
    return job;
  }

  // Copy a finished video out of LumReels, so later edits there do not change what gets published
  async download(route, outputPath) {
    if (!this.ready) throw new Error(this.error || 'LumReels is still starting');
    const response = await fetch(this.url + route);
    if (!response.ok) throw new Error(`LumReels answered ${response.status} for the video file`);
    const partial = `${outputPath}.part`;
    try {
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partial));
      await fs.promises.rename(partial, outputPath);
    } catch (error) {
      await fs.promises.rm(partial, { force: true });
      throw error;
    }
    return outputPath;
  }

  // Whether this computer can read a script aloud in the language
  async hasVoice(language) {
    const options = await this.request('GET', '/api/audio/options');
    return Boolean(options.edgeTts || (language === 'en' ? options.kokoro : options.vieneu));
  }

  // The lines that are really heard in a job's video, as [{ t, text }] with t in seconds
  async narrationOf(job) {
    try {
      const folder = job.paths.dir;
      // Written once speech exists. Without it LumReels kept the video silent.
      await fs.promises.access(path.join(folder, 'audio', 'voice-meta.json'));
      const spec = JSON.parse(await fs.promises.readFile(path.join(folder, 'scene', 'audio.json'), 'utf8'));
      return (spec.voice?.lines || []).slice().sort((a, b) => a.t - b.t);
    } catch (error) {
      return [];
    }
  }

  /**
   * Have LumReels read these lines over a finished video. LumReels writes narration itself
   * only when Claude Code builds the scene; with an API key it leaves the video unspoken.
   */
  async addNarration(job, lines) {
    const file = path.join(job.paths.dir, 'scene', 'audio.json');
    let spec = { music: { style: 'chill' }, sfx: [] };
    try {
      spec = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (error) {
      // No sound was written for this scene
    }
    await fs.promises.writeFile(file, JSON.stringify({ ...spec, voice: { ...spec.voice, lines } }, null, 2));

    await this.request('POST', `/api/jobs/${job.id}/audio`, {});
    const deadline = Date.now() + NARRATION_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await delay(POLL_INTERVAL_MS);
      const { audioStatus, audioError } = await this.request('GET', `/api/jobs/${job.id}`);
      if (audioStatus === 'done') return;
      if (audioStatus === 'error') throw new Error(audioError || 'LumReels could not read the script aloud');
    }
    throw new Error('LumReels took too long to read the script aloud');
  }
}

module.exports = { Studio };
