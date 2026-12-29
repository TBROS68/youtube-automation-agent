// Regression tests for the third review round.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { registerAdapter } = require('../src/factory/publish');
const { tick } = require('../src/factory/worker');
const { transition } = require('../src/factory/state');
const { createFactoryRouter } = require('../src/factory/routes');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let dir, db, repo, client;
const behaviors = {};
const NOW = new Date('2026-12-30T12:00:00Z');

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-review3-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  client = await repo.createClient({ name: 'R3' });
  registerAdapter('aliasmode', async video => (behaviors[video.id] || (async () => ({ ok: true, postUrl: 'https://example.test/a' })))(video));
});

after(async () => {
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function account(fields = {}) {
  return repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@r' + Math.random().toString(36).slice(2, 7),
    postWindows: ['07:00-09:00'], postsPerDay: 1, aliasProfileId: 'prof_test', ...fields });
}

async function dueVideo(accountId) {
  const v = await repo.createVideo({ accountId, topic: 'r3', mp4Path: fixtureMp4() });
  for (const to of ['rendered', 'approved', 'scheduled']) { transition(v, to); await repo.updateVideo(v.id, { status: v.status }); }
  return repo.updateVideo(v.id, { scheduledAt: '2026-12-30T11:00:00Z' });
}

test('1: an upload in flight is not treated as stuck when the tick uses a fake clock', async () => {
  const a = await account();
  const v = await dueVideo(a.id);
  let release;
  const gate = new Promise(r => { release = r; });
  behaviors[v.id] = async () => { await gate; return { ok: true, postUrl: 'https://example.test/slow' }; };

  const first = tick(repo, { now: NOW, generate: null });
  for (let i = 0; i < 100 && (await repo.getVideo(v.id)).status !== 'posting'; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal((await repo.getVideo(v.id)).status, 'posting');
  await new Promise(r => setTimeout(r, 100));
  await tick(repo, { now: NOW, generate: null }); // second tick while the upload runs
  assert.equal((await repo.getVideo(v.id)).status, 'posting', 'in-flight upload must stay posting');
  release();
  await first;
  const done = await repo.getVideo(v.id);
  assert.equal(done.status, 'posted');
  assert.equal(done.postUrl, 'https://example.test/slow');
});

test('1b: a result is not written over a video that left this claim', async () => {
  const a = await account();
  const v = await dueVideo(a.id);
  let release;
  const gate = new Promise(r => { release = r; });
  behaviors[v.id] = async () => { await gate; return { ok: true, postUrl: 'https://example.test/late' }; };
  const first = tick(repo, { now: NOW, generate: null });
  for (let i = 0; i < 100 && (await repo.getVideo(v.id)).status !== 'posting'; i++) await new Promise(r => setTimeout(r, 20));
  // Simulate the stuck sweep moving it to needs_review while the upload is still running.
  await repo.updateVideo(v.id, { status: 'needs_review', error: 'stuck' });
  release();
  await first;
  const after = await repo.getVideo(v.id);
  assert.equal(after.status, 'needs_review');
  assert.notEqual(after.postUrl, 'https://example.test/late');
});

test('2: the same owner cannot take a live lock twice, and a heartbeat keeps it', async () => {
  assert.equal(await repo.acquireLock('re', 'same', 1000, 0), true);
  assert.equal(await repo.acquireLock('re', 'same', 1000, 10), false, 're-entry by the same owner is refused');
  assert.equal(await repo.renewLock('re', 'same', 1000, 900), true);
  assert.equal(await repo.acquireLock('re', 'other', 1000, 1500), false, 'renewed lock is still live');
  assert.equal(await repo.renewLock('re', 'other', 1000, 1500), false);
  assert.equal(await repo.holdsLock('re', 'same'), true);
  await repo.releaseLock('re', 'same');
});

test('2b: tiny ttl and a 3s upload on 2 processes never overlap', async () => {
  const dbFile = path.join(dir, 'lease.db');
  const logFile = path.join(dir, 'lease.log');
  const r2 = createRepo(await openFactoryDb(dbFile));
  const c = await r2.createClient({ name: 'L' });
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const a = await r2.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@l' + i, postWindows: ['07:00-09:00'], aliasProfileId: 'p' });
    const v = await r2.createVideo({ accountId: a.id });
    for (const to of ['rendered', 'approved', 'scheduled']) { transition(v, to); await r2.updateVideo(v.id, { status: v.status }); }
    await r2.updateVideo(v.id, { scheduledAt: '2026-12-30T11:00:00Z' });
    ids.push(v.id);
  }
  await r2.db.close();
  const child = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'helpers', 'lock-child.js'), dbFile, logFile, '1000'], { stdio: 'inherit' });
    p.on('exit', code => code === 0 ? resolve() : reject(new Error('child exit ' + code)));
  });
  await Promise.all([child(), child()]);
  const events = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => {
    const [kind, pid, id, t] = l.split(' ');
    return { kind, pid, id, t: Number(t) };
  }).sort((x, y) => x.t - y.t);
  let active = 0, max = 0;
  for (const e of events) {
    active += e.kind === 'start' ? 1 : -1;
    max = Math.max(max, active);
  }
  assert.equal(events.filter(e => e.kind === 'start').length, 2, events.map(e => e.kind + ' ' + e.id).join(', '));
  assert.equal(max, 1, 'uploads overlapped: ' + JSON.stringify(events));
  const r3 = createRepo(await openFactoryDb(dbFile));
  for (const id of ids) assert.equal((await r3.getVideo(id)).status, 'posted');
  await r3.db.close();
});

