const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');

let dir, db, repo, server, base;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-db-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}/factory/api`;
});

after(async () => {
  server.close();
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
};

test('migrations run once and are idempotent', async () => {
  const db2 = await openFactoryDb(path.join(dir, 'factory.db'));
  const rows = await db.all('SELECT version FROM factory_migrations');
  assert.equal(rows.length, 10); // v1 had 2, v2 adds niches, ideas, video idea columns, instagram, metrics, unique metrics, postedAt, basedOnFakeData
  await db2.close();
});

test('client create / update / delete', async () => {
  const c = await repo.createClient({ name: 'Khách A', note: 'ghi chú' });
  assert.match(c.id, /^cli_/);
  assert.equal(c.name, 'Khách A');
  const u = await repo.updateClient(c.id, { name: 'Khách B' });
  assert.equal(u.name, 'Khách B');
  assert.equal(u.note, 'ghi chú');
  assert.equal(await repo.deleteClient(c.id), true);
  assert.equal(await repo.getClient(c.id), undefined);
});

test('account create / update / delete with defaults', async () => {
  const c = await repo.createClient({ name: 'Khách C' });
  const a = await repo.createAccount({
    clientId: c.id, platform: 'tiktok', handle: '@a', niche: 'nấu ăn',
    styleIds: ['poster'], postWindows: ['07:00-09:00'], postsPerDay: 2
  });
  assert.equal(a.route, 'aliasmode');
  assert.equal(a.timezone, 'Asia/Saigon');
  assert.equal(a.approvedCount, 0);
  assert.equal(a.autoPost, false);
  assert.deepEqual(a.styleIds, ['poster']);
  assert.deepEqual(a.postWindows, ['07:00-09:00']);

  const u = await repo.updateAccount(a.id, { postsPerDay: 3, status: 'paused', timezone: 'UTC' });
  assert.equal(u.postsPerDay, 3);
  assert.equal(u.status, 'paused');
  assert.equal(u.timezone, 'UTC');
  assert.equal((await repo.listAccounts(c.id)).length, 1);

  await assert.rejects(repo.createAccount({ clientId: c.id, platform: 'facebook', handle: 'x' , postWindows: ['07:00-09:00']}), /platform/);
  await assert.rejects(repo.createAccount({ clientId: 'nope', platform: 'x', handle: 'x' , postWindows: ['07:00-09:00']}), /clientId/);
  await assert.rejects(repo.updateAccount(a.id, { postWindows: ['7am'] }), /postWindows/);

  assert.equal(await repo.deleteAccount(a.id), true);
  assert.equal(await repo.getAccount(a.id), undefined);
  await repo.deleteClient(c.id);
});

test('deleting a client deletes its accounts', async () => {
  const c = await repo.createClient({ name: 'Khách D' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@d' , postWindows: ['07:00-09:00']});
  await repo.deleteClient(c.id);
  assert.equal(await repo.getAccount(a.id), undefined);
});

test('http routes: create, update, delete clients and accounts', async () => {
  let r = await call('POST', '/clients', { name: 'HTTP client' });
  assert.equal(r.status, 201);
  const clientId = r.body.id;

  r = await call('POST', '/accounts', { clientId, platform: 'youtube', handle: '@yt', postsPerDay: 1, postWindows: ['18:00-20:00'] });
  assert.equal(r.status, 201);
  const accountId = r.body.id;

  r = await call('PATCH', `/accounts/${accountId}`, { handle: '@yt2' });
  assert.equal(r.body.handle, '@yt2');
  r = await call('PATCH', `/clients/${clientId}`, { note: 'n' });
  assert.equal(r.body.note, 'n');
  r = await call('GET', `/accounts?clientId=${clientId}`);
  assert.equal(r.body.length, 1);

  r = await call('POST', '/accounts', { clientId, platform: 'instagram', handle: 'x' });
  assert.equal(r.status, 400);

  assert.equal((await call('DELETE', `/accounts/${accountId}`)).status, 200);
  assert.equal((await call('GET', `/accounts/${accountId}`)).status, 404);
  assert.equal((await call('DELETE', `/clients/${clientId}`)).status, 200);
  assert.equal((await call('DELETE', `/clients/${clientId}`)).status, 404);
});
