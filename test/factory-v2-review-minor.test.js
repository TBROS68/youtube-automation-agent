// v2 review fix minor: aliasmode lock for trend ideas, postedAt for metrics, niche windows and voice.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { getNiche, upsertNiche } = require('../src/factory/niches');
const { tiktokTrendIdeas } = require('../src/factory/ideas/tiktok-trends');
const { collectMetrics } = require('../src/factory/metrics/collect');
const { resolveReview, listErrors } = require('../src/factory/errors');
const { scheduleApproved } = require('../src/factory/scheduler');
const { tick } = require('../src/factory/worker');
const { registerAdapter } = require('../src/factory/publish');
const { generateBatch } = require('../src/factory/batch');
const { generateForAccount } = require('../src/factory/generate');
const { saveIdeas } = require('../src/factory/ideas/store');
const { transition } = require('../src/factory/state');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

const ROOT = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let dir, db, repo, client;
const saved = {};

before(async () => {
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-minor-'));
  process.env.FACTORY_ENV_FILE = path.join(dir, 'none.env');
  delete process.env.ALIASMODE_API_KEY;
  db = await openFactoryDb(':memory:');
  repo = createRepo(db);
  client = await repo.createClient({ name: 'minor' });
});
after(async () => {
  await db.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

const locks = () => db.all("SELECT * FROM factory_locks WHERE name = 'aliasmode'");
const account = fields => repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@m' + Math.random().toString(36).slice(2, 7),
  postWindows: ['07:00-09:00'], ...fields });
async function video(a, states) {
  const v = await repo.createVideo({ accountId: a.id, topic: 'minor' });
  for (const to of states) {
    transition(v, to);
    await repo.updateVideo(v.id, { status: v.status });
  }
  return repo.updateVideo(v.id, { scheduledAt: '2026-12-29T00:00:00Z' });
}

test('tiktok trends wait for the aliasmode lock, hold their own lock, and release it even when the profile fails', async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    seen.push({ path: new URL(req.url, 'http://x').pathname, locks: await locks() });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 1, msg: 'profile failed for test' }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.ALIASMODE_API_URL = 'http://127.0.0.1:' + server.address().port;
  try {
    const niche = await getNiche(repo, 'crypto-defi');
    await repo.acquireLock('aliasmode', 'worker-post', 60000);
    const p = assert.rejects(tiktokTrendIdeas(niche, { profileId: 'prof_test', repo }), /profile failed for test/);
    await sleep(400);
    assert.equal(seen.length, 0, 'profile not touched while the worker holds the lock');
    assert.equal((await locks())[0].owner, 'worker-post');
    await repo.releaseLock('aliasmode', 'worker-post');
    await p;
    assert.equal(seen[0].locks.length, 1);
    const first = seen[0].locks[0].owner;
    assert.notEqual(first, 'worker-post');
    assert.deepEqual(await locks(), []);

    await assert.rejects(tiktokTrendIdeas(niche, { profileId: 'prof_test', repo }), /profile failed for test/);
    assert.notEqual(seen[1].locks[0].owner, first, 'unique owner per collection');
    assert.deepEqual(await locks(), []);
  } finally {
    await db.run("DELETE FROM factory_locks");
    await new Promise(r => server.close(r));
  }
});

test('tiktok trends hold the lock until the profile is stopped and release it on success', async () => {
  const { startMockAliasmode } = require('./helpers/mock-aliasmode');
  const { startCreativeCenter } = require('./helpers/fixture-creative-center');
  const mock = await startMockAliasmode();
  const site = await startCreativeCenter();
  const stopped = [];
  const release = repo.releaseLock;
  repo.releaseLock = async (...args) => {
    stopped.push({ running: mock.running.size, calls: [...mock.calls] });
    return release.apply(repo, args);
  };
  process.env.ALIASMODE_API_URL = mock.url;
  try {
    const ideas = await tiktokTrendIdeas(await getNiche(repo, 'crypto-defi'), { profileId: 'prof_test', url: site.url, repo });
    assert.ok(ideas.length > 0);
    assert.equal(stopped.length, 1);
    assert.equal(stopped[0].running, 0);
    assert.ok(stopped[0].calls.some(c => c.startsWith('/api/v1/browser/stop')));
    assert.deepEqual(await locks(), []);
  } finally {
    repo.releaseLock = release;
    await mock.close();
    await site.close();
  }
});

