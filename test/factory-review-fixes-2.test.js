// Regression tests for the review findings on steps 6-11.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { registerAdapter } = require('../src/factory/publish');
const { tick } = require('../src/factory/worker');
const { transition, TRANSITIONS } = require('../src/factory/state');
const { publishAliasmode } = require('../src/factory/publish/aliasmode');
const settings = require('../src/factory/settings');
const { startMockAliasmode } = require('./helpers/mock-aliasmode');
const { startFixtureSites } = require('./helpers/fixture-sites');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let dir, db, repo, client, mock, site;
const saved = {};
let aliasBehavior = async () => ({ ok: true, postUrl: 'https://example.test/a' });
const calls = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-review2-'));
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(dir, 'no.env');
  delete process.env.ALIASMODE_API_KEY;
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  client = await repo.createClient({ name: 'R' });
  registerAdapter('aliasmode', async video => { calls.push(video.id); return aliasBehavior(video); });
  registerAdapter('zernio', async video => { calls.push('z:' + video.id); return { ok: true, postUrl: 'https://example.test/z' }; });
  mock = await startMockAliasmode();
  site = await startFixtureSites();
});

after(async () => {
  await db.close();
  await mock.close();
  await site.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { calls.length = 0; aliasBehavior = async () => ({ ok: true, postUrl: 'https://example.test/a' }); });

const NOW = new Date('2026-12-30T12:00:00Z');

async function account(fields = {}) {
  return repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@r' + Math.random().toString(36).slice(2, 7),
    postWindows: ['07:00-09:00'], postsPerDay: 1, aliasProfileId: 'prof_test', ...fields });
}

async function videoIn(accountId, states, fields = {}) {
  const v = await repo.createVideo({ accountId, topic: 'r', mp4Path: fixtureMp4(), ...fields });
  for (const to of states) {
    transition(v, to);
    await repo.updateVideo(v.id, { status: v.status });
  }
  return repo.getVideo(v.id);
}

async function dueVideo(accountId) {
  const v = await videoIn(accountId, ['rendered', 'approved', 'scheduled']);
  return repo.updateVideo(v.id, { scheduledAt: '2026-12-30T11:00:00Z' });
}

test('1: two worker processes on one db post each video exactly once', async () => {
  const dbFile = path.join(dir, 'two-procs.db');
  const logFile = path.join(dir, 'calls.log');
  const r2 = createRepo(await openFactoryDb(dbFile));
  const c = await r2.createClient({ name: 'P' });
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const a = await r2.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@p' + i, postWindows: ['07:00-09:00'], aliasProfileId: 'p' });
    const v = await r2.createVideo({ accountId: a.id });
    for (const to of ['rendered', 'approved', 'scheduled']) { transition(v, to); await r2.updateVideo(v.id, { status: v.status }); }
    await r2.updateVideo(v.id, { scheduledAt: '2026-12-30T11:00:00Z' });
    ids.push(v.id);
  }
  await r2.db.close();

  const child = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'helpers', 'tick-child.js'), dbFile, logFile], { stdio: 'inherit' });
    p.on('exit', code => code === 0 ? resolve() : reject(new Error('child exit ' + code)));
  });
  await Promise.all([child(), child()]);

  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n') : [];
  const r3 = createRepo(await openFactoryDb(dbFile));
  for (const id of ids) {
    assert.equal(log.filter(l => l.endsWith(' ' + id)).length, 1, 'adapter calls for ' + id + ': ' + log.join(', '));
    const attempts = await r3.listPostAttempts(id);
    assert.equal(attempts.filter(a => a.ok).length, 1, 'ok attempts for ' + id);
    assert.equal((await r3.getVideo(id)).status, 'posted');
  }
  await r3.db.close();
});

test('1b: claim is atomic and the db lock is exclusive across owners until it expires', async () => {
  const a = await account();
  const v = await dueVideo(a.id);
  const results = await Promise.all([repo.claimVideo(v.id), repo.claimVideo(v.id), repo.claimVideo(v.id)]);
  assert.equal(results.filter(Boolean).length, 1);

  assert.equal(await repo.acquireLock('t', 'owner-a', 1000, 0), true);
  assert.equal(await repo.acquireLock('t', 'owner-b', 1000, 500), false);
  assert.equal(await repo.acquireLock('t', 'owner-b', 1000, 1000), true, 'expired lock can be taken');
  await repo.releaseLock('t', 'owner-a');
  assert.equal(await repo.acquireLock('t', 'owner-c', 1000, 1100), false, 'release by a non-owner does nothing');
  await repo.releaseLock('t', 'owner-b');
});

test('2: a video stuck in posting past the lease goes to needs_review, not retried', async () => {
  const a = await account();
  const stuck = await videoIn(a.id, ['rendered', 'approved', 'scheduled', 'posting']);
  await repo.updateVideo(stuck.id, { postingStartedAt: '2026-12-30T11:00:00Z' });
  const fresh = await videoIn(a.id, ['rendered', 'approved', 'scheduled', 'posting']);
  await repo.updateVideo(fresh.id, { postingStartedAt: '2026-12-30T11:50:00Z' });
  await tick(repo, { now: NOW, generate: null });
  const s = await repo.getVideo(stuck.id);
  assert.equal(s.status, 'needs_review');
  assert.match(s.error, /stuck in posting/);
  assert.equal((await repo.getVideo(fresh.id)).status, 'posting');
  assert.ok(!calls.includes(stuck.id));
  assert.deepEqual(TRANSITIONS.needs_review, ['posted', 'scheduled']);
});

