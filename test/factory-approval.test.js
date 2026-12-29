const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');
const approval = require('../src/factory/approval');
const { transition } = require('../src/factory/state');

let dir, db, repo, server, base, account;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-approval-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  const client = await repo.createClient({ name: 'K' });
  account = await repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@k' , postWindows: ['07:00-09:00']});
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}/factory`;
});

after(async () => {
  server.close();
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function awaiting(topic) {
  const v = await repo.createVideo({ accountId: account.id, topic, script: topic });
  transition(v, 'rendered');
  transition(v, 'awaiting_approval');
  return repo.updateVideo(v.id, { status: v.status });
}

const post = async url => {
  const res = await fetch(base + url, { method: 'POST' });
  return { status: res.status, body: await res.json() };
};

test('approving 3 videos turns autoPost on', async () => {
  for (let i = 1; i <= 3; i++) {
    const v = await awaiting('video ' + i);
    const r = await approval.approve(repo, v.id);
    assert.equal(r.video.status, 'approved');
    assert.equal(r.account.approvedCount, i);
    assert.equal(r.account.autoPost, i >= 3);
  }
});

test('reject does not count toward approval', async () => {
  const before = (await repo.getAccount(account.id)).approvedCount;
  const v = await awaiting('bad');
  const r = await approval.reject(repo, v.id);
  assert.equal(r.video.status, 'rejected');
  assert.equal((await repo.getAccount(account.id)).approvedCount, before);
});

test('approving a video that is not awaiting approval fails', async () => {
  const v = await awaiting('twice');
  await approval.approve(repo, v.id);
  await assert.rejects(approval.approve(repo, v.id), /Invalid transition approved -> approved/);
  await assert.rejects(approval.reject(repo, v.id), /Invalid transition/);
  await assert.rejects(approval.approve(repo, 'vid_missing'), /not found/);
});

test('http: queue lists awaiting videos, approve and reject work', async () => {
  const a = await awaiting('http approve');
  const b = await awaiting('http reject');
  let q = await (await fetch(base + '/api/approval')).json();
  assert.deepEqual(q.map(v => v.id).sort(), [a.id, b.id].sort());
  assert.equal(q[0].account.handle, '@k');

  assert.equal((await post(`/api/videos/${a.id}/approve`)).status, 200);
  assert.equal((await post(`/api/videos/${a.id}/approve`)).status, 409);
  assert.equal((await post(`/api/videos/${b.id}/reject`)).status, 200);
  q = await (await fetch(base + '/api/approval')).json();
  assert.equal(q.length, 0);

  const page = await fetch(base + '/approval');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Hàng chờ duyệt/);
});
