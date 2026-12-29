// Regression tests for the review findings on steps 1-5.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { scheduleApproved, slotsForDay } = require('../src/factory/scheduler');
const approval = require('../src/factory/approval');
const { transition } = require('../src/factory/state');
const { generateForAccount, makeScript } = require('../src/factory/generate');

let dir, db, repo;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-review-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});

after(async () => {
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function localHM(date, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const seeded = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

async function awaiting(accountId) {
  const v = await repo.createVideo({ accountId, topic: 'x' });
  transition(v, 'rendered');
  transition(v, 'awaiting_approval');
  return repo.updateVideo(v.id, { status: v.status });
}

test('DST days: slots stay inside the local window', () => {
  const tz = 'America/New_York';
  for (const [day, window] of [['2027-03-14', '02:30-04:00'], ['2026-11-01', '09:00-11:00'], ['2027-03-14', '01:00-05:00'], ['2026-11-01', '00:30-03:00']]) {
    for (let seed = 1; seed <= 30; seed++) {
      const slots = slotsForDay({ timezone: tz, postsPerDay: 2, postWindows: [window] }, day, seeded(seed));
      assert.equal(slots.length, 2);
      for (const s of slots) {
        const m = localHM(s, tz);
        assert.ok(m >= toMin(window.slice(0, 5)) && m < toMin(window.slice(6)), `${day} ${window} seed ${seed}: local ${Math.floor(m / 60)}:${m % 60}`);
      }
    }
  }
});

test('spring-forward gap: a slot in the missing hour moves to the first valid time in the window', () => {
  // 02:00-03:00 does not exist on 2027-03-14 in New York. Window 02:30-04:00 -> first valid time is 03:00.
  const slots = slotsForDay({ timezone: 'America/New_York', postsPerDay: 1, postWindows: ['02:30-02:50'] }, '2027-03-14', () => 0.5);
  // whole window is inside the gap: no valid time inside it, so no slot rather than a wrong one
  assert.equal(slots.length, 0);
  const s = slotsForDay({ timezone: 'America/New_York', postsPerDay: 1, postWindows: ['02:00-03:30'] }, '2027-03-14', () => 0);
  // middle of window 02:45 is in the gap; jitter -7 clamps to 02:00 (in the gap) -> first valid time 03:00
  assert.equal(localHM(s[0], 'America/New_York'), 180);
});

test('parallel approvals of different videos count each one', async () => {
  const c = await repo.createClient({ name: 'P' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@p', postWindows: ['07:00-09:00'] });
  const vids = [await awaiting(a.id), await awaiting(a.id), await awaiting(a.id)];
  const results = await Promise.all(vids.map(v => approval.approve(repo, v.id)));
  assert.equal(results.length, 3);
  const acc = await repo.getAccount(a.id);
  assert.equal(acc.approvedCount, 3);
  assert.equal(acc.autoPost, true);
});

test('parallel approvals of the same video: exactly one succeeds', async () => {
  const c = await repo.createClient({ name: 'Q' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@q', postWindows: ['07:00-09:00'] });
  const v = await awaiting(a.id);
  const results = await Promise.allSettled([1, 2, 3].map(() => approval.approve(repo, v.id)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await repo.getAccount(a.id)).approvedCount, 1);
});

test('overnight windows are scheduled inside the window', async () => {
  const c = await repo.createClient({ name: 'O' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@o', timezone: 'Asia/Saigon', postsPerDay: 2, postWindows: ['22:00-02:00'] });
  for (let i = 0; i < 4; i++) {
    const v = await repo.createVideo({ accountId: a.id });
    transition(v, 'rendered');
    transition(v, 'approved');
    await repo.updateVideo(v.id, { status: v.status });
  }
  const now = new Date('2026-12-30T10:00:00Z'); // 17:00 Saigon
  const done = (await scheduleApproved(repo, { now, random: seeded(3) })).filter(v => v.accountId === a.id);
  assert.equal(done.length, 4);
  const perDay = {};
  for (const v of done) {
    const m = localHM(new Date(v.scheduledAt), 'Asia/Saigon');
    assert.ok(m >= 22 * 60 || m < 2 * 60, 'outside overnight window: ' + m);
  }
  // postsPerDay 2 per window occurrence: the 4 videos span at least 2 nights
  const days = new Set(done.map(v => new Date(v.scheduledAt).toISOString().slice(0, 10)));
  assert.ok(days.size >= 2);
  for (const v of done) {
    const at = new Date(v.scheduledAt);
    const local = new Date(at.getTime() + 7 * 3600e3);
    let day = local.toISOString().slice(0, 10);
    if (local.getUTCHours() < 2) day = new Date(local.getTime() - 86400e3).toISOString().slice(0, 10);
    perDay[day] = (perDay[day] || 0) + 1;
  }
  for (const n of Object.values(perDay)) assert.ok(n <= 2, 'more than postsPerDay in one night');
});

test('no post window: API rejects it, scheduler marks the approved videos', async () => {
  const c = await repo.createClient({ name: 'N' });
  await assert.rejects(repo.createAccount({ clientId: c.id, platform: 'x', handle: '@n' }), /postWindows/);
  await assert.rejects(repo.createAccount({ clientId: c.id, platform: 'x', handle: '@n', postWindows: [] }), /postWindows/);
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@n', postWindows: ['07:00-09:00'] });
  await assert.rejects(repo.updateAccount(a.id, { postWindows: [] }), /postWindows/);
  // an old row with the empty default
  await db.run("UPDATE accounts SET postWindows = '[]' WHERE id = ?", [a.id]);
  const v = await repo.createVideo({ accountId: a.id });
  transition(v, 'rendered');
  transition(v, 'approved');
  await repo.updateVideo(v.id, { status: v.status });
  await scheduleApproved(repo, { now: new Date('2026-12-30T00:00:00Z') });
  const after = await repo.getVideo(v.id);
  assert.equal(after.status, 'approved');
  assert.match(after.error, /no valid postWindows/);
});

test('same niche on two accounts gives different scripts, and scripts do not repeat after 5 videos', async () => {
  const c = await repo.createClient({ name: 'S' });
  const a1 = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@s1', niche: 'nấu ăn', postWindows: ['07:00-09:00'] });
  const a2 = await repo.createAccount({ clientId: c.id, platform: 'youtube', handle: '@s2', niche: 'nấu ăn', postWindows: ['07:00-09:00'] });
  const fakeRender = async () => ({ mp4: '/dev/null' });
  const v1 = await generateForAccount(repo, a1.id, 8, { render: fakeRender });
  const v2 = await generateForAccount(repo, a2.id, 8, { render: fakeRender });
  const all = [...v1, ...v2].map(v => v.script);
  assert.equal(new Set(all).size, all.length, 'duplicate scripts:\n' + all.join('\n---\n'));
  // fixed ids: random ids could hash to the same template and make this comparison flaky
  assert.notEqual(makeScript({ ...a1, id: 'acc_fixed_1' }, 0).script, makeScript({ ...a2, id: 'acc_fixed_2' }, 0).script);
});