test('3: failure after the publish click -> needs_review, no retry', async () => {
  const a = await account();
  const v = await dueVideo(a.id);
  aliasBehavior = async () => ({ ok: false, error: 'tiktok: timeout waiting for content page', unknown: true });
  await tick(repo, { now: NOW, generate: null });
  await tick(repo, { now: NOW, generate: null });
  const saved = await repo.getVideo(v.id);
  assert.equal(saved.status, 'needs_review');
  assert.match(saved.error, /may be live/);
  assert.equal(calls.filter(c => c === v.id).length, 1);
});

test('3b: real upload scripts mark errors after the publish click as unknown', async () => {
  process.env.ALIASMODE_API_URL = mock.url;
  const http = require('node:http');
  // Pages where the publish button works but the confirmation never comes.
  const pages = {
    '/tiktokstudio/upload': '<input type="file"><div contenteditable="true"></div><div>Uploaded</div><button data-e2e="post_video_button">Post</button>',
    '/upload': '<input type="file" onchange="d.hidden=false"><div id="d" hidden><div id="title-textarea"><div id="textbox" contenteditable="true"></div></div><tp-yt-paper-radio-button name="VIDEO_MADE_FOR_KIDS_NOT_MFK">no</tp-yt-paper-radio-button><button id="next-button">Next</button><tp-yt-paper-radio-button name="PUBLIC">Public</tp-yt-paper-radio-button><button id="done-button">Save</button></div>',
    '/compose/post': '<div data-testid="tweetTextarea_0" contenteditable="true"></div><input data-testid="fileInput" type="file"><div data-testid="attachments"></div><button data-testid="tweetButton">Post</button>'
  };
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html>' + (pages[req.url] || '')); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const [platform, p] of [['tiktok', '/tiktokstudio/upload'], ['youtube', '/upload'], ['x', '/compose/post']]) {
      const a = await account({ platform });
      const v = await dueVideo(a.id);
      const result = await publishAliasmode(v, a, { [platform]: { uploadUrl: base + p, confirmTimeout: 3000 } });
      assert.equal(result.ok, false, platform);
      assert.equal(result.unknown, true, platform + ': ' + result.error);
    }
    // before the click (file missing) stays retryable
    const a = await account();
    const v = await dueVideo(a.id);
    const result = await publishAliasmode({ ...v, mp4Path: '/nonexistent.mp4' }, a, { tiktok: { uploadUrl: site.url + '/tiktokstudio/upload' } });
    assert.equal(result.ok, false);
    assert.notEqual(result.unknown, true);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('4: aliasmode unreachable is retryable; missing profile id is a config error; neither marks needs_login', async () => {
  const a = await account();
  const v = await dueVideo(a.id);
  process.env.ALIASMODE_API_URL = 'http://127.0.0.1:9';
  await tick(repo, { now: NOW, generate: null, publishOptions: undefined });
  // tick uses the real adapter? registerAdapter replaced aliasmode with a fake. Call the real one directly.
  const real = await publishAliasmode(v, a);
  assert.equal(real.ok, false);
  assert.match(real.error, /not reachable/);
  assert.equal(real.needsLogin, false);
  assert.notEqual(real.configError, true);

  const noProfile = await publishAliasmode(v, { ...a, aliasProfileId: null });
  assert.equal(noProfile.needsLogin, false);
  assert.equal(noProfile.configError, true);
  assert.match(noProfile.error, /no aliasProfileId/);

  // worker: config error -> failed, account stays active, no retry loop
  const b = await account();
  const w = await dueVideo(b.id);
  aliasBehavior = async () => ({ ok: false, error: 'account has no aliasProfileId: set it on the accounts page', configError: true });
  await tick(repo, { now: NOW, generate: null });
  await tick(repo, { now: NOW, generate: null });
  assert.equal((await repo.getAccount(b.id)).status, 'active');
  assert.equal((await repo.getVideo(w.id)).status, 'failed');
  assert.equal(calls.filter(c => c === w.id).length, 1);

  // worker: transient error -> retried
  const c = await account();
  const x = await dueVideo(c.id);
  aliasBehavior = async () => ({ ok: false, error: 'aliasmode local api not reachable' });
  await tick(repo, { now: NOW, generate: null });
  assert.equal((await repo.getAccount(c.id)).status, 'active');
  assert.equal((await repo.getVideo(x.id)).status, 'scheduled');
});

test('6: saving settings makes an existing .env readable only by the owner', { skip: process.platform === 'win32' }, () => {
  const file = path.join(dir, 'existing.env');
  fs.writeFileSync(file, 'OTHER=1\n');
  fs.chmodSync(file, 0o644);
  process.env.FACTORY_ENV_FILE = file;
  settings.saveSettings({ aliasmodeApiUrl: 'http://127.0.0.1:50400' });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(file, 'utf8'), /^OTHER=1$/m);
});
