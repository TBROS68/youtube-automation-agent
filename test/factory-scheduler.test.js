const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { scheduleApproved, localDate } = require('../src/factory/scheduler');
const { transition, TRANSITIONS } = require('../src/factory/state');

let dir, db, repo;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-sched-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});

after(async () => {
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// Deterministic pseudo random in [0, 1).
function seeded(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

function localHM(iso, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const get = t => Number(parts.find(p => p.type === t).value);
  return get('hour') * 60 + get('minute');
}
const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

async function approvedVideo(accountId, topic) {
  const v = await repo.createVideo({ accountId, topic });
  transition(v, 'rendered');
  transition(v, 'approved');
  return repo.updateVideo(v.id, { status: v.status });
}

test('fake clock, 1 day, 3 accounts: slots inside postWindows in account tz, <= postsPerDay', async () => {
  const client = await repo.createClient({ name: 'S' });
  const specs = [
    { platform: 'tiktok', handle: '@t', timezone: 'Asia/Saigon', postsPerDay: 2, postWindows: ['07:00-09:00', '19:00-21:00'] },
    { platform: 'youtube', handle: '@y', timezone: 'America/New_York', postsPerDay: 1, postWindows: ['18:00-20:00'] },
    { platform: 'x', handle: '@x', timezone: 'Europe/London', postsPerDay: 3, postWindows: ['12:00-13:00'] }
  ];
  const accounts = [];
  for (const s of specs) {
    const a = await repo.createAccount({ clientId: client.id, ...s });
    accounts.push(a);
    for (let i = 0; i < 5; i++) await approvedVideo(a.id, s.handle + ' ' + i);
  }

  // 2026-12-30 06:00 in Saigon, before every account's first window that day
  const now = new Date('2026-12-29T23:00:00Z');
  const done = await scheduleApproved(repo, { now, random: seeded(7) });
  assert.ok(done.length > 0);

  const lines = [];
  for (const a of accounts) {
    const vids = await repo.listVideos({ accountId: a.id });
    const sched = vids.filter(v => v.status === 'scheduled');
    const byDay = {};
    for (const v of sched) {
      const day = localDate(new Date(v.scheduledAt), a.timezone);
      byDay[day] = (byDay[day] || 0) + 1;
      const m = localHM(v.scheduledAt, a.timezone);
      const inWindow = a.postWindows.some(w => m >= toMin(w.slice(0, 5)) && m < toMin(w.slice(6, 11)));
      assert.ok(inWindow, `${a.handle} ${v.scheduledAt} -> ${m} outside ${a.postWindows}`);
      assert.ok(new Date(v.scheduledAt) > now);
    }
    for (const [day, n] of Object.entries(byDay)) assert.ok(n <= a.postsPerDay, `${a.handle} ${day}: ${n} > ${a.postsPerDay}`);
    // first local day gets exactly postsPerDay
    // the first day that still has a slot left gets exactly postsPerDay
    const days = Object.keys(byDay).sort();
    assert.equal(byDay[days[0]], a.postsPerDay, `${a.handle} first scheduled day`);
    assert.ok(days[0] >= localDate(now, a.timezone));
    assert.equal(sched.length, 5, 'all approved videos eventually scheduled on later days');
    assert.equal(vids.filter(v => v.status === 'approved').length, 0);
    for (const v of sched) {
      lines.push(`${a.handle} ${a.timezone} ${localDate(new Date(v.scheduledAt), a.timezone)} ${String(Math.floor(localHM(v.scheduledAt, a.timezone) / 60)).padStart(2, '0')}:${String(localHM(v.scheduledAt, a.timezone) % 60).padStart(2, '0')} (${v.scheduledAt})`);
    }
  }
  console.log(lines.join('\n'));

  // running again schedules nothing new and does not exceed postsPerDay
  assert.equal((await scheduleApproved(repo, { now, random: seeded(9) })).length, 0);
});

test('jitter is within ±7 minutes of the even slot and differs between runs', async () => {
  const client = await repo.createClient({ name: 'J' });
  const a = await repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@j', timezone: 'Asia/Saigon', postsPerDay: 1, postWindows: ['10:00-12:00'] });
  const now = new Date('2026-12-29T17:30:00Z');
  const seen = new Set();
  for (let run = 0; run < 20; run++) {
    const v = await approvedVideo(a.id, 'j' + run);
    const [s] = await scheduleApproved(repo, { now: new Date(now.getTime() + run * 0), random: seeded(run + 1) });
    const m = localHM(s.scheduledAt, a.timezone);
    // single slot sits in the middle of 10:00-12:00 = 11:00
    assert.ok(Math.abs(m - 11 * 60) <= 7, 'jitter ' + (m - 660));
    seen.add(m);
    // free the day again for the next run
    await repo.deleteVideo(v.id);
  }
  assert.ok(seen.size > 5, 'jitter varies: ' + [...seen].join(','));
});

test('invalid state transitions throw', () => {
  assert.throws(() => transition({ status: 'draft' }, 'posted'), /Invalid transition draft -> posted/);
  assert.throws(() => transition({ status: 'awaiting_approval' }, 'scheduled'), /Invalid transition/);
  assert.throws(() => transition({ status: 'posted' }, 'scheduled'), /Invalid transition/);
  assert.throws(() => transition({ status: 'rejected' }, 'approved'), /Invalid transition/);
  assert.throws(() => transition({ status: 'scheduled' }, 'approved'), /Invalid transition/);
  assert.equal(transition({ status: 'posting' }, 'needs_review').status, 'needs_review');
  assert.throws(() => transition({ status: 'bogus' }, 'rendered'), /Unknown video status/);
  assert.equal(transition({ status: 'approved' }, 'scheduled').status, 'scheduled');
  assert.deepEqual(Object.keys(TRANSITIONS).sort(), ['approved', 'awaiting_approval', 'draft', 'failed', 'needs_review', 'posted', 'posting', 'rejected', 'rendered', 'scheduled']);
});
