// Zernio adapter against LumReels' local mock Zernio server. Nothing leaves this machine.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const express = require('express');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');
const { publish } = require('../src/factory/publish');
const { transition } = require('../src/factory/state');

let dir, db, repo, mock, server, base, envFile;
const savedEnv = {};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-zernio-'));
  envFile = path.join(dir, '.env');
  for (const k of ['FACTORY_ENV_FILE', 'ZERNIO_API_KEY', 'ZERNIO_BASE_URL', 'LUMREELS_HOME', 'ALIASMODE_API_URL']) savedEnv[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = envFile;
  process.env.LUMREELS_HOME = path.join(dir, 'lumreels-home');
  const { startMockZernio } = await import(pathToFileURL(path.join(__dirname, '..', 'studio', 'publish', 'mock-zernio.mjs')).href);
  mock = await startMockZernio();
  process.env.ZERNIO_BASE_URL = mock.url;
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}/factory`;
});

after(async () => {
  server.close();
  await db.close();
  await mock.close?.();
  for (const [k, v] of Object.entries(savedEnv)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('settings API saves keys to .env and only returns them masked', async () => {
  let res = await fetch(base + '/api/settings');
  let s = await res.json();
  assert.equal(s.aliasmodeApiUrl, 'http://127.0.0.1:50400');
  assert.equal(s.zernioKeySet, false);

  res = await fetch(base + '/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ zernioApiKey: 'sk_mock_0123456789abcdefghij', aliasmodeApiUrl: 'http://127.0.0.1:50400/' })
  });
  s = await res.json();
  assert.equal(res.status, 200);
  assert.equal(s.zernioKeyMasked, '••••ghij');
  assert.ok(!JSON.stringify(s).includes('sk_mock_0123456789abcdefghij'));
  const text = fs.readFileSync(envFile, 'utf8');
  assert.match(text, /^ZERNIO_API_KEY=sk_mock_0123456789abcdefghij$/m);
  assert.match(text, /^ALIASMODE_API_URL=http:\/\/127\.0\.0\.1:50400$/m);
  s = await (await fetch(base + '/api/settings')).json();
  assert.ok(!JSON.stringify(s).includes('0123456789'));

  res = await fetch(base + '/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ zernioApiKey: 'nope' })
  });
  assert.equal(res.status, 400);
  for (const page of ['/settings', '/accounts']) assert.equal((await fetch(base + page)).status, 200);
});

test('zernio adapter publishes through lumreels and records postUrl in PostAttempt', async () => {
  const mp4 = path.join(dir, 'clip.mp4');
  fs.copyFileSync(findMp4(), mp4);
  const client = await repo.createClient({ name: 'Z' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'youtube', handle: '@z', route: 'zernio', zernioAccountId: 'acc_yt_1' , postWindows: ['07:00-09:00']});
  let video = await repo.createVideo({ accountId: account.id, topic: 'factory zernio test', caption: 'factory zernio test', mp4Path: mp4 });
  for (const to of ['rendered', 'approved', 'scheduled']) {
    transition(video, to);
    await repo.updateVideo(video.id, { status: video.status });
  }

  const result = await publish(repo, video, account);
  assert.equal(result.ok, true, result.error);
  assert.match(result.postUrl, /^https:\/\//);
  const saved = await repo.getVideo(video.id);
  assert.equal(saved.status, 'posted');
  assert.equal(saved.postUrl, result.postUrl);
  const attempts = await repo.listPostAttempts(video.id);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].route, 'zernio');
  assert.equal(attempts[0].ok, true);
  assert.equal(attempts[0].postUrl, result.postUrl);
  assert.ok(attempts[0].finishedAt);
  const posts = mock.state?.requests?.filter(r => r.method === 'POST' && r.path === '/v2/posts') || [];
  if (mock.state) assert.equal(posts.length, 1);
});

test('zernio failure is recorded and video becomes failed', async () => {
  const mp4 = path.join(dir, 'clip.mp4');
  const client = await repo.createClient({ name: 'Z2' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'youtube', handle: '@z2', route: 'zernio', zernioAccountId: 'acc_does_not_exist' , postWindows: ['07:00-09:00']});
  const video = await repo.createVideo({ accountId: account.id, topic: 'bad account', mp4Path: mp4 });
  for (const to of ['rendered', 'approved', 'scheduled']) {
    transition(video, to);
    await repo.updateVideo(video.id, { status: video.status });
  }
  const result = await publish(repo, video, account);
  assert.equal(result.ok, false);
  assert.match(result.error, /zernio/);
  assert.equal((await repo.getVideo(video.id)).status, 'failed');
  const [a] = await repo.listPostAttempts(video.id);
  assert.equal(a.ok, false);
  assert.ok(a.error);
});

function findMp4() {
  const jobs = path.join(__dirname, '..', 'studio', 'jobs');
  for (const d of fs.readdirSync(jobs)) {
    const f = path.join(jobs, d, 'out.mp4');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('no rendered mp4 in studio/jobs');
}
