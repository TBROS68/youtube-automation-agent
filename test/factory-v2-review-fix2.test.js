// v2 review fix 2: one metrics row per (video, age). Parallel collects must not duplicate snapshots,
// and the migration removes duplicates already stored (keeping the earliest).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { collectMetrics, saveMetric } = require('../src/factory/metrics/collect');
const { computeStats } = require('../src/factory/learn');
const { transition } = require('../src/factory/state');

const POSTED = new Date('2026-12-20T00:00:00Z');
const hoursAfter = h => new Date(POSTED.getTime() + h * 3600000);

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-fix2-'));
  const file = path.join(dir, 'factory.db');
  const db = await openFactoryDb(file);
  return { dir, file, db, repo: createRepo(db) };
}

async function postedVideo(repo, accountId) {
  let v = await repo.createVideo({ accountId, topic: 'metrics' });
  for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) {
    transition(v, to);
    await repo.updateVideo(v.id, { status: v.status });
  }
  await repo.updateVideo(v.id, { postUrl: 'https://example.com/p/' + v.id });
  const att = await repo.createPostAttempt({ videoId: v.id, route: 'aliasmode' });
  await repo.finishPostAttempt(att.id, { ok: true });
  await repo.db.run('UPDATE post_attempts SET finishedAt = ? WHERE id = ?', [POSTED.toISOString(), att.id]);
  return v.id;
}

test('two parallel collects store one 24h snapshot per video', async () => {
  const { dir, db, repo } = await setup();
  try {
    const c = await repo.createClient({ name: 'F2' });
    const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@f2', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
    const ids = [await postedVideo(repo, a.id), await postedVideo(repo, a.id)];
    // Slow reader so both collects see the snapshots as missing before either inserts.
    const read = async () => { await new Promise(r => setTimeout(r, 200)); return { views: 100, likes: 1, comments: 1, shares: 1 }; };
    await Promise.all([
      collectMetrics(repo, { now: hoursAfter(25), read }),
      collectMetrics(repo, { now: hoursAfter(25), read })
    ]);
    for (const id of ids) {
      const rows = await db.all('SELECT * FROM metrics WHERE videoId = ? AND ageHours = 24', [id]);
      assert.equal(rows.length, 1, 'one 24h row for ' + id);
    }
    const stats = await computeStats(repo, { nicheId: 'crypto-defi' });
    assert.equal(stats.posts, 2);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migration removes stored duplicates and keeps the earliest snapshot', async () => {
  const { dir, file, db, repo } = await setup();
  const c = await repo.createClient({ name: 'F2m' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@f2m', postWindows: ['07:00-09:00'] });
  const id = await postedVideo(repo, a.id);
  // Turn the db back into a version 7 db that already has duplicates.
  await db.exec('DROP INDEX IF EXISTS metrics_video_age; ALTER TABLE videos DROP COLUMN postedAt; ALTER TABLE videos DROP COLUMN basedOnFakeData; DELETE FROM factory_migrations WHERE version >= 8;');
  const ins = (mid, age, takenAt, views) => db.run(
    'INSERT INTO metrics (id, videoId, takenAt, ageHours, views, fake) VALUES (?, ?, ?, ?, ?, 0)', [mid, id, takenAt, age, views]);
  await ins('met_b', 24, '2026-12-21T02:00:00.000Z', 200);
  await ins('met_a', 24, '2026-12-21T01:00:00.000Z', 100);
  await ins('met_c', 24, '2026-12-21T03:00:00.000Z', 300);
  await ins('met_d', 72, '2026-12-23T01:00:00.000Z', 400);
  await ins('met_e', 72, '2026-12-23T02:00:00.000Z', 500);
  await db.close();

  const db2 = await openFactoryDb(file);
  try {
    const rows = await db2.all('SELECT id, ageHours FROM metrics WHERE videoId = ? ORDER BY ageHours', [id]);
    assert.deepEqual(rows, [{ id: 'met_a', ageHours: 24 }, { id: 'met_d', ageHours: 72 }]);
    const again = await saveMetric(createRepo(db2), id, 24, { views: 999 });
    assert.equal(again.id, 'met_a');
    assert.equal((await db2.get('SELECT COUNT(*) AS c FROM metrics WHERE videoId = ?', [id])).c, 2);
  } finally {
    await db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