test('worker and manual posting record postedAt, and metrics use it with the video postUrl', async () => {
  await db.run("UPDATE accounts SET status = 'paused'");
  const a = await account({ route: 'zernio', zernioAccountId: 'z' });
  registerAdapter('zernio', async () => ({ ok: true, postUrl: 'https://example.test/worker' }));
  const NOW = new Date('2026-12-30T12:00:00Z');
  const w = await video(a, ['rendered', 'approved', 'scheduled']);
  await tick(repo, { now: NOW, generate: null, collectMetrics: false });
  const posted = await repo.getVideo(w.id);
  assert.equal(posted.status, 'posted');
  assert.equal(posted.postedAt, NOW.toISOString());

  const m = await video(a, ['rendered', 'approved', 'scheduled', 'posting', 'needs_review']);
  const start = Date.now();
  const manual = await resolveReview(repo, m.id, { action: 'posted', postUrl: 'https://example.test/manual' });
  assert.ok(Date.parse(manual.postedAt) >= start && Date.parse(manual.postedAt) <= Date.now());
  assert.equal((await repo.listPostAttempts(m.id)).length, 0);

  const again = await video(a, ['rendered', 'approved', 'scheduled', 'posting', 'needs_review']);
  const rescheduled = await resolveReview(repo, again.id, { action: 'reschedule' });
  assert.equal(rescheduled.postedAt, null);

  const reads = [];
  const read = async v => { reads.push([v.id, v.postUrl]); return { views: 10 }; };
  await collectMetrics(repo, { now: new Date(NOW.getTime() + 23 * 3600000), read });
  assert.deepEqual(reads, []);
  await collectMetrics(repo, { now: new Date(NOW.getTime() + 25 * 3600000), read });
  assert.deepEqual(reads, [[w.id, 'https://example.test/worker']]);
  await collectMetrics(repo, { now: new Date(Date.parse(manual.postedAt) + 25 * 3600000), read });
  assert.deepEqual(reads[1], [m.id, 'https://example.test/manual']);
  await collectMetrics(repo, { now: new Date(Date.parse(manual.postedAt) + 73 * 3600000), read });
  const rows = await db.all('SELECT ageHours FROM metrics WHERE videoId = ? ORDER BY ageHours', [m.id]);
  assert.deepEqual(rows.map(r => r.ageHours), [24, 72]);
});

test('migration fills postedAt for videos already posted', async () => {
  const file = path.join(dir, 'old.db');
  const old = await openFactoryDb(file);
  const r = createRepo(old);
  const c = await r.createClient({ name: 'old' });
  const a = await r.createAccount({ clientId: c.id, platform: 'x', handle: '@old', postWindows: ['07:00-09:00'] });
  const auto = await r.createVideo({ accountId: a.id, status: 'posted' });
  const manual = await r.createVideo({ accountId: a.id, status: 'posted' });
  const draft = await r.createVideo({ accountId: a.id });
  const at1 = await r.createPostAttempt({ videoId: auto.id, route: 'aliasmode' });
  await r.finishPostAttempt(at1.id, { ok: true });
  await old.run('UPDATE post_attempts SET finishedAt = ? WHERE id = ?', ['2026-12-20T00:00:00.000Z', at1.id]);
  const at2 = await r.createPostAttempt({ videoId: manual.id, route: 'aliasmode' });
  await r.finishPostAttempt(at2.id, { ok: false });
  await old.run('UPDATE post_attempts SET finishedAt = ? WHERE id = ?', ['2026-12-21T00:00:00.000Z', at2.id]);
  await old.exec('ALTER TABLE videos DROP COLUMN postedAt; ALTER TABLE videos DROP COLUMN basedOnFakeData; DELETE FROM factory_migrations WHERE version >= 9;');
  await old.close();

  const up = await openFactoryDb(file);
  try {
    const u = createRepo(up);
    assert.equal((await u.getVideo(auto.id)).postedAt, '2026-12-20T00:00:00.000Z');
    assert.equal((await u.getVideo(manual.id)).postedAt, '2026-12-21T00:00:00.000Z');
    assert.equal((await u.getVideo(draft.id)).postedAt, null);
  } finally {
    await up.close();
  }
});

