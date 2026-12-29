// YouTube Shorts upload script through the mock AliasMode API + a local fixture of the YouTube Studio upload dialog.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startMockAliasmode } = require('./helpers/mock-aliasmode');
const { startFixtureSites } = require('./helpers/fixture-sites');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const publisher = require('../src/factory/publish');
const { transition } = require('../src/factory/state');

let mock, site, dir, db, repo;
const saved = {};

before(async () => {
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(os.tmpdir(), 'factory-no-env-' + process.pid);
  delete process.env.ALIASMODE_API_KEY;
  mock = await startMockAliasmode();
  site = await startFixtureSites();
  process.env.ALIASMODE_API_URL = mock.url;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-youtube-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});

after(async () => {
  await mock.close();
  await site.close();
  await db.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

function anyMp4() {
  const jobs = path.join(__dirname, '..', 'studio', 'jobs');
  for (const d of fs.readdirSync(jobs)) {
    const f = path.join(jobs, d, 'out.mp4');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('no mp4');
}

async function scheduled(account, fields) {
  const video = await repo.createVideo({ accountId: account.id, ...fields });
  for (const to of ['rendered', 'approved', 'scheduled']) {
    transition(video, to);
    await repo.updateVideo(video.id, { status: video.status });
  }
  return repo.getVideo(video.id);
}

test('youtube upload: attaches file, sets title, not-for-kids, public, stores postUrl + screenshot', async () => {
  const client = await repo.createClient({ name: 'T' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'youtube', handle: '@t', aliasProfileId: 'prof_test' , postWindows: ['07:00-09:00']});
  const video = await scheduled(account, { topic: 'youtube fixture', caption: 'youtube fixture caption', mp4Path: anyMp4() });
  const result = await publisher.publish(repo, video, account, 'aliasmode', { youtube: { uploadUrl: site.url + '/upload' } });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.postUrl, 'https://youtube.com/shorts/abc123XYZ');
  assert.deepEqual(site.records, [{ title: 'youtube fixture', steps: '3', kids: 'true', public: 'true' }]);
  const savedVideo = await repo.getVideo(video.id);
  assert.equal(savedVideo.status, 'posted');
  assert.equal(savedVideo.postUrl, result.postUrl);
  const [att] = await repo.listPostAttempts(video.id);
  assert.equal(att.route, 'aliasmode');
  assert.equal(att.ok, true);
  assert.equal(att.postUrl, result.postUrl);
  assert.ok(fs.existsSync(att.screenshotPath), 'screenshot saved');
  fs.copyFileSync(att.screenshotPath, path.join(__dirname, '..', '..', 'proof', 'step9-youtube-fixture.png'));
  assert.equal(mock.running.size, 0, 'profile stopped');
});

test('youtube logged out -> needsLogin, screenshot saved, profile stopped', async () => {
  const client = await repo.createClient({ name: 'T2' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'youtube', handle: '@t2', aliasProfileId: 'prof_test' , postWindows: ['07:00-09:00']});
  const video = await scheduled(account, { topic: 'logged out', mp4Path: anyMp4() });
  const result = await publisher.publish(repo, video, account, 'aliasmode', { youtube: { uploadUrl: site.url + '/login' } });
  assert.equal(result.ok, false);
  assert.equal(result.needsLogin, true);
  assert.match(result.error, /logged out/);
  const [att] = await repo.listPostAttempts(video.id);
  assert.ok(fs.existsSync(att.screenshotPath));
  assert.equal(mock.running.size, 0);
});
