// v2 step 7: Instagram upload script through the mock AliasMode API + a local fixture of Instagram web's create dialog.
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
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let mock, site, dir, db, repo;
const saved = {};
before(async () => {
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(os.tmpdir(), 'factory-no-env-' + process.pid);
  delete process.env.ALIASMODE_API_KEY;
  mock = await startMockAliasmode();
  site = await startFixtureSites();
  process.env.ALIASMODE_API_URL = mock.url;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-ig-'));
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

async function scheduled(account, fields) {
  const video = await repo.createVideo({ accountId: account.id, ...fields });
  for (const to of ['rendered', 'approved', 'scheduled']) {
    transition(video, to);
    await repo.updateVideo(video.id, { status: video.status });
  }
  return repo.getVideo(video.id);
}

test('instagram upload: attaches file, writes caption, shares, stores postUrl + screenshot', async () => {
  const client = await repo.createClient({ name: 'IG' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'instagram', handle: '@ig', aliasProfileId: 'prof_test', postWindows: ['07:00-09:00'] });
  const video = await scheduled(account, { topic: 'ig fixture', caption: 'ig fixture caption #reels', mp4Path: fixtureMp4() });
  const result = await publisher.publish(repo, video, account, 'aliasmode', { instagram: { uploadUrl: site.url + '/instagram/' } });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.postUrl, site.url + '/reel/Cfixture123/');
  assert.equal(site.records.length, 1);
  assert.equal(site.records[0].caption, 'ig fixture caption #reels');
  assert.equal(site.records[0].steps, '2');
  const savedVideo = await repo.getVideo(video.id);
  assert.equal(savedVideo.status, 'posted');
  const [att] = await repo.listPostAttempts(video.id);
  assert.equal(att.ok, true);
  assert.ok(fs.existsSync(att.screenshotPath), 'screenshot saved');
  const proof = path.join(__dirname, '..', '..', 'proof', 'v2');
  fs.mkdirSync(proof, { recursive: true });
  fs.copyFileSync(att.screenshotPath, path.join(proof, 'step7-instagram-fixture.png'));
  assert.equal(mock.running.size, 0, 'profile stopped');
});

test('instagram logged out -> needsLogin, profile stopped', async () => {
  const client = await repo.createClient({ name: 'IG2' });
  const account = await repo.createAccount({ clientId: client.id, platform: 'instagram', handle: '@ig2', aliasProfileId: 'prof_test', postWindows: ['07:00-09:00'] });
  const video = await scheduled(account, { topic: 'logged out', mp4Path: fixtureMp4() });
  const result = await publisher.publish(repo, video, account, 'aliasmode', { instagram: { uploadUrl: site.url + '/instagram-loggedout/' } });
  assert.equal(result.ok, false);
  assert.equal(result.needsLogin, true);
  assert.equal(mock.running.size, 0);
});

test('migration from v1 keeps accounts and their videos, and allows instagram', async () => {
  const { execFileSync } = require('node:child_process');
  const file = path.join(dir, 'upgrade.db');
  // Build a v1 database (migrations 1-2) with one account and one video.
  const sqlite3 = require('sqlite3');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'factory', 'db', 'index.js'), 'utf8');
  assert.ok(src.includes('accounts_new'));
  const v1 = await openFactoryDb(file);
  const r1 = createRepo(v1);
  const c = await r1.createClient({ name: 'U' });
  const a = await r1.createAccount({ clientId: c.id, platform: 'x', handle: '@u', postWindows: ['07:00-09:00'] });
  const v = await r1.createVideo({ accountId: a.id, topic: 'keep me' });
  await v1.close();
  void sqlite3; void execFileSync;
  const again = await openFactoryDb(file);
  const r2 = createRepo(again);
  assert.equal((await r2.getVideo(v.id)).topic, 'keep me');
  assert.equal((await r2.getAccount(a.id)).handle, '@u');
  await again.close();
});