test('3: errors API lists needs_review, needs_login and config errors; review actions work', async () => {
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/factory';
  try {
    const login = await account({ status: 'needs_login' });
    const noWin = await account();
    await repo.db.run("UPDATE accounts SET postWindows = '[]' WHERE id = ?", [noWin.id]);
    const a = await account();
    const review = await dueVideo(a.id);
    await repo.updateVideo(review.id, { status: 'posting', postingStartedAt: NOW.toISOString() });
    await repo.updateVideo(review.id, { status: 'needs_review', error: 'unknown result, may be live' });
    const { SHOT_DIR } = require('../src/factory/publish/aliasmode/common');
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const shot = path.join(SHOT_DIR, 'review3-' + process.pid + '.png');
    fs.writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'));
    process.on('exit', () => fs.rmSync(shot, { force: true }));
    const att = await repo.createPostAttempt({ videoId: review.id, route: 'aliasmode' });
    await repo.finishPostAttempt(att.id, { ok: false, error: 'timeout after click', screenshotPath: shot });
    const cfg = await dueVideo(a.id);
    await repo.updateVideo(cfg.id, { error: 'no valid postWindows' });

    const e = await (await fetch(base + '/api/errors')).json();
    const item = e.needsReview.find(x => x.id === review.id);
    assert.ok(item, 'needs_review video listed');
    assert.equal(item.lastAttempt.error, 'timeout after click');
    assert.equal(item.lastAttempt.screenshot, '/factory/api/attempts/' + att.id + '/screenshot');
    assert.equal((await fetch(base.slice(0, -'/factory'.length) + item.lastAttempt.screenshot)).status, 200);
    assert.ok(e.needsLogin.some(x => x.id === login.id));
    assert.ok(e.configErrors.some(x => x.id === cfg.id && /postWindows/.test(x.error)));
    assert.ok(e.noPostWindows.some(x => x.id === noWin.id));
    assert.equal((await fetch(base + '/errors')).status, 200);
    assert.equal((await fetch(base + '/schedule')).status, 200);

    const sched = await dueVideo(a.id);
    const list = await (await fetch(base + '/api/schedule')).json();
    assert.ok(list.some(x => x.id === sched.id));

    const bad = await fetch(base + '/api/videos/' + sched.id + '/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'posted' }) });
    assert.equal(bad.status, 409);

    const posted = await fetch(base + '/api/videos/' + review.id + '/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'posted', postUrl: 'https://example.test/human' }) });
    assert.equal(posted.status, 200);
    const pv = await posted.json();
    assert.equal(pv.status, 'posted');
    assert.equal(pv.postUrl, 'https://example.test/human');

    const again = await dueVideo(a.id);
    await repo.updateVideo(again.id, { status: 'posting' });
    await repo.updateVideo(again.id, { status: 'needs_review', error: 'stuck' });
    const re = await fetch(base + '/api/videos/' + again.id + '/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reschedule' }) });
    assert.equal(re.status, 200);
    assert.equal((await re.json()).status, 'scheduled');
  } finally {
    server.close();
  }
});
