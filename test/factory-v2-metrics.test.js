// v2 step 8: metrics collection at 24h and 72h, 4 platforms, fixture post pages (fake counts) via mock aliasmode.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startMockAliasmode } = require('./helpers/mock-aliasmode');
const { startFixtureSites } = require('./helpers/fixture-sites');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { collectMetrics, parseCount } = require('../src/factory/metrics/collect');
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-metrics-'));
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

const POSTED = new Date('2026-12-20T00:00:00Z');
const hoursAfter = h => new Date(POSTED.getTime() + h * 3600000);

async function postedVideo(platform) {
  const client = await repo.createClient({ name: 'M ' + platform });
  const account = await repo.createAccount({ clientId: client.id, platform, handle: '@m' + platform, aliasProfileId: 'prof_test', postWindows: ['07:00-09:00'] });
  const video = await repo.createVideo({ accountId: account.id, topic: platform });
  for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) {
    transition(video, to);
    await repo.updateVideo(video.id, { status: video.status });
  }
  await repo.updateVideo(video.id, { postUrl: site.url + '/metrics/' + platform });
  const att = await repo.createPostAttempt({ videoId: video.id, route: 'aliasmode' });
  await repo.finishPostAttempt(att.id, { ok: true, postUrl: site.url + '/metrics/' + platform });
  await db.run('UPDATE post_attempts SET finishedAt = ? WHERE id = ?', [POSTED.toISOString(), att.id]);
  return video.id;
}

test('parseCount handles K/M and separators', () => {
  assert.equal(parseCount('12.5K'), 12500);
  assert.equal(parseCount('1,234 views'), 1234);
  assert.equal(parseCount('3,4 Tr'), 3400000);
  assert.equal(parseCount(''), null);
});

test('collects 24h then 72h metrics for tiktok, youtube, x, instagram; nothing before 24h or twice', async () => {
  const ids = {};
  for (const p of ['tiktok', 'youtube', 'x', 'instagram']) ids[p] = await postedVideo(p);
  const rows = id => db.all('SELECT * FROM metrics WHERE videoId = ? ORDER BY ageHours', [id]);

  let r = await collectMetrics(repo, { now: hoursAfter(10) });
  assert.equal(r.saved.length, 0);

  r = await collectMetrics(repo, { now: hoursAfter(25) });
  assert.deepEqual(r.errors, []);
  assert.equal(r.saved.length, 4);
  r = await collectMetrics(repo, { now: hoursAfter(30) });
  assert.equal(r.saved.length, 0, 'no duplicate 24h snapshot');

  r = await collectMetrics(repo, { now: hoursAfter(73) });
  assert.deepEqual(r.errors, []);
  assert.equal(r.saved.length, 4);

  const expect = {
    tiktok: { views: 12500, likes: 830, comments: 41, shares: 17 },
    youtube: { views: 1234, likes: 98, comments: 7, shares: null },
    x: { views: 2048, likes: 64, comments: 5, shares: 11 },
    instagram: { views: 3210, likes: 150, comments: 9, shares: null }
  };
  const out = ['FAKE counts from local fixture post pages, read in headless Chrome through the mock aliasmode API.'];
  for (const p of Object.keys(ids)) {
    const m = await rows(ids[p]);
    assert.deepEqual(m.map(x => x.ageHours), [24, 72], p);
    for (const x of m) {
      assert.deepEqual({ views: x.views, likes: x.likes, comments: x.comments, shares: x.shares }, expect[p], p);
      out.push([p, x.ageHours + 'h', 'views ' + x.views, 'likes ' + x.likes, 'comments ' + x.comments, 'shares ' + x.shares, 'fake=' + x.fake].join('\t'));
    }
  }
  assert.equal(mock.running.size, 0, 'profiles stopped');
  const proof = path.join(__dirname, '..', '..', 'proof', 'v2');
  fs.mkdirSync(proof, { recursive: true });
  fs.writeFileSync(path.join(proof, 'step8-metrics-fixture.txt'), out.join('\n') + '\n');
});