test('scheduler uses niche post windows when the account has none; account windows win', async () => {
  await db.run("UPDATE accounts SET status = 'paused'");
  const inherited = await repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@inherit', nicheId: 'ai-tools' });
  assert.deepEqual(inherited.postWindows, []);
  const own = await account({ nicheId: 'ai-tools', postWindows: ['13:00-14:00'] });
  const none = await account({});
  await db.run("UPDATE accounts SET postWindows = '[]' WHERE id = ?", [none.id]);
  const vs = [];
  for (const a of [inherited, own, none]) {
    const v = await repo.createVideo({ accountId: a.id });
    await repo.updateVideo(v.id, { status: 'approved' });
    vs.push(v);
  }
  await scheduleApproved(repo, { now: new Date('2026-12-30T00:00:00Z'), random: () => 0.5 });
  const local = v => {
    const d = new Date(Date.parse(v.scheduledAt) + 7 * 3600000);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  };
  const i = await repo.getVideo(vs[0].id);
  assert.equal(i.status, 'scheduled');
  const t = local(i);
  assert.ok((t >= 480 && t < 600) || (t >= 1080 && t < 1260), 'niche window: ' + i.scheduledAt);
  const o = local(await repo.getVideo(vs[1].id));
  assert.ok(o >= 780 && o < 840);
  assert.equal((await repo.getVideo(vs[2].id)).status, 'approved');
  assert.deepEqual((await listErrors(repo)).noPostWindows.map(a => a.id).filter(id => [inherited.id, none.id].includes(id)), [none.id]);

  await repo.updateAccount(own.id, { postWindows: [] });
  assert.deepEqual((await repo.getAccount(own.id)).postWindows, []);
});

test('niche voice is passed to generation and on to the lumreels command', async () => {
  await upsertNiche(repo, { id: 'crypto-defi', voice: 'none' });
  const a = await account({ nicheId: 'crypto-defi' });
  await saveIdeas(repo, [{ nicheId: 'crypto-defi', source: 'llm', topic: 'ví điện tử', angle: 'Lưu khóa ở nơi an toàn.', score: 1 }]);
  const voices = [];
  const render = async (style, s) => { voices.push(s.voice); return { mp4: fixtureMp4() }; };
  try {
    await generateBatch(repo, a.id, 1, { render });
    await generateForAccount(repo, a.id, 1, { render });
    assert.deepEqual(voices, ['none', 'none']);
  } finally {
    await upsertNiche(repo, { id: 'crypto-defi', voice: 'auto' });
  }

  // Capture the arguments sent to studio/cli.mjs without rendering.
  const script = [
    "const cp = require('child_process');",
    "const calls = [];",
    "cp.execFile = (bin, args, opts, cb) => { calls.push(args); cb(new Error('captured')); };",
    "const { renderVariant } = require('./src/factory/variants');",
    "(async () => {",
    "  for (const voice of ['none', 'edge:vi-VN-HoaiMyNeural', 'auto', undefined]) {",
    "    await renderVariant('poster', { targetSec: 10, title: 'Title', lines: ['Line'], cta: 'Save', lang: 'vi', voice }).catch(() => {});",
    "  }",
    "  console.log(JSON.stringify(calls));",
    "})();"
  ].join('\n');
  const calls = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' }));
  assert.deepEqual(calls[0].slice(-3, -1), ['--voice', 'none']);
  assert.deepEqual(calls[1].slice(-3, -1), ['--voice', 'edge:vi-VN-HoaiMyNeural']);
  assert.ok(!calls[2].includes('--voice') && !calls[3].includes('--voice'));
});
